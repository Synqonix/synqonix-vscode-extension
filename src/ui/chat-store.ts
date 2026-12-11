import * as vscode from "vscode";
import type { Channel, ChatMessageEvent } from "../api/types";
import { SynqonixError } from "../core/api";
import { cachedLoad } from "../core/cache";
import { chatTitle, unreadTotal, withIncoming } from "../core/chat";
import type { State } from "./state";

/**
 * The channel list of the Synqonix workspace, with unread counts kept up to date from live events.
 * The chat sidebar, the open chat tabs and the unread badge all read from here, so they always agree.
 */
export class ChatStore {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  channels: Channel[] = [];
  /// Whether the last load came from the offline copy (the time it was saved).
  staleSince: number | undefined;
  error: string | undefined;
  private loadedFor: string | undefined;
  /** Users online in this workspace, from presence. */
  online = new Set<string>();
  /** Chats whose tab is open and focused: messages arriving there are read as they arrive. */
  private readonly viewing = new Set<string>();
  /** Who shows a pop-up for a message, set by the extension. */
  onDirectMessage: (c: Channel, text: string, author: string) => void = () => undefined;

  constructor(private readonly state: State) {}

  get unread() { return unreadTotal(this.channels, this.state.hidden.ids()); }
  channel(id: string) { return this.channels.find((c) => c.id === id); }
  title(c: Channel) { return chatTitle(c, this.state.me?.id); }

  setViewing(channelId: string, on: boolean) { if (on) this.viewing.add(channelId); else this.viewing.delete(channelId); }

  /** (Re)loads the list. Without a workspace or sign-in the list is empty. */
  async load() {
    const ws = this.state.workspace;
    if (!this.state.signedIn || !ws) {
      this.channels = [];
      this.loadedFor = undefined;
      this.emitter.fire();
      return;
    }
    try {
      await this.state.loadMe();
      await this.state.loadTeams(ws.id).catch(() => undefined);
      const { data, staleSince } = await cachedLoad<Channel[]>(this.state.cache, `chat:${ws.id}`, () => this.state.chat.channels(ws.id));
      this.channels = data;
      this.staleSince = staleSince;
      this.error = undefined;
      this.loadedFor = ws.id;
    } catch (e) {
      if (e instanceof SynqonixError && e.kind === "unauthorized") await vscode.commands.executeCommand("synqonix.handleUnauthorized");
      this.error = e instanceof Error ? e.message : "Could not load chats";
    }
    this.emitter.fire();
  }

  /** The list was loaded for another workspace or never: fetch it. */
  async ensureLoaded() {
    if (this.loadedFor !== this.state.workspace?.id) await this.load();
  }

  /** A live message: counts change without refetching the list. A chat not in the list yet means something was created, so reload. */
  async onMessage(e: ChatMessageEvent) {
    let c = this.channel(e.channelId);
    if (!c) {
      // A chat we have not seen yet (someone just started it): load the list, which already counts this message.
      await this.load();
      c = this.channel(e.channelId);
      if (!c) return;
    }
    if (e.type !== "created") return;
    const me = this.state.me?.id;
    const next = withIncoming(c, e.message, me, this.viewing.has(c.id), this.state.myTeamIds);
    if (next !== c) {
      this.channels = this.channels.map((x) => (x.id === c!.id ? next : x));
      this.emitter.fire();
    }
    // A direct message gets a pop-up unless the chat is hidden, open, or the person wrote it themselves.
    const fromOther = e.message.author?.userId !== me;
    if (c.type === "DIRECT" && fromOther && !this.viewing.has(c.id) && !this.state.hidden.has(c.id) && e.message.parentId === null && !(me && e.message.body.includes(`(mention:${me})`))) {
      this.onDirectMessage(c, e.message.body, e.message.author?.name ?? "Someone");
    }
  }

  /** The person read a chat (here or elsewhere). */
  markReadLocally(channelId: string, seq: number) {
    const c = this.channel(channelId);
    if (!c) return;
    const lastReadSeq = Math.max(c.lastReadSeq, seq);
    const read = lastReadSeq >= c.lastSeq;
    this.channels = this.channels.map((x) => (x.id === channelId ? { ...x, lastReadSeq, unreadCount: read ? 0 : x.unreadCount, mentionCount: read ? 0 : x.mentionCount } : x));
    this.emitter.fire();
  }

  async hide(channelId: string) { await this.state.hidden.hide(channelId); this.emitter.fire(); }
  async show(channelId: string) { await this.state.hidden.show(channelId); this.emitter.fire(); }

  setPresence(userId: string, online: boolean) {
    if (online) this.online.add(userId); else this.online.delete(userId);
    this.emitter.fire();
  }
}
