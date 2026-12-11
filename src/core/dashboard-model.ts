/** Pure logic of the dashboard: grouping, list queries and board moves. No VS Code, no network. */
import type { Priority, Task } from "../api/types";

// ---------------------------------------------------------------- my tasks grouped by date

export type DueGroup = "overdue" | "today" | "week" | "later" | "none";
export const DUE_GROUPS: { id: DueGroup; label: string }[] = [
  { id: "overdue", label: "Overdue" }, { id: "today", label: "Today" }, { id: "week", label: "This week" },
  { id: "later", label: "Later" }, { id: "none", label: "No due date" },
];

const DAY = 86_400_000;
/** Start of the local day. */
const startOfDay = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

export function dueGroup(dueDate: string | null, now: number): DueGroup {
  if (!dueDate) return "none";
  const due = Date.parse(dueDate);
  if (Number.isNaN(due)) return "none";
  const today = startOfDay(now);
  const dueDay = startOfDay(due);
  if (dueDay < today) return "overdue";
  if (dueDay === today) return "today";
  return dueDay < today + 7 * DAY ? "week" : "later";
}

const PRIORITY_RANK: Record<Priority, number> = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3, NONE: 4 };

/** Open tasks grouped by due date; inside a group in progress first, then priority, then due date, then key. */
export function groupByDue(tasks: Task[], now: number): { id: DueGroup; label: string; tasks: Task[] }[] {
  const order = (t: Task) => [t.status.category === "IN_PROGRESS" ? 0 : 1, PRIORITY_RANK[t.priority] ?? 4];
  const sorted = [...tasks].sort((a, b) => {
    const [a0, a1] = order(a), [b0, b1] = order(b);
    return a0 - b0 || a1 - b1 || (Date.parse(a.dueDate ?? "") || Infinity) - (Date.parse(b.dueDate ?? "") || Infinity) || a.projectKey.localeCompare(b.projectKey) || a.number - b.number;
  });
  return DUE_GROUPS.map((g) => ({ ...g, tasks: sorted.filter((t) => dueGroup(t.dueDate, now) === g.id) })).filter((g) => g.tasks.length > 0);
}

/** "5m", "3h", "2d", "Nov 4": how long ago, for notification rows. */
export function ago(iso: string, now: number): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.floor((now - t) / 1000));
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86_400) return `${Math.floor(s / 86_400)}d`;
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

// ---------------------------------------------------------------- charts

export interface Pt { x: number; y: number }

/**
 * Burndown as two lines on a 0..1 horizontal scale (0 = sprint start, 1 = sprint end). `ideal` runs from the
 * committed scope to zero; `actual` is what the sprint's snapshots recorded, clamped into the sprint's time span.
 */
export function burndownSeries(ideal: { date: string; remaining: number }[], actual: { at: string; remaining: number }[]): { max: number; ideal: Pt[]; actual: Pt[] } {
  if (ideal.length === 0) return { max: 0, ideal: [], actual: [] };
  const start = Date.parse(`${ideal[0].date}T00:00:00Z`);
  const end = Date.parse(`${ideal[ideal.length - 1].date}T23:59:59Z`);
  const span = Math.max(end - start, 1);
  const frac = (t: number) => Math.min(1, Math.max(0, (t - start) / span));
  const idealPts = ideal.map((p) => ({ x: frac(Date.parse(`${p.date}T00:00:00Z`)), y: p.remaining }));
  const actualPts = actual.map((p) => ({ x: frac(Date.parse(p.at)), y: p.remaining })).filter((p) => !Number.isNaN(p.x)).sort((a, b) => a.x - b.x);
  return { max: Math.max(1, ...idealPts.map((p) => p.y), ...actualPts.map((p) => p.y)), ideal: idealPts, actual: actualPts };
}

/** At most `max` columns for a chart: neighbouring points are merged by keeping the last of each group. */
export function thin<T>(points: T[], max: number): T[] {
  if (points.length <= max) return points;
  const step = points.length / max;
  return Array.from({ length: max }, (_, i) => points[Math.min(points.length - 1, Math.floor((i + 1) * step) - 1)]);
}

// ---------------------------------------------------------------- the list

export const SORTS = ["updatedAt", "createdAt", "dueDate", "priority", "number", "title"] as const;
export type SortKey = (typeof SORTS)[number];

export interface ListFilters {
  q?: string;
  statusCategory?: "TODO" | "IN_PROGRESS" | "DONE" | "";
  assignee?: string; // "", "me", "none" or a user id
  type?: string;
  priority?: string;
  sprintId?: string;
  view?: string;
  sort?: SortKey;
  order?: "asc" | "desc";
}

