import { describe, expect, it } from "vitest";
import type { Channel, ChatMessage } from "../api/types";
import { browsable, chatTitle, codeMessage, fileReference, HiddenChats, isShown, mergeMessages, needsFetch, newestSeq, personalise, sections, titleFromMessage, shouldMarkRead, trimOldest, unreadTotal, withIncoming } from "./chat";

const ch = (id: string, over: Partial<Channel> = {}): Channel => ({
  id, type: "PUBLIC", name: id, topic: null, projectId: null, archived: false, memberCount: 3, isMember: true, isAdmin: false, canPost: true,
  unreadCount: 0, mentionCount: 0, lastSeq: 0, lastReadSeq: 0, lastMessageAt: null, participants: [], ...over,
});
const msg = (id: string, seq: number, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id, channelId: "c", seq, parentId: null, author: { userId: "u1", name: "Ann" }, body: id, deleted: false, edited: false, createdAt: "2026-03-01T10:00:00Z",
  editedAt: null, replyCount: 0, lastReplyAt: null, reactions: [], attachments: [], taskKeys: [], tasks: [], ...over,
});
class Mem { data = new Map<string, unknown>(); get<T>(k: string) { return this.data.get(k) as T | undefined; } async update(k: string, v: unknown) { if (v === undefined) this.data.delete(k); else this.data.set(k, v); } }

describe("hidden chats", () => {
  it("are remembered per server, user and workspace, so every VS Code workspace on the machine agrees", async () => {
    const store = new Mem();
    let scope: string | undefined = "http://api|u1|w1";
    const a = new HiddenChats(store, () => scope);
    await a.hide("c1");
    expect(new HiddenChats(store, () => "http://api|u1|w1").has("c1")).toBe(true); // another VS Code workspace
    expect(new HiddenChats(store, () => "http://api|u1|w2").has("c1")).toBe(false); // another Synqonix workspace
    expect(new HiddenChats(store, () => "http://api|u2|w1").has("c1")).toBe(false); // another person
    await a.show("c1");
    expect(a.has("c1")).toBe(false);
    expect(store.data.size).toBe(0); // nothing left behind
    scope = undefined;
    await a.hide("c2"); // not signed in: nothing stored
    expect(store.data.size).toBe(0);
  });
});

describe("what the chat list shows", () => {
  const all = [
    ch("general"), ch("dev", { projectId: "p1", name: "SYN" }), ch("quiet", { unreadCount: 4 }), ch("loud", { unreadCount: 2, mentionCount: 1 }),
    ch("old", { archived: true }), ch("elsewhere", { isMember: false }),
    ch("dm1", { type: "DIRECT", name: null, lastMessageAt: "2026-03-02T00:00:00Z", participants: [{ userId: "me", name: "Me" }, { userId: "u2", name: "Bea" }] }),
    ch("dm2", { type: "DIRECT", name: null, lastMessageAt: "2026-03-03T00:00:00Z", participants: [{ userId: "me", name: "Me" }, { userId: "u3", name: "Cy" }] }),
  ];
  const hidden = new Set(["quiet", "loud"]);

  it("groups chats, newest direct message first, and leaves out archived, unjoined and hidden ones", () => {
    const s = sections(all, hidden);
    expect(s.project.map((c) => c.id)).toEqual(["dev"]);
    expect(s.channels.map((c) => c.id)).toEqual(["general", "loud"].sort()); // "loud" is hidden but mentions the person
    expect(s.direct.map((c) => c.id)).toEqual(["dm2", "dm1"]);
    expect(isShown(all[2], hidden)).toBe(false);
  });

  it("counts unread messages, but a hidden chat only counts its mentions", () => {
    expect(unreadTotal(all, hidden)).toBe(1); // "quiet" hidden with no mention: 0; "loud" hidden with one mention: 1
    expect(unreadTotal(all, new Set())).toBe(6);
  });

  it("offers joinable public channels and hidden ones to browse", () => {
    const b = browsable(all, hidden);
    expect(b.joinable.map((c) => c.id)).toEqual(["elsewhere"]);
    expect(b.hidden.map((c) => c.id)).toEqual(["quiet", "loud"]);
  });

  it("names direct messages after the other people", () => {
    expect(chatTitle(all[6], "me")).toBe("Bea");
    expect(chatTitle(all[0], "me")).toBe("# general");
  });
});

