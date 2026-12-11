/**
 * Chat rules that do not depend on VS Code: which chats are shown, what counts as unread,
 * and how messages from the server and from live events combine into one ordered list.
 */
import type { Channel, ChatMessage } from "../api/types";
import type { KeyValueStore } from "./cache";

// ---------------------------------------------------------------- hidden chats

/**
 * Chats the person chose to hide. Kept per server, user and Synqonix workspace, so a chat hidden in one
 * VS Code workspace stays hidden in every other one on this machine. Hiding is local: the person stays a member.
 */
export class HiddenChats {
  constructor(private readonly store: KeyValueStore, private readonly scope: () => string | undefined) {}

  private get key() {
    const s = this.scope();
    return s ? `synqonix.hiddenChats:${s}` : undefined;
  }

  ids(): Set<string> {
    const k = this.key;
    return new Set((k && this.store.get<string[]>(k)) || []);
  }

  has(id: string) { return this.ids().has(id); }

  async hide(id: string) { await this.write((s) => s.add(id)); }
  async show(id: string) { await this.write((s) => s.delete(id)); }

  private async write(change: (s: Set<string>) => unknown) {
    const k = this.key;
    if (!k) return;
    const s = this.ids();
    change(s);
    await this.store.update(k, s.size ? [...s] : undefined);
  }
}

// ---------------------------------------------------------------- the list

/** A hidden chat stays quiet unless someone mentioned the person in it. */
export const isShown = (c: Channel, hidden: Set<string>) => c.isMember && !c.archived && (!hidden.has(c.id) || c.mentionCount > 0);

export interface ChatSections {
  project: Channel[];
  channels: Channel[];
  direct: Channel[];
}

/** The channels of the sidebar: projects' own channels, other channels, and direct messages. Hidden ones are left out. */
export function sections(all: Channel[], hidden: Set<string>): ChatSections {
  const shown = all.filter((c) => isShown(c, hidden));
  const byName = (a: Channel, b: Channel) => (a.name ?? "").localeCompare(b.name ?? "");
  return {
    project: shown.filter((c) => c.type !== "DIRECT" && c.projectId).sort(byName),
    channels: shown.filter((c) => c.type !== "DIRECT" && !c.projectId).sort(byName),
    direct: shown.filter((c) => c.type === "DIRECT").sort((a, b) => Date.parse(b.lastMessageAt ?? "0") - Date.parse(a.lastMessageAt ?? "0")),
  };
}

/** Chats offered by "Browse channels": ones the person could join, and ones they hid. */
export function browsable(all: Channel[], hidden: Set<string>): { joinable: Channel[]; hidden: Channel[] } {
  const live = all.filter((c) => !c.archived && c.type !== "DIRECT");
  return {
    joinable: live.filter((c) => !c.isMember && c.type === "PUBLIC"),
    hidden: all.filter((c) => c.isMember && hidden.has(c.id)),
  };
}

/** What a chat's name is in the list: its name, or for direct messages the other people. */
export function chatTitle(c: Channel, myId: string | undefined): string {
  if (c.type !== "DIRECT") return `# ${c.name ?? "channel"}`;
  const others = c.participants.filter((p) => p.userId !== myId).map((p) => p.name);
  return (others.length ? others : c.participants.map((p) => p.name)).join(", ") || "Direct message";
}

/** Unread messages across the shown chats; a hidden chat with a mention counts only its mentions. */
export function unreadTotal(all: Channel[], hidden: Set<string>): number {
  return all
    .filter((c) => c.isMember && !c.archived)
    .reduce((n, c) => n + (hidden.has(c.id) ? c.mentionCount : c.unreadCount), 0);
}

/** Applies a new message to the counts of its channel without refetching the list. */
export function withIncoming(c: Channel, m: ChatMessage, myId: string | undefined, viewing: boolean, myTeamIds: readonly string[] = []): Channel {
  if (m.seq <= c.lastSeq && m.parentId === null) return c; // already counted
  const mine = m.author?.userId === myId;
  const read = mine || viewing;
  return {
    ...c,
    lastSeq: Math.max(c.lastSeq, m.seq),
    lastMessageAt: m.createdAt,
    lastReadSeq: read ? Math.max(c.lastReadSeq, m.seq) : c.lastReadSeq,
    unreadCount: read ? c.unreadCount : c.unreadCount + 1,
    mentionCount: !read && myId && (m.body.includes(`(mention:${myId})`) || myTeamIds.some((t) => m.body.includes(`(team:${t})`))) ? c.mentionCount + 1 : c.mentionCount,
  };
}