const TYPES = ["TASK", "STORY", "BUG", "EPIC", "SUBTASK"];
const PRIORITIES = ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"];
const CATEGORIES = ["TODO", "IN_PROGRESS", "DONE"];

/** Cleans filters coming from the page (never trusted) into the API's query. Unknown values are dropped. */
export function listQuery(f: ListFilters): Record<string, string> {
  const out: Record<string, string> = {};
  const q = f.q?.trim();
  if (q) out.q = q.slice(0, 200);
  if (f.statusCategory && CATEGORIES.includes(f.statusCategory)) out.statusCategory = f.statusCategory;
  if (f.assignee && /^[\w-]{1,64}$/.test(f.assignee)) out.assignee = f.assignee;
  if (f.type && TYPES.includes(f.type)) out.type = f.type;
  if (f.priority && PRIORITIES.includes(f.priority)) out.priority = f.priority;
  if (f.sprintId && /^[\w-]{1,64}$/.test(f.sprintId)) out.sprintId = f.sprintId;
  if (f.view && /^[\w-]{1,64}$/.test(f.view)) out.view = f.view;
  const sort = f.sort && (SORTS as readonly string[]).includes(f.sort) ? f.sort : "updatedAt";
  out.sort = sort;
  out.order = f.order === "asc" ? "asc" : f.order === "desc" ? "desc" : sort === "updatedAt" || sort === "createdAt" ? "desc" : "asc";
  return out;
}

/** Clicking a column header: the same column flips the direction, another starts ascending (dates and activity descending). */
export function nextSort(current: { sort: SortKey; order: "asc" | "desc" }, clicked: SortKey): { sort: SortKey; order: "asc" | "desc" } {
  if (current.sort === clicked) return { sort: clicked, order: current.order === "asc" ? "desc" : "asc" };
  return { sort: clicked, order: clicked === "updatedAt" || clicked === "createdAt" ? "desc" : "asc" };
}

// ---------------------------------------------------------------- the board

export interface BoardColumn { statusId: string; tasks: { id: string; key: string }[] }

export interface Drop { statusId: string; beforeId?: string; afterId?: string }

/**
 * Where a card goes when dropped at `index` of a column (the index counts the cards already there, ignoring the
 * dragged card itself). Dropping into an empty column sends only the status; elsewhere the card is placed next to
 * a neighbour so the server keeps the order.
 */
export function dropTarget(columns: BoardColumn[], cardId: string, toStatusId: string, index: number): Drop | undefined {
  const col = columns.find((c) => c.statusId === toStatusId);
  if (!col) return undefined;
  const others = col.tasks.filter((t) => t.id !== cardId);
  const i = Math.max(0, Math.min(index, others.length));
  if (others.length === 0) return { statusId: toStatusId };
  if (i < others.length) return { statusId: toStatusId, beforeId: others[i].id };
  return { statusId: toStatusId, afterId: others[others.length - 1].id };
}

/** The board after a move, for showing it at once. Returns the same columns when the card is unknown. */
export function applyMove<T extends { id: string }>(columns: { statusId: string; tasks: T[] }[], cardId: string, drop: Drop): { statusId: string; tasks: T[] }[] {
  let card: T | undefined;
  for (const c of columns) card = card ?? c.tasks.find((t) => t.id === cardId);
  if (!card) return columns;
  const moved = card;
  return columns.map((c) => {
    const rest = c.tasks.filter((t) => t.id !== cardId);
    if (c.statusId !== drop.statusId) return { ...c, tasks: rest };
    const at = drop.beforeId ? rest.findIndex((t) => t.id === drop.beforeId) : drop.afterId ? rest.findIndex((t) => t.id === drop.afterId) + 1 : rest.length;
    const i = at < 0 ? rest.length : at;
    return { ...c, tasks: [...rest.slice(0, i), moved, ...rest.slice(i)] };
  });
}

/** Whether a move changes anything (dropping a card where it already is does nothing). */
export function isNoop(columns: BoardColumn[], cardId: string, drop: Drop): boolean {
  const next = applyMove(columns.map((c) => ({ statusId: c.statusId, tasks: c.tasks })), cardId, drop);
  return JSON.stringify(next.map((c) => c.tasks.map((t) => t.id))) === JSON.stringify(columns.map((c) => c.tasks.map((t) => t.id)));
}

/** Number of cards over a column's work-in-progress limit (0 when there is no limit or it is not reached). */
export const overLimit = (count: number, wipLimit: number | null | undefined) => (wipLimit && count > wipLimit ? count - wipLimit : 0);
