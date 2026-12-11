/**
 * Which projects the sidebars, search and notifications follow. Saved per VS Code workspace, so each
 * codebase shows its own projects. No choice yet is `undefined`, and the views then ask for one.
 * VS Code-independent.
 */

export interface ProjectRef { id: string; key: string; name: string }

export type Selection = { mode: "all" } | { mode: "some"; projects: ProjectRef[] };

/** The API accepts at most this many projects in one filter. */
export const MAX_SELECTED_PROJECTS = 20;

/** Reads what was saved, ignoring anything that does not look like a selection. */
export function parseSelection(raw: unknown): Selection | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as { mode?: unknown; projects?: unknown };
  if (r.mode === "all") return { mode: "all" };
  if (r.mode !== "some" || !Array.isArray(r.projects)) return undefined;
  const projects = r.projects.filter(
    (p): p is ProjectRef => !!p && typeof p === "object" && typeof (p as ProjectRef).id === "string" && typeof (p as ProjectRef).key === "string" && typeof (p as ProjectRef).name === "string",
  ).map((p) => ({ id: p.id, key: p.key, name: p.name }));
  return projects.length > 0 ? { mode: "some", projects: projects.slice(0, MAX_SELECTED_PROJECTS) } : undefined;
}

/** Builds a selection from the projects ticked in the picker; ticking none means no selection. */
export function selectionFrom(all: boolean, projects: ProjectRef[]): Selection | undefined {
  if (all) return { mode: "all" };
  return projects.length > 0 ? { mode: "some", projects: projects.slice(0, MAX_SELECTED_PROJECTS) } : undefined;
}

/** The `projectIds` filter for the API; undefined means "every project", so no filter at all. */
export function projectIdsOf(sel: Selection): string[] | undefined {
  return sel.mode === "all" ? undefined : sel.projects.map((p) => p.id);
}

/** Short text for headers and the status of the picker: "All projects", "SYN", "SYN, WEB", "4 projects". */
export function describeSelection(sel: Selection | undefined): string {
  if (!sel) return "No project selected";
  if (sel.mode === "all") return "All projects";
  const keys = sel.projects.map((p) => p.key);
  return keys.length <= 3 ? keys.join(", ") : `${keys.length} projects`;
}

/** Part of a cache key, so a different choice never shows another choice's saved list. */
export function selectionCacheKey(sel: Selection | undefined): string {
  if (!sel) return "none";
  return sel.mode === "all" ? "all" : [...sel.projects.map((p) => p.id)].sort().join(",");
}

/** Whether something in `projectId` belongs to the selection (a missing id, such as a direct message, always does). */
export function covers(sel: Selection | undefined, projectId: string | null | undefined): boolean {
  if (!projectId) return true;
  if (!sel) return false;
  return sel.mode === "all" || sel.projects.some((p) => p.id === projectId);
}

/** Drops chosen projects that no longer exist or are archived. A selection left with none becomes undefined. */
export function pruneSelection(sel: Selection | undefined, existing: ProjectRef[]): Selection | undefined {
  if (!sel || sel.mode === "all") return sel;
  const live = new Map(existing.map((p) => [p.id, p]));
  return selectionFrom(false, sel.projects.filter((p) => live.has(p.id)).map((p) => live.get(p.id)!));
}

/**
 * Narrows a search the user typed to the selection by adding `project:KEY` filters. A query that
 * already names projects is left alone (the user asked for those), and "all projects" adds nothing.
 */
export function scopeSearch(q: string, sel: Selection | undefined): string {
  if (!sel || sel.mode === "all" || /(^|\s)project:/i.test(q)) return q;
  return `${sel.projects.map((p) => `project:${p.key}`).join(" ")} ${q}`.trim();
}
