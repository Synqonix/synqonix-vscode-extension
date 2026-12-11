import { describe, expect, it } from "vitest";
import type { Channel, ChatMessage } from "../api/types";
import { EMOJIS, formatSize, readOnlyReason, renderChatShell, renderHead, renderMessage, renderMessages } from "./chat-view";

const msg = (id: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id, channelId: "c", seq: 1, parentId: null, author: { userId: "u1", name: "Ann" }, body: "hello", deleted: false, edited: false, createdAt: "2026-03-10T10:00:00Z",
  editedAt: null, replyCount: 0, lastReplyAt: null, reactions: [], attachments: [], taskKeys: [], tasks: [], ...over,
});
const ctx = { myId: "u1", canPost: true, now: Date.parse("2026-03-10T12:00:00Z") };
const chan = (over: Partial<Channel> = {}): Channel => ({
  id: "c", type: "PUBLIC", name: "general", topic: "All things", projectId: null, archived: false, memberCount: 2, isMember: true, isAdmin: false, canPost: true,
  unreadCount: 0, mentionCount: 0, lastSeq: 0, lastReadSeq: 0, lastMessageAt: null, participants: [], ...over,
});

describe("chat messages", () => {
  it("escapes everything a person writes, including names, reactions and file names", () => {
    const html = renderMessage(msg("m", {
      body: "<img src=x onerror=alert(1)> [click](javascript:alert(1)) [ok](https://example.com)",
      author: { userId: "u2", name: "<script>x</script>" },
      reactions: [{ emoji: "<b>", count: 1, userIds: [], reacted: false }],
      attachments: [{ id: "a", filename: '"><svg onload=1>', mimeType: "text/html", size: 5 }],
    }), ctx, { head: true });
    expect(html).not.toMatch(/<script|<img|<svg|<b>/i);
    expect(html).not.toMatch(/href="javascript:/i); // shown as plain text, never a link
    expect(html).toContain("https://example.com");
  });

  it("shows mentions, clickable task keys for known tasks only, edited and deleted states", () => {
    const html = renderMessage(msg("m", { body: "Ask [@Bea](mention:u2) about SYN-12 and ABC-9", taskKeys: ["SYN-12"], edited: true }), ctx, { head: true });
    expect(html).toContain('class="mention">@Bea');
    expect(html).toContain('data-task="SYN-12"');
    expect(html).not.toContain('data-task="ABC-9"');
    expect(html).toContain("(edited)");
    const gone = renderMessage(msg("m", { deleted: true, body: "" }), ctx, { head: true });
    expect(gone).toContain("This message was deleted.");
    expect(gone).not.toContain("data-action");
  });

  it("offers edit and delete only on your own messages, and nothing that posts when you cannot post", () => {
    const own = renderMessage(msg("m"), ctx, { head: true });
    expect(own).toContain('data-action="edit"');
    expect(own).toContain('data-action="delete"');
    const theirs = renderMessage(msg("m", { author: { userId: "u2", name: "Bea" } }), ctx, { head: true });
    expect(theirs).not.toContain('data-action="edit"');
    expect(theirs).not.toContain('data-action="delete"');
    const readOnly = renderMessage(msg("m", { reactions: [{ emoji: "👍", count: 1, userIds: ["u1"], reacted: true }] }), { ...ctx, canPost: false }, { head: true });
    expect(readOnly).not.toContain('data-action="thread"');
    expect(readOnly).not.toContain('data-action="edit"');
    expect(readOnly).toMatch(/class="react mine"[^>]*disabled/);
  });

  it("shows reactions with counts, replies, files and task cards", () => {
    const html = renderMessage(msg("m", {
      reactions: [{ emoji: "👍", count: 2, userIds: ["u2"], reacted: false }], replyCount: 3,
      attachments: [{ id: "a", filename: "log.txt", mimeType: "text/plain", size: 2048 }],
      tasks: [{ id: "t", key: "SYN-1", title: "Fix it", type: "TASK", status: { id: "s", name: "To do", category: "TODO", color: "#000" } }],
    }), ctx, { head: true });
    expect(html).toContain("👍 2");
    expect(html).toContain("3 replies");
    expect(html).toContain("log.txt");
    expect(html).toContain("2 KB");
    expect(html).toContain("SYN-1");
    expect(html).toContain("To do");
  });

  it("groups quick messages by the same person, with a separator for each day", () => {
    const html = renderMessages([
      msg("a", { createdAt: "2026-03-09T10:00:00Z" }),
      msg("b", { createdAt: "2026-03-10T10:00:00Z" }),
      msg("c", { createdAt: "2026-03-10T10:02:00Z" }),
      msg("d", { createdAt: "2026-03-10T10:20:00Z" }),
      msg("e", { createdAt: "2026-03-10T10:21:00Z", author: { userId: "u2", name: "Bea" } }),
    ], ctx);
    expect(html).toContain("Yesterday");
    expect(html).toContain("Today");
    const heads = [...html.matchAll(/class="msg head" data-msg="(\w)"/g)].map((m) => m[1]);
    expect(heads).toEqual(["a", "b", "d", "e"]); // c continues b
  });

  it("invites the first message in an empty chat", () => {
    expect(renderMessages([], ctx)).toContain("No messages yet");
  });
});

describe("chat page", () => {
  it("has one composer in the shell that update parts never contain, so typing survives updates", () => {
    const list = renderMessages([msg("a")], ctx);
    expect(list).not.toContain("<textarea");
    const page = renderChatShell({ canPost: true, reason: "", head: "h", list, nonce: "n1", cspSource: "x" });
    expect([...page.matchAll(/id="box"/g)]).toHaveLength(1);
    expect(page).toContain("nonce-n1");
    expect(page).toContain("script-src 'nonce-n1'");
    expect(page).not.toMatch(/\son(click|error|load)=/i); // no inline handlers
    for (const e of EMOJIS) expect(page).toContain(`data-emoji="${e}"`);
    expect(page).toContain('m.type === "render"');
  });

  it("shows why nobody can post instead of a composer", () => {
    const page = renderChatShell({ canPost: false, reason: readOnlyReason(chan({ archived: true })), head: "h", list: "", nonce: "n", cspSource: "x" });
    expect(page).not.toContain('id="box"');
    expect(page).toContain("This channel is archived.");
    expect(readOnlyReason(chan({ isMember: false }))).toMatch(/not joined/);
    expect(readOnlyReason(chan({ canPost: false }))).toMatch(/not post/);
    expect(readOnlyReason(chan())).toBe("");
  });

  it("titles the page with topic, members and who is online", () => {
    expect(renderHead(chan(), "# general", 1)).toContain("All things · 2 members · 1 online");
    expect(renderHead(chan({ type: "DIRECT", topic: null }), "Bea", 0)).not.toContain("members");
    expect(renderHead(chan({ topic: "<b>" }), "x", 0)).not.toContain("<b>");
  });

  it("formats sizes", () => {
    expect([formatSize(12), formatSize(2048), formatSize(5 * 1024 * 1024)]).toEqual(["12 B", "2 KB", "5.0 MB"]);
  });
});

describe("the script inside the chat page", () => {
  const page = renderChatShell({ canPost: true, reason: "", head: "h", list: "", nonce: "n", cspSource: "x" });
  const script = /<script nonce="n">([\s\S]*)<\/script>/.exec(page)![1];

  it("is valid JavaScript (nothing else would catch a typo until someone opens a chat)", () => {
    expect(() => new Function("acquireVsCodeApi", "document", "window", script)).not.toThrow();
  });

  it("sends the typed message and clears the box, and leaves the box alone when an update arrives", () => {
    const posted: unknown[] = [];
    const els = new Map<string, Record<string, unknown>>();
    const el = (id: string) => {
      if (!els.has(id)) els.set(id, { id, value: "", style: {}, classList: { add() {}, remove() {}, contains: () => false }, scrollTop: 0, scrollHeight: 100, clientHeight: 100, innerHTML: "", textContent: "", selectionStart: 0, listeners: {} as Record<string, (e: unknown) => void>, addEventListener(t: string, f: (e: unknown) => void) { (this.listeners as Record<string, (e: unknown) => void>)[t] = f; }, appendChild() {}, focus() {} });
      return els.get(id)!;
    };
    const winListeners: Record<string, (e: unknown) => void> = {};
    const doc = { getElementById: el, addEventListener() {}, visibilityState: "visible", createElement: () => ({}) };
    const win = { addEventListener: (t: string, f: (e: unknown) => void) => { winListeners[t] = f; } };
    new Function("acquireVsCodeApi", "document", "window", script)(() => ({ postMessage: (m: unknown) => posted.push(m) }), { ...doc, hasFocus: () => true }, win);
    const box = el("box");
    box.value = "hello there";
    (el("send").listeners as Record<string, () => void>).click();
    expect(posted).toContainEqual({ type: "send", body: "hello there", attachmentIds: [] });
    expect(box.value).toBe("");
    box.value = "half typed";
    winListeners.message({ data: { type: "render", head: "H", list: "<p>new</p>", thread: undefined } });
    expect(el("list").innerHTML).toBe("<p>new</p>");
    expect(box.value).toBe("half typed"); // an update never touches the composer
  });
});

