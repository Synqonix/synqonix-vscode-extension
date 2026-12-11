import type { Notification as ApiNotification } from "../api/types";
import { covers, type Selection } from "./selection";

export type Notification = ApiNotification;

/** Kinds worth interrupting someone for; everything else stays in the inbox. */
export const DEFAULT_TOAST_TYPES: Notification["type"][] = ["ASSIGNED", "MENTIONED", "CHAT_MENTION", "OVERDUE", "DUE_SOON", "CI_FAILED"];

/**
 * Whether to interrupt for this one: a kind worth it, and from a chosen project. Chat mentions (from any
 * channel) and notifications that belong to no project always get through.
 */
export function shouldToast(n: Notification, sel: Selection | undefined, types: Notification["type"][] = DEFAULT_TOAST_TYPES): boolean {
  if (!types.includes(n.type)) return false;
  return n.type === "CHAT_MENTION" || covers(sel, n.projectId);
}

/** Codicon for each kind of notification. */
export const notificationIcon = (t: Notification["type"]): string =>
  ({
    ASSIGNED: "person-add", MENTIONED: "mention", CHAT_MENTION: "comment-discussion", COMMENTED: "comment", STATUS_CHANGED: "arrow-swap",
    DUE_SOON: "clock", OVERDUE: "warning", SPRINT_STARTED: "play", SPRINT_COMPLETED: "check-all", PR_OPENED: "git-pull-request",
    PR_MERGED: "git-merge", CI_FAILED: "error",
  })[t] ?? "bell";

/** "just now", "5m", "3h", "2d", or the date for older ones. */
export function ageLabel(iso: string, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86_400) return `${Math.floor(s / 86_400)}d`;
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/**
 * From an inbox page (newest first), the unread notifications that appeared after `lastSeen`
 * (an ISO timestamp), and the new high-water mark.
 */
export function pickNew(items: Notification[], lastSeen: string | undefined): { fresh: Notification[]; newest: string | undefined } {
  const newest = items.reduce<string | undefined>((m, n) => (!m || n.surfacedAt > m ? n.surfacedAt : m), lastSeen);
  const fresh = lastSeen === undefined ? [] : items.filter((n) => !n.read && n.surfacedAt > lastSeen);
  return { fresh, newest };
}

export interface PollerDeps {
  fetch(): Promise<Notification[]>;
  getLastSeen(): string | undefined;
  setLastSeen(value: string): void | Promise<void>;
  onNew(fresh: Notification[]): void;
  onError?(e: unknown): void;
  intervalMs: number;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
}

/**
 * Polls the inbox. The first poll only records where things stand, so installing the extension
 * does not flood the editor with old notifications; later polls announce what is new.
 */
export class NotificationPoller {
  private handle: unknown;
  private running = false;

  constructor(private readonly d: PollerDeps) {}

  async pollOnce(): Promise<Notification[]> {
    try {
      const items = await this.d.fetch();
      const { fresh, newest } = pickNew(items, this.d.getLastSeen());
      if (newest && newest !== this.d.getLastSeen()) await this.d.setLastSeen(newest);
      if (fresh.length > 0) this.d.onNew(fresh);
      return fresh;
    } catch (e) {
      this.d.onError?.(e);
      return [];
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    const schedule = this.d.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    const tick = async () => {
      if (!this.running) return;
      await this.pollOnce();
      if (this.running) this.handle = schedule(() => void tick(), this.d.intervalMs);
    };
    void tick();
  }

  stop() {
    this.running = false;
    (this.d.cancel ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)))(this.handle);
  }
}