describe("counts after a live message", () => {
  const c = ch("c", { lastSeq: 5, lastReadSeq: 5 });
  it("adds an unread when nobody is looking, and a mention when the person is mentioned", () => {
    expect(withIncoming(c, msg("m", 6, { body: "hi [@Dev](team:t1)" }), "me", false, ["t1"]).mentionCount).toBe(c.mentionCount + 1);
    expect(withIncoming(c, msg("m", 6, { body: "hi [@Dev](team:t2)" }), "me", false, ["t1"]).mentionCount).toBe(c.mentionCount);
    const n = withIncoming(c, msg("m", 6, { body: "hi [@Me](mention:me)" }), "me", false);
    expect(n).toMatchObject({ lastSeq: 6, unreadCount: 1, mentionCount: 1, lastReadSeq: 5 });
  });
  it("does not count the person's own messages, or ones in the chat they are looking at", () => {
    expect(withIncoming(c, msg("m", 6, { author: { userId: "me", name: "Me" } }), "me", false)).toMatchObject({ unreadCount: 0, lastReadSeq: 6 });
    expect(withIncoming(c, msg("m", 6), "me", true)).toMatchObject({ unreadCount: 0, lastReadSeq: 6 });
  });
  it("does not count a message twice (a catch-up can overlap live events)", () => {
    const once = withIncoming(c, msg("m", 6), "me", false);
    expect(withIncoming(once, msg("m", 6), "me", false)).toBe(once);
  });
});

describe("merging messages", () => {
  it("orders by seq, replaces an edited message and never duplicates", () => {
    const merged = mergeMessages([msg("a", 1), msg("c", 3)], [msg("b", 2), msg("c", 3, { body: "edited", edited: true }), msg("a", 1)]);
    expect(merged.map((m) => m.id)).toEqual(["a", "b", "c"]);
    expect(merged[2].body).toBe("edited");
    expect(newestSeq(merged)).toBe(3);
  });
  it("keeps only the newest when trimming", () => {
    expect(trimOldest([msg("a", 1), msg("b", 2), msg("c", 3)], 2).map((m) => m.id)).toEqual(["b", "c"]);
  });
  it("marks read only when the newest message can actually be seen", () => {
    const seen = { visible: true, focused: true, atBottom: true, lastSeq: 9, lastReadSeq: 5 };
    expect(shouldMarkRead(seen)).toBe(true);
    for (const k of ["visible", "focused", "atBottom"] as const) expect(shouldMarkRead({ ...seen, [k]: false })).toBe(false);
    expect(shouldMarkRead({ ...seen, lastReadSeq: 9 })).toBe(false);
  });
});

describe("sending code to chat", () => {
  it("links to the line on GitHub when it can, and otherwise names the file", () => {
    expect(fileReference("src/a b.ts", 12, "https://github.com/o/r.git", "main")).toBe("[src/a b.ts:12](https://github.com/o/r/blob/main/src/a%20b.ts#L12)");
    expect(fileReference("src/a.ts", 3, undefined, undefined)).toBe("src/a.ts:3");
  });
  it("uses a fence the code cannot close, trims trailing space and cleans the language", () => {
    const m = codeMessage({ note: " look ", code: "const s = ```x```;\n  \n", language: "type script!", path: "a.ts", line: 1 });
    expect(m).toBe("look\n\n````typescript\nconst s = ```x```;\n````\n\na.ts:1");
  });
  it("does not need a note", () => {
    expect(codeMessage({ code: "x", path: "a.ts", line: 2 })).toBe("```\nx\n```\n\na.ts:2");
  });
});

describe("a task title from a message", () => {
  it("uses the first line as plain text and keeps it short", () => {
    expect(titleFromMessage("**Login** fails for [@Bea](mention:u2) on [Safari](https://x.test)\nmore detail")).toBe("Login fails for @Bea on Safari");
    expect(titleFromMessage("\n```\ncode\n```\nThe real line")).toBe("code");
    expect(titleFromMessage("")).toBe("");
    const long = titleFromMessage("x".repeat(300));
    expect(long.length).toBe(118);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("live messages are made personal", () => {
  const card = { id: "t", key: "SYN-1", title: "x", type: "TASK" as const, status: { id: "s", name: "To do", category: "TODO" as const, color: "#000" } };
  it("marks your own reactions and keeps task cards the event could not know", () => {
    const known = msg("m", 1, { tasks: [card] });
    const live = msg("m", 1, { reactions: [{ emoji: "👍", count: 2, userIds: ["me", "u2"], reacted: false }, { emoji: "🎉", count: 1, userIds: ["u2"], reacted: false }] });
    const p = personalise(live, known, "me");
    expect(p.reactions.map((r) => r.reacted)).toEqual([true, false]);
    expect(p.tasks).toEqual([card]);
  });
  it("asks the server for cards only when a task is involved", () => {
    expect(needsFetch("created", msg("m", 1), undefined)).toBe(false);
    expect(needsFetch("created", msg("m", 1, { taskKeys: ["SYN-1"] }), undefined)).toBe(true);
    expect(needsFetch("updated", msg("m", 1), undefined)).toBe(true); // an edit or a link: unknown which
    expect(needsFetch("reactions", msg("m", 1, { taskKeys: ["SYN-1"] }), undefined)).toBe(false);
    expect(needsFetch("deleted", msg("m", 1, { deleted: true }), undefined)).toBe(false);
  });
});
