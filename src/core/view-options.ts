import { compareTasks, type Task } from "./format";

/** How the sidebar task lists are ordered and narrowed. VS Code-independent. */
export const SORTS = ["default", "priority", "due", "updated", "key"] as const;
export type Sort = (typeof SORTS)[number];

export interface ViewOptions { sort: Sort; filter: string }

export const DEFAULT_VIEW_OPTIONS: ViewOptions = { sort: "default", filter: "" };

export const SORT_LABELS: Record<Sort, string> = {
  default: "Priority, then due date",
  priority: "Priority only",
  due: "Due date",
  updated: "Recently updated",
  key: "Key",
};

export function parseViewOptions(raw: unknown): ViewOptions {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<ViewOptions>;
  return {
    sort: (SORTS as readonly string[]).includes(r.sort ?? "") ? (r.sort as Sort) : "default",
    filter: typeof r.filter === "string" ? r.filter.slice(0, 200) : "",
  };
}

const PRIORITY: Record<Task["priority"], number> = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3, NONE: 4 };
const byKey = (a: Task, b: Task) => (a.projectKey === b.projectKey ? a.number - b.number : a.projectKey.localeCompare(b.projectKey));

export function comparatorFor(sort: Sort): (a: Task, b: Task) => number {
  switch (sort) {
    case "priority": return (a, b) => PRIORITY[a.priority] - PRIORITY[b.priority] || byKey(a, b);
    case "due": return (a, b) => {
      const da = a.dueDate ? Date.parse(a.dueDate) : Infinity;
      const db = b.dueDate ? Date.parse(b.dueDate) : Infinity;
      return da === db ? byKey(a, b) : da < db ? -1 : 1;
    };
    case "updated": return (a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : byKey(a, b));
    case "key": return byKey;
    default: return compareTasks;
  }
}

/** Keeps the tasks whose key, title, status or priority contain every word typed (any case). */
export function matchesFilter(t: Task, filter: string): boolean {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = `${t.key} ${t.title} ${t.status.name} ${t.priority} ${t.type}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

export const applyView = (tasks: Task[], o: ViewOptions): Task[] => tasks.filter((t) => matchesFilter(t, o.filter)).sort(comparatorFor(o.sort));