// ---------------------------------------------------------------- messages

/**
 * Combines what is shown with what just arrived. A message already present is replaced (it may have been edited,
 * deleted or reacted to), a new one is added, and the result is ordered by `seq` so a catch-up that overlaps live events
 * never shows duplicates or a different order.
 */
export function mergeMessages(current: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

/**
 * A live event is built without knowing who is looking: nothing is marked as "yours" and task cards are missing.
 * This adds what is known locally (your reactions, cards the message already had). Whether the cards need
 * fetching is reported by `needsFetch`.
 */
export function personalise(incoming: ChatMessage, known: ChatMessage | undefined, myId: string | undefined): ChatMessage {
  return {
    ...incoming,
    reactions: incoming.reactions.map((r) => ({ ...r, reacted: !!myId && r.userIds.includes(myId) })),
    tasks: incoming.tasks.length ? incoming.tasks : (known?.tasks ?? []),
  };
}

/** A message that mentions or links tasks needs its cards from the server, which knows which ones this person may see. */
export const needsFetch = (type: string, m: ChatMessage, known: ChatMessage | undefined) =>
  type !== "deleted" && type !== "reactions" && !m.deleted && (type === "updated" || m.taskKeys.length > 0 || (known?.tasks.length ?? 0) > 0);

/** Top-level messages only (replies live in their thread). */
export const topLevel = (ms: ChatMessage[]) => ms.filter((m) => m.parentId === null);

export const replies = (ms: ChatMessage[], parentId: string) => ms.filter((m) => m.parentId === parentId);

/** The newest `seq` known, to catch up from after a reconnect. */
export const newestSeq = (ms: ChatMessage[]) => ms.reduce((n, m) => Math.max(n, m.seq), 0);

/** Keeps memory bounded: when the person is at the bottom, only the newest messages stay. */
export function trimOldest(ms: ChatMessage[], keep: number): ChatMessage[] {
  return ms.length > keep ? ms.slice(ms.length - keep) : ms;
}

/** Read only when the person can actually see the newest message: tab visible, focused, and scrolled to the bottom. */
export const shouldMarkRead = (s: { visible: boolean; focused: boolean; atBottom: boolean; lastSeq: number; lastReadSeq: number }) =>
  s.visible && s.focused && s.atBottom && s.lastSeq > s.lastReadSeq;

/** A task title from a message: its first line, with mentions as plain @names, cut to a sensible length. */
export function titleFromMessage(body: string): string {
  const first = body.split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("```")) ?? "";
  const plain = first.replace(/\[@([^\]]+)\]\((?:mention|team):[^)]+\)/g, "@$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*_`>#]+/g, "").replace(/\s+/g, " ").trim();
  return plain.length > 120 ? `${plain.slice(0, 117).trimEnd()}…` : plain;
}

// ---------------------------------------------------------------- developer tools

/** A GitHub link to a line, when the repository has one; otherwise just `path:line`. */
export function fileReference(path: string, line: number, repoUrl: string | undefined, ref: string | undefined): string {
  const label = `${path}:${line}`;
  if (!repoUrl || !ref) return label;
  const base = repoUrl.replace(/\.git$/, "").replace(/\/+$/, "");
  return `[${label}](${base}/blob/${encodeURIComponent(ref)}/${path.split("/").map(encodeURIComponent).join("/")}#L${line})`;
}

/** The message sent by "Send selection to chat": a note, the code in a fence that cannot be closed by the code itself, and where it is from. */
export function codeMessage(opts: { note?: string; code: string; language?: string; path: string; line: number; repoUrl?: string; ref?: string }): string {
  const longest = Math.max(2, ...[...opts.code.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  const code = opts.code.replace(/\s+$/, "");
  return [
    opts.note?.trim(),
    `${fence}${(opts.language ?? "").replace(/[^\w+#-]/g, "")}\n${code}\n${fence}`,
    fileReference(opts.path, opts.line, opts.repoUrl, opts.ref),
  ].filter(Boolean).join("\n\n");
}
