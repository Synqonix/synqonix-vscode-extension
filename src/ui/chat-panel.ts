import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import type { Channel, ChatMessage, ChatMessageEvent } from "../api/types";
import { mergeMessages, needsFetch, newestSeq, personalise, replies, shouldMarkRead, topLevel, trimOldest } from "../core/chat";
import { readOnlyReason, renderChatShell, renderHead, renderMessage, renderMessages } from "../core/chat-view";
import type { ChatStore } from "./chat-store";
import type { State } from "./state";

const PAGE = 50;
/** Messages kept in memory per chat (older ones are fetched again when scrolling back). */
const KEEP = 400;
const MAX_FILE = 50 * 1024 * 1024;
const TYPING_MS = 4000;

type FromPage = {
  type: string; id?: string | null; body?: string; parentId?: string; attachmentIds?: string[]; emoji?: string; on?: boolean; key?: string; att?: string; href?: string;
  visible?: boolean; focused?: boolean; atBottom?: boolean; q?: string;
};

export interface ChatHooks {
  /** Receive a chat the person does not follow, while its tab is open. */
  watch(channelId: string, on: boolean): void;
  typing(channelId: string): void;
  run(fn: () => Promise<unknown>): Promise<void>;
}

/** One open chat tab. */
class ChatSession {
  private messages: ChatMessage[] = [];
  private hasOlder = false;
  private threadId: string | undefined;
  private shell = false;
  private members: { userId: string; name: string; team?: boolean }[] = [];
  private typingUntil = new Map<string, number>();
  private typingTimer: ReturnType<typeof setTimeout> | undefined;
  private view = { visible: true, focused: true, atBottom: true };
  private readSent = 0;
  private loadingOlder = false;

  constructor(readonly channelId: string, readonly panel: vscode.WebviewPanel, private readonly state: State, private readonly store: ChatStore, private readonly hooks: ChatHooks) {}

  get channel(): Channel | undefined { return this.store.channel(this.channelId); }
  private get ws() { return this.state.workspace; }
  private get ctx() { return { myId: this.state.me?.id, canPost: !!this.channel && !readOnlyReason(this.channel), now: Date.now() }; }

  dispose() {
    clearTimeout(this.typingTimer);
    this.store.setViewing(this.channelId, false);
    this.hooks.watch(this.channelId, false);
  }

  // ---------------------------------------------------------------- loading

  async load() {
    const ws = this.ws;
    if (!ws) return;
    const page = await this.state.chat.messages(ws.id, this.channelId, { limit: PAGE });
    this.messages = mergeMessages([], page.messages);
    this.hasOlder = page.hasMore;
    const teams = await this.state.service.teams(ws.id);
    this.members = [...(await this.state.service.members(ws.id).catch(() => [])).map((m) => ({ userId: m.userId, name: m.name })), ...teams.filter((t) => t.memberCount !== 0).map((t) => ({ userId: t.id, name: t.name, team: true }))];
    await this.render({ stick: true });
    void this.panel.webview.postMessage({ type: "members", members: this.members.filter((m) => m.userId !== this.state.me?.id) });
    if (this.threadId) await this.openThread(this.threadId);
    void this.maybeMarkRead();
  }

  /** After a reconnect: fetch whatever arrived while disconnected (replies included), oldest first, and merge. */
  async catchUp() {
    const ws = this.ws;
    if (!ws) return;
    let after = newestSeq(this.messages);
    for (let i = 0; i < 10; i++) {
      const page = await this.state.chat.messages(ws.id, this.channelId, { after, threads: true, limit: 100 });
      this.messages = trimOldest(mergeMessages(this.messages, page.messages), KEEP);
      if (!page.hasMore || page.messages.length === 0) break;
      after = newestSeq(page.messages);
    }
    await this.render({});
    void this.maybeMarkRead();
  }

  // ---------------------------------------------------------------- showing

