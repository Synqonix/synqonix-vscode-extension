/**
 * The chat page, as HTML strings (no VS Code needed, so it is unit-tested).
 *
 * Like the task page it has a fixed shell and replaceable parts: the composer is part of the shell and is never
 * re-rendered, so a half-typed message survives every update. Everything from messages is escaped; links are only
 * ever `http(s)`; clicks are reported to the extension by `data-*` attributes, never by inline handlers.
 */
import type { Channel, ChatMessage } from "../api/types";
import { renderMarkdownLite } from "./markdown";
import { MENTION_SCRIPT } from "./mention-script";

/** The reactions offered by the "add reaction" button. */
export const EMOJIS = ["👍", "👎", "❤️", "🎉", "😄", "😮", "😢", "🙏", "👀", "🚀", "✅", "❌", "🔥", "💯", "🤔", "👏", "🙌", "💡", "🐛", "⚠️", "☕", "🎯", "🤝", "😅"];

export interface ChatViewContext {
  myId: string | undefined;
  canPost: boolean;
  /** Names for people who are no longer in a message's author field (not used for display of authors). */
  now: number;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const dayKey = (iso: string) => new Date(iso).toDateString();

function dayLabel(iso: string, now: number): string {
  const d = new Date(iso);
  const today = new Date(now);
  const yesterday = new Date(now - 86_400_000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", ...(d.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) });
}

const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

function renderReactions(m: ChatMessage, canPost: boolean): string {
  const items = m.reactions.map((r) => `<button class="react${r.reacted ? " mine" : ""}" data-action="react" data-id="${esc(m.id)}" data-emoji="${esc(r.emoji)}" title="${r.count} ${r.count === 1 ? "person" : "people"}"${canPost ? "" : " disabled"}>${esc(r.emoji)} ${r.count}</button>`);
  return items.length ? `<div class="reactions">${items.join("")}</div>` : "";
}

function renderTaskCards(m: ChatMessage): string {
  if (!m.tasks.length) return "";
  return `<div class="cards">${m.tasks.map((t) => `<a href="#" class="card" data-task="${esc(t.key)}"><span class="key">${esc(t.key)}</span> ${esc(t.title)} <span class="badge">${esc(t.status.name)}</span></a>`).join("")}</div>`;
}

function renderAttachments(m: ChatMessage): string {
  if (!m.attachments.length) return "";
  return `<div class="files">${m.attachments.map((a) => `<a href="#" class="file" data-action="download" data-att="${esc(a.id)}" data-id="${esc(m.id)}">📎 ${esc(a.filename)} <span class="meta">${formatSize(a.size)}</span></a>`).join("")}</div>`;
}

function renderActions(m: ChatMessage, ctx: ChatViewContext, inThread: boolean): string {
  const mine = !!ctx.myId && m.author?.userId === ctx.myId;
  const b = (action: string, label: string, extra = "") => `<button class="act" data-action="${action}" data-id="${esc(m.id)}"${extra}>${label}</button>`;
  return `<span class="actions">${[
    ctx.canPost ? `<button class="act" data-action="emoji" data-id="${esc(m.id)}">React</button>` : "",
    ctx.canPost && !inThread ? b("thread", "Reply") : "",
    mine && ctx.canPost ? b("edit", "Edit") : "",
    mine ? b("delete", "Delete") : "",
    b("createTask", "Create task"),
    b("linkTask", "Link task"),
    b("copy", "Copy"),
  ].join("")}</span>`;
}

/** One message. `head` shows the author and time; follow-ups from the same person just show the text. */
export function renderMessage(m: ChatMessage, ctx: ChatViewContext, opts: { head: boolean; inThread?: boolean }): string {
  if (m.deleted) return `<div class="msg deleted" data-msg="${esc(m.id)}"><span class="meta">This message was deleted.</span></div>`;
  const keys = new Set(m.tasks.map((t) => t.key).concat(m.taskKeys));
  const author = m.author?.name ?? "Deleted user";
  const replies = !opts.inThread && m.replyCount > 0
    ? `<a href="#" class="thread" data-action="thread" data-id="${esc(m.id)}">${m.replyCount} ${m.replyCount === 1 ? "reply" : "replies"}</a>`
    : "";
  return `<div class="msg${opts.head ? " head" : ""}" data-msg="${esc(m.id)}">
${opts.head ? `<div class="who"><strong>${esc(author)}</strong> <span class="meta">${esc(timeLabel(m.createdAt))}</span></div>` : ""}
<div class="body">${renderMarkdownLite(m.body, { taskKeys: keys })}${m.edited ? ' <span class="meta">(edited)</span>' : ""}</div>
${renderAttachments(m)}${renderTaskCards(m)}${renderReactions(m, ctx.canPost)}${replies}
${renderActions(m, ctx, !!opts.inThread)}
</div>`;
}

/** Messages in order with day separators; a message from the same person within 5 minutes continues the previous one. */
export function renderMessages(messages: ChatMessage[], ctx: ChatViewContext, opts: { inThread?: boolean } = {}): string {
  const out: string[] = [];
  let prev: ChatMessage | undefined;
  for (const m of messages) {
    const newDay = !prev || dayKey(prev.createdAt) !== dayKey(m.createdAt);
    if (newDay) out.push(`<div class="day"><span>${esc(dayLabel(m.createdAt, ctx.now))}</span></div>`);
    const continued = !newDay && prev && !prev.deleted && !m.deleted && prev.author?.userId === m.author?.userId && Date.parse(m.createdAt) - Date.parse(prev.createdAt) < 5 * 60_000;
    out.push(renderMessage(m, ctx, { head: !continued, inThread: opts.inThread }));
    prev = m;
  }
  return out.join("\n") || '<p class="meta empty">No messages yet. Say hello.</p>';
}

/** The title bar of the page: what chat this is, its topic, and who is there. */
export function renderHead(c: Channel, title: string, online: number): string {
  const sub = [c.type === "DIRECT" ? undefined : c.topic, c.type === "DIRECT" ? undefined : `${c.memberCount} member${c.memberCount === 1 ? "" : "s"}`, online ? `${online} online` : undefined].filter(Boolean).join(" · ");
  return `<h1>${esc(title)}</h1>${sub ? `<div class="meta">${esc(sub)}</div>` : ""}`;
}

/** Why nobody can post, or empty when they can. */
export function readOnlyReason(c: Channel): string {
  if (c.archived) return "This channel is archived.";
  if (!c.isMember) return "You have not joined this channel.";
  if (!c.canPost) return "You can read this chat but not post in it.";
  return "";
}

export function renderChatShell(opts: { canPost: boolean; reason: string; head: string; list: string; nonce: string; cspSource: string }): string {
  const { nonce, cspSource } = opts;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style nonce="${nonce}">
html,body{height:100%}body{margin:0;display:flex;flex-direction:column;font-family:var(--vscode-font-family);color:var(--vscode-foreground)}
#head{padding:8px 16px;border-bottom:1px solid var(--vscode-panel-border)}h1{font-size:1.15em;margin:0}
#main{flex:1;display:flex;min-height:0}#col{flex:1;display:flex;flex-direction:column;min-width:0}
#list{flex:1;overflow-y:auto;padding:8px 16px}#thread{width:38%;min-width:260px;border-left:1px solid var(--vscode-panel-border);display:none;flex-direction:column}
#thread.open{display:flex}#threadBody{flex:1;overflow-y:auto;padding:8px 12px}#threadHead{display:flex;justify-content:space-between;padding:8px 12px;border-bottom:1px solid var(--vscode-panel-border)}
.msg{position:relative;padding:2px 0 2px 0;line-height:1.45}.msg.head{margin-top:10px}.msg:hover{background:var(--vscode-list-hoverBackground)}
.meta{color:var(--vscode-descriptionForeground);font-size:.85em}.deleted{font-style:italic}.empty{padding:20px}
.day{text-align:center;margin:14px 0 6px;border-top:1px solid var(--vscode-panel-border);line-height:0}.day span{background:var(--vscode-editor-background);padding:0 10px;font-size:.8em;color:var(--vscode-descriptionForeground)}
.actions{display:none;position:absolute;right:4px;top:0;background:var(--vscode-editorWidget-background);border:1px solid var(--vscode-panel-border);border-radius:4px}.msg:hover .actions{display:flex}
button{font:inherit;color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground);border:1px solid transparent;border-radius:3px;padding:2px 8px;cursor:pointer}button.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
button.act{background:none;border:0;color:var(--vscode-textLink-foreground);font-size:.85em}button:disabled{opacity:.5;cursor:default}
.reactions{margin-top:2px}.react{margin-right:4px;padding:0 6px;border-radius:10px}.react.mine{border-color:var(--vscode-focusBorder)}
.card{display:inline-block;margin:3px 6px 0 0;padding:2px 8px;border:1px solid var(--vscode-panel-border);border-radius:4px;text-decoration:none}.key{font-family:var(--vscode-editor-font-family);color:var(--vscode-descriptionForeground)}
.badge{font-size:.8em;margin-left:4px;color:var(--vscode-descriptionForeground)}.file{display:inline-block;margin-right:10px}
.mention{background:var(--vscode-textBlockQuote-background);border-radius:3px;padding:0 3px;color:var(--vscode-textLink-foreground)}
pre{background:var(--vscode-textCodeBlock-background);padding:8px;border-radius:4px;overflow-x:auto}code{font-family:var(--vscode-editor-font-family)}
blockquote{margin:2px 0;padding-left:8px;border-left:3px solid var(--vscode-panel-border)}p{margin:2px 0}a{color:var(--vscode-textLink-foreground)}
#typing{height:1.3em;padding:0 16px;font-size:.85em;color:var(--vscode-descriptionForeground)}
#composer{padding:8px 16px 12px;border-top:1px solid var(--vscode-panel-border);position:relative}
#composer textarea{width:100%;box-sizing:border-box;min-height:54px;max-height:200px;resize:vertical;font:inherit;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,transparent);padding:6px}
#bar{display:flex;gap:8px;align-items:center;margin-top:6px}#chips span{margin-right:8px;font-size:.85em}
#suggest,#emojis{display:none;position:absolute;bottom:100%;left:16px;background:var(--vscode-editorWidget-background);border:1px solid var(--vscode-panel-border);border-radius:4px;z-index:5;max-height:200px;overflow-y:auto}
#suggest div{padding:3px 10px;cursor:pointer}#suggest div.on{background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground)}
#emojis{padding:4px;width:240px;flex-wrap:wrap}#emojis button{background:none;font-size:1.2em;padding:2px 4px}
#jump{display:none;position:absolute;right:24px;bottom:130px}#readonly{padding:12px 16px;color:var(--vscode-descriptionForeground);border-top:1px solid var(--vscode-panel-border)}
</style></head><body>
<div id="head">${opts.head}</div>
<div id="main">
 <div id="col">
  <div id="list">${opts.list}</div>
  <button id="jump" class="primary">Jump to latest</button>
  <div id="typing"></div>
  ${opts.canPost
    ? `<div id="composer"><div id="suggest"></div><div id="emojis">${EMOJIS.map((e) => `<button data-emoji="${esc(e)}">${esc(e)}</button>`).join("")}</div>
<textarea id="box" placeholder="Message (Enter to send, Shift+Enter for a new line)" aria-label="Message"></textarea>
<div id="bar"><button class="primary" id="send">Send</button><button id="attach">Attach</button><span id="chips"></span></div></div>`
    : `<div id="readonly">${esc(opts.reason)}</div>`}
 </div>
 <div id="thread"><div id="threadHead"><strong>Thread</strong><button id="closeThread">Close</button></div><div id="threadBody"></div>
  ${opts.canPost ? `<div style="padding:8px 12px"><textarea id="reply" style="width:100%;box-sizing:border-box;min-height:40px;font:inherit;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,transparent)" placeholder="Reply" aria-label="Reply"></textarea><button class="primary" id="sendReply" style="margin-top:4px">Reply</button></div>` : ""}
 </div>
</div>
<script nonce="${nonce}">
${MENTION_SCRIPT}
const vscode = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
const list = $("list"), box = $("box"), reply = $("reply");
let members = [], pending = [], threadId = null, emojiFor = null, tick = 0;
const nearBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 40;
const post = (m) => vscode.postMessage(m);
function view() { post({ type: "view", visible: document.visibilityState !== "hidden", focused: document.hasFocus(), atBottom: nearBottom() }); }
list.addEventListener("scroll", () => { $("jump").style.display = nearBottom() ? "none" : "block"; if (list.scrollTop < 30) post({ type: "older" }); view(); });
window.addEventListener("focus", view); window.addEventListener("blur", view); document.addEventListener("visibilitychange", view);
$("jump").addEventListener("click", () => { list.scrollTop = list.scrollHeight; view(); });
function send() {
  const body = box.value.trim();
  if (!body && !pending.length) return;
  post({ type: "send", body, attachmentIds: pending.map((p) => p.id) });
  box.value = ""; pending = []; $("chips").textContent = "";
}
if (box) {
  $("send").addEventListener("click", send);
  $("attach").addEventListener("click", () => post({ type: "attach" }));
  const mentions = attachMentions(box, $("suggest"), () => members, (q) => post({ type: "taskSuggest", q }));
  box.addEventListener("keydown", (e) => {
    if (mentions.key(e)) return;
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  box.addEventListener("input", () => { const now = Date.now(); if (now - tick > 3000) { tick = now; post({ type: "typing" }); } });
}
document.addEventListener("click", (e) => {
  const em = e.target.closest("#emojis [data-emoji]");
  if (em) { post({ type: "react", id: emojiFor, emoji: em.dataset.emoji, on: true }); $("emojis").style.display = "none"; return; }
  if ($("emojis")) $("emojis").style.display = "none";
  const t = e.target.closest("[data-task]");
  if (t) { e.preventDefault(); post({ type: "openTask", key: t.dataset.task }); return; }
  const a = e.target.closest("[data-action]");
  if (a) {
    e.preventDefault();
    const id = a.dataset.id, act = a.dataset.action;
    if (act === "emoji") { emojiFor = id; const p = $("emojis"); p.style.display = "flex"; return; }
    if (act === "thread") { threadId = id; $("thread").classList.add("open"); post({ type: "thread", id }); return; }
    if (act === "react") { post({ type: "react", id, emoji: a.dataset.emoji, on: !a.classList.contains("mine") }); return; }
    post({ type: act, id, att: a.dataset.att });
    return;
  }
  const l = e.target.closest("a[href]");
  if (l && /^https?:/i.test(l.getAttribute("href"))) { e.preventDefault(); post({ type: "link", href: l.getAttribute("href") }); }
});
$("closeThread").addEventListener("click", () => { threadId = null; $("thread").classList.remove("open"); post({ type: "thread", id: null }); });
if (reply) $("sendReply").addEventListener("click", () => { if (reply.value.trim() && threadId) { post({ type: "send", body: reply.value, parentId: threadId, attachmentIds: [] }); reply.value = ""; } });
// Updates replace the head, the messages and the thread, never the composer: what is being typed stays.
window.addEventListener("message", (e) => {
  const m = e.data || {};
  if (m.type === "render") {
    const before = list.scrollHeight, top = list.scrollTop, stick = nearBottom() || m.stick;
    $("head").innerHTML = m.head; list.innerHTML = m.list;
    if (stick) list.scrollTop = list.scrollHeight;
    else list.scrollTop = m.prepended ? top + (list.scrollHeight - before) : top;
    if (m.thread !== undefined && m.thread !== null) { $("threadBody").innerHTML = m.thread; $("thread").classList.add("open"); }
    if (m.thread === null) { threadId = null; $("thread").classList.remove("open"); }
    $("jump").style.display = nearBottom() ? "none" : "block";
    view();
  } else if (m.type === "typing") { $("typing").textContent = m.text || ""; }
  else if (m.type === "members") { members = m.members || []; }
  else if (m.type === "taskSuggestions") { mentions.showTasks(m.q, m.tasks); }
  else if (m.type === "attached") { pending.push({ id: m.id, name: m.name }); const s = document.createElement("span"); s.textContent = "📎 " + m.name; $("chips").appendChild(s); }
  else if (m.type === "focus" && box) { box.focus(); }
});
view();
</script>
</body></html>`;
}