  async render(opts: { stick?: boolean; prepended?: boolean }) {
    const c = this.channel;
    if (!c) return;
    const ctx = this.ctx;
    const title = this.store.title(c);
    const other = c.type === "DIRECT" ? c.participants.find((p) => p.userId !== ctx.myId) : undefined;
    const head = renderHead(c, title, other && this.store.online.has(other.userId) ? 1 : 0);
    const list = renderMessages(topLevel(this.messages), ctx);
    this.panel.title = title.replace(/^# /, "#");
    if (!this.shell) {
      this.panel.webview.html = renderChatShell({ canPost: ctx.canPost, reason: readOnlyReason(c), head, list, nonce: randomBytes(16).toString("hex"), cspSource: this.panel.webview.cspSource });
      this.shell = true;
      return;
    }
    await this.panel.webview.postMessage({ type: "render", head, list, thread: this.threadHtml(), stick: opts.stick, prepended: opts.prepended });
  }

  private threadHtml(): string | undefined {
    const parent = this.threadId ? this.messages.find((m) => m.id === this.threadId) : undefined;
    if (!parent) return undefined;
    const ctx = this.ctx;
    return `${renderMessage(parent, ctx, { head: true, inThread: true })}<hr>${renderMessages(replies(this.messages, parent.id), ctx, { inThread: true })}`;
  }

  // ---------------------------------------------------------------- live

  onMessage(e: ChatMessageEvent) {
    const known = this.messages.find((x) => x.id === e.message.id);
    const m = personalise(e.message, known, this.state.me?.id);
    this.messages = trimOldest(mergeMessages(this.messages, [m]), KEEP);
    // Cards for linked tasks depend on who is looking: ask the server for this person's view of the message.
    if (needsFetch(e.type, m, known)) void this.refetch(m.id);
    if (!known && m.parentId) {
      // A new reply: its thread has one more.
      this.messages = this.messages.map((x) => (x.id === m.parentId ? { ...x, replyCount: Math.max(x.replyCount, replies(this.messages, x.id).length) } : x));
    }
    if (m.author) this.typingUntil.delete(m.author.userId);
    void this.render({}).then(() => this.maybeMarkRead());
    this.showTyping();
  }

  private async refetch(id: string) {
    const ws = this.ws;
    if (!ws) return;
    try {
      this.messages = mergeMessages(this.messages, [await this.state.chat.message(ws.id, this.channelId, id)]);
      await this.render({});
    } catch { /* gone or no access: the live version stays */ }
  }

  /** A message changed through this person's own action (the answer has their view of it). */
  apply(m: ChatMessage) {
    this.messages = mergeMessages(this.messages, [m]);
    return this.render({});
  }

  onTyping(userId: string) {
    if (userId === this.state.me?.id) return;
    this.typingUntil.set(userId, Date.now() + TYPING_MS);
    this.showTyping();
  }

  private showTyping() {
    clearTimeout(this.typingTimer);
    const now = Date.now();
    for (const [u, t] of this.typingUntil) if (t <= now) this.typingUntil.delete(u);
    const names = [...this.typingUntil.keys()].map((u) => this.members.find((m) => m.userId === u)?.name ?? "Someone");
    const text = names.length === 0 ? "" : names.length === 1 ? `${names[0]} is typing…` : names.length === 2 ? `${names[0]} and ${names[1]} are typing…` : "Several people are typing…";
    void this.panel.webview.postMessage({ type: "typing", text });
    if (names.length) this.typingTimer = setTimeout(() => this.showTyping(), 1000);
  }

  /** The channel's counts changed (for example it was read elsewhere): the composer may need to appear or go away. */
  onChannelChanged() { void this.render({}); }

  // ---------------------------------------------------------------- read state

  private setView(v: { visible?: boolean; focused?: boolean; atBottom?: boolean }) {
    this.view = { visible: v.visible ?? this.view.visible, focused: v.focused ?? this.view.focused, atBottom: v.atBottom ?? this.view.atBottom };
    const seeing = this.view.visible && this.view.focused && this.panel.visible && this.panel.active;
    this.store.setViewing(this.channelId, seeing && this.view.atBottom);
    void this.maybeMarkRead();
  }

  onViewStateChanged() { this.setView({}); }

  private async maybeMarkRead() {
    const ws = this.ws;
    const c = this.channel;
    if (!ws || !c) return;
    const lastSeq = Math.max(newestSeq(topLevel(this.messages)), c.lastSeq);
    const ok = shouldMarkRead({ ...this.view, visible: this.view.visible && this.panel.visible, focused: this.view.focused && this.panel.active, lastSeq, lastReadSeq: Math.max(c.lastReadSeq, this.readSent) });
    if (!ok) return;
    this.readSent = lastSeq;
    this.store.markReadLocally(this.channelId, lastSeq);
    await this.state.chat.markRead(ws.id, this.channelId, lastSeq).catch(() => { this.readSent = 0; });
  }

  // ---------------------------------------------------------------- what the page asks for

  async handle(m: FromPage) {
    const ws = this.ws;
    if (!ws) return;
    const s = this.state.chat;
    switch (m.type) {
      case "view": return this.setView(m);
      case "typing": return this.hooks.typing(this.channelId);
      case "taskSuggest": {
        const ws = this.state.workspace;
        const q = (m.q ?? "").slice(0, 60);
        if (!ws || !q) return;
        // Chat ignores the project choice, so the search covers every project.
        const hits = await this.state.service.search(ws.id, q).catch(() => []);
        await this.panel.webview.postMessage({ type: "taskSuggestions", q, tasks: hits.slice(0, 6).map((t) => ({ key: t.key, title: t.title })) });
        return;
      }
      case "older": return this.loadOlder();
      case "send": {
        const body = (m.body ?? "").trim();
        if (!body && !m.attachmentIds?.length) return;
        const sent = await s.post(ws.id, this.channelId, body, { ...(m.parentId ? { parentId: m.parentId } : {}), ...(m.attachmentIds?.length ? { attachmentIds: m.attachmentIds } : {}) });
        this.messages = trimOldest(mergeMessages(this.messages, [sent]), KEEP);
        return void (await this.render({ stick: !m.parentId }));
      }
      case "edit": {
        const msg = this.find(m.id);
        if (!msg) return;
        const body = await vscode.window.showInputBox({ prompt: "Edit message", value: msg.body, validateInput: (v) => (v.trim() ? undefined : "A message cannot be empty") });
        if (body === undefined || body === msg.body) return;
        this.messages = mergeMessages(this.messages, [await s.edit(ws.id, this.channelId, msg.id, body)]);
        return void (await this.render({}));
      }
      case "delete": {
        const msg = this.find(m.id);
        if (!msg) return;
        if ((await vscode.window.showWarningMessage("Delete this message?", { modal: true }, "Delete")) !== "Delete") return;
        await s.remove(ws.id, this.channelId, msg.id);
        this.messages = mergeMessages(this.messages, [{ ...msg, deleted: true, body: "", reactions: [], attachments: [] }]);
        return void (await this.render({}));
      }
      case "react": {
        const msg = this.find(m.id);
        if (!msg || !m.emoji) return;
        await s.react(ws.id, this.channelId, msg.id, m.emoji, m.on !== false);
        return; // the update arrives as a live event; a missed one is caught up on reconnect
      }
      case "thread": return m.id ? this.openThread(m.id) : void (this.threadId = undefined);
      case "attach": return this.attach();
      case "download": {
        if (!m.att) return;
        const url = await s.downloadUrl(ws.id, this.channelId, m.att);
        return void (await vscode.env.openExternal(vscode.Uri.parse(url)));
      }
      case "copy": return void (await vscode.env.clipboard.writeText(this.find(m.id)?.body ?? ""));
      case "createTask": return void (await vscode.commands.executeCommand("synqonix.chatCreateTask", this.channelId, m.id));
      case "linkTask": return void (await vscode.commands.executeCommand("synqonix.chatLinkTask", this.channelId, m.id));
      case "openTask": return void (await vscode.commands.executeCommand("synqonix.openTask", m.key));
      case "link": if (m.href && /^https?:\/\//i.test(m.href)) await vscode.env.openExternal(vscode.Uri.parse(m.href)); return;
    }
  }

  private find(id: string | null | undefined) { return this.messages.find((x) => x.id === id); }

  private async loadOlder() {
    const ws = this.ws;
    const first = this.messages[0];
    if (!ws || !this.hasOlder || this.loadingOlder || !first) return;
    this.loadingOlder = true;
    try {
      const page = await this.state.chat.messages(ws.id, this.channelId, { before: first.seq, limit: PAGE });
      this.hasOlder = page.hasMore;
      this.messages = mergeMessages(this.messages, page.messages);
      await this.render({ prepended: true });
    } finally {
      this.loadingOlder = false;
    }
  }

  private async openThread(id: string) {
    const ws = this.ws;
    if (!ws) return;
    this.threadId = id;
    let after = 0;
    for (let i = 0; i < 10; i++) {
      const page = await this.state.chat.replies(ws.id, this.channelId, id, after);
      this.messages = mergeMessages(this.messages, page.messages);
      if (!page.hasMore || !page.messages.length) break;
      after = newestSeq(page.messages);
    }
    await this.render({});
  }

  /** Uploads files straight from disk through the presigned links; the page only gets a name and an id. */
  private async attach() {
    const ws = this.ws;
    if (!ws) return;
    const files = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: "Attach" });
    for (const f of files ?? []) {
      const size = (await stat(f.fsPath)).size;
      if (size > MAX_FILE) { void vscode.window.showWarningMessage(`${basename(f.fsPath)} is larger than 50 MB.`); continue; }
      const target = await this.state.chat.uploadTarget(ws.id, this.channelId, { filename: basename(f.fsPath), size });
      // The upload link carries its own credential: our token is never sent to it.
      const res = await fetch(target.uploadUrl, { method: "PUT", headers: target.headers, body: await readFile(f.fsPath) });
      if (!res.ok) throw new Error(`Upload of ${basename(f.fsPath)} failed (${res.status})`);
      const att = await this.state.chat.confirmUpload(ws.id, this.channelId, target.uploadToken);
      void this.panel.webview.postMessage({ type: "attached", id: att.id, name: basename(f.fsPath) });
    }
  }
}

/** One editor tab per chat. */
export class ChatPanels {
  private readonly sessions = new Map<string, ChatSession>();

  constructor(private readonly state: State, private readonly store: ChatStore, private readonly hooks: ChatHooks) {}

  has(channelId: string) { return this.sessions.has(channelId); }

  async open(channelId: string) {
    const existing = this.sessions.get(channelId);
    if (existing) { existing.panel.reveal(); void existing.panel.webview.postMessage({ type: "focus" }); return; }
    const ws = this.state.workspace;
    if (!ws) return;
    await this.store.ensureLoaded();
    let c = this.store.channel(channelId);
    if (!c) c = await this.state.chat.channel(ws.id, channelId);
    if (!c.isMember && c.type === "PUBLIC" && !c.archived) {
      const join = await vscode.window.showInformationMessage(`Join #${c.name}?`, "Join");
      if (join !== "Join") return;
      await this.state.chat.join(ws.id, channelId);
      await this.store.load();
    } else if (!this.store.channel(channelId)) {
      await this.store.load();
    }
    if (!this.store.channel(channelId)) return void vscode.window.showWarningMessage("That chat is not available to you.");
    const panel = vscode.window.createWebviewPanel("synqonix.chat", "Chat", vscode.ViewColumn.Beside, { enableScripts: true, retainContextWhenHidden: true });
    const session = new ChatSession(channelId, panel, this.state, this.store, this.hooks);
    this.sessions.set(channelId, session);
    panel.onDidDispose(() => { session.dispose(); this.sessions.delete(channelId); });
    panel.onDidChangeViewState(() => session.onViewStateChanged());
    // The promise is returned so tests can wait for the action; VS Code ignores it.
    panel.webview.onDidReceiveMessage((m: FromPage) => this.hooks.run(() => session.handle(m)));
    await this.hooks.run(() => session.load());
    void panel.webview.postMessage({ type: "focus" });
  }

  onMessage(e: ChatMessageEvent) { this.sessions.get(e.channelId)?.onMessage(e); }
  async apply(channelId: string, m: ChatMessage) { await this.sessions.get(channelId)?.apply(m); }
  onTyping(e: { channelId: string; userId: string }) { this.sessions.get(e.channelId)?.onTyping(e.userId); }
  onChannelsChanged() { for (const s of this.sessions.values()) s.onChannelChanged(); }
  async catchUpAll() { await Promise.all([...this.sessions.values()].map((s) => s.catchUp().catch(() => undefined))); }
  async reloadAll() { await Promise.all([...this.sessions.values()].map((s) => s.load().catch(() => undefined))); }

  /** Posts a message from outside the tab (send code to chat) and opens the chat. */
  async send(channelId: string, body: string) {
    const ws = this.state.workspace;
    if (!ws) return;
    await this.state.chat.post(ws.id, channelId, body);
    await this.open(channelId);
  }
}
