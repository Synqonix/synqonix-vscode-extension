import * as vscode from "vscode";
import { cachedLoad } from "../core/cache";
import { SynqonixError } from "../core/api";
import { describeTask, typeIcon, type Task } from "../core/format";
import { describeSelection, type Selection } from "../core/selection";
import { LIST_CAP, PAGE_SIZE } from "../core/service";
import { applyView, type ViewOptions } from "../core/view-options";
import type { State } from "./state";

export class TaskItem extends vscode.TreeItem {
  constructor(readonly task: Task, now: number, current = false) {
    super(`${task.key}  ${task.title}`, vscode.TreeItemCollapsibleState.None);
    this.description = (current ? "current · " : "") + describeTask(task, now);
    this.iconPath = new vscode.ThemeIcon(current ? "play-circle" : typeIcon(task.type));
    this.contextValue = "task";
    this.tooltip = `${task.key} · ${task.status.name} · ${task.priority.toLowerCase()} priority${current ? " · current task" : ""}`;
    this.command = { command: "synqonix.openTask", title: "Open task", arguments: [task.key] };
  }
}

/** A heading with tasks, or with more headings (a project holding its statuses). */
interface Spec { label: string; tasks?: Task[]; children?: Spec[] }

class Group extends vscode.TreeItem {
  constructor(readonly spec: Spec, count: number) {
    super(spec.label, count ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
    this.description = String(count);
    this.contextValue = "group";
  }
}

type Node = TaskItem | Group | vscode.TreeItem;

const note = (label: string, icon: string, command?: vscode.Command) => {
  const i = new vscode.TreeItem(label);
  i.iconPath = new vscode.ThemeIcon(icon);
  if (command) i.command = command;
  return i;
};

/** What a view loaded: its headings, and how many tasks exist against how many arrived. */
export interface Content { groups: Spec[]; flat?: boolean; total?: number; shown?: number }
export type Source = (s: State, sel: Selection, max: number) => Promise<Content>;

const countOf = (spec: Spec, o: ViewOptions): number =>
  (spec.children ? spec.children.reduce((n, c) => n + countOf(c, o), 0) : applyView(spec.tasks ?? [], o).length);

/** When tasks come from more than one project, one heading per project (each holding what `build` makes of its tasks). */
export function byProject(tasks: Task[], build: (tasks: Task[]) => Spec[]): Spec[] {
  const keys = [...new Set(tasks.map((t) => t.projectKey))].sort();
  if (keys.length <= 1) return build(tasks);
  return keys.map((k) => ({ label: k, children: build(tasks.filter((t) => t.projectKey === k)) }));
}

export class TaskTree implements vscode.TreeDataProvider<Node> {
  private readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  /** How many tasks to read before offering "Load more". */
  private max = PAGE_SIZE;
  private scope = "";

  constructor(private readonly state: State, readonly name: string, private readonly source: Source) {
    state.changed.event(() => this.refresh());
  }

  refresh() { this.emitter.fire(undefined); }
  /** Reads the next 200 tasks (up to 1000), keeping what is already shown. */
  loadMore() { this.max = Math.min(LIST_CAP, this.max + PAGE_SIZE); this.refresh(); }
  getTreeItem(n: Node) { return n; }

  private children(spec: Spec, o: ViewOptions): Node[] {
    if (spec.children) return spec.children.map((c) => new Group(c, countOf(c, o)));
    const now = Date.now();
    const current = this.state.currentTask;
    return applyView(spec.tasks ?? [], o).map((t) => new TaskItem(t, now, t.key === current));
  }

  async getChildren(parent?: Node): Promise<Node[]> {
    const o = this.state.viewOptions;
    if (parent instanceof Group) return this.children(parent.spec, o);
    if (parent) return [];
    const s = this.state;
    if (!s.signedIn) return [];
    const ws = s.workspace;
    if (!ws) return [note("Choose a workspace", "organization", { command: "synqonix.selectWorkspace", title: "Choose" })];
    const sel = s.selection;
    if (!sel) return [note("No project selected", "project", { command: "synqonix.selectProjects", title: "Select" }), note("Select projects…", "arrow-right", { command: "synqonix.selectProjects", title: "Select" })];
    if (s.scopeKey !== this.scope) { this.scope = s.scopeKey; this.max = PAGE_SIZE; }
    try {
      const { data, staleSince } = await cachedLoad<Content>(s.cache, `${this.name}:${s.scopeKey}:${this.max}`, () => this.source(s, sel, this.max));
      s.offline = staleSince !== undefined;
      const out: Node[] = [];
      if (staleSince !== undefined) out.push(note(`Offline — showing data from ${new Date(staleSince).toLocaleTimeString()}`, "cloud-offline"));
      if (o.filter) out.push(note(`Filter: ${o.filter}`, "filter", { command: "synqonix.filterTasks", title: "Change filter" }));
      const now = Date.now();
      const current = s.currentTask;
      if (data.flat) out.push(...applyView(data.groups[0]?.tasks ?? [], o).map((t) => new TaskItem(t, now, t.key === current)));
      else out.push(...data.groups.map((g) => new Group(g, countOf(g, o))));
      if (out.every((n) => !(n instanceof TaskItem) && !(n instanceof Group && Number(n.description) > 0))) out.push(note(o.filter ? "No tasks match the filter" : "Nothing here", "check"));
      const { total, shown } = data;
      if (total !== undefined && shown !== undefined && shown < total) {
        out.push(this.max < LIST_CAP
          ? note(`Load more… (${shown} of ${total})`, "chevron-down", { command: "synqonix.loadMore", title: "Load more", arguments: [this.name] })
          : note(`Showing the first ${shown} of ${total} — filter or choose fewer projects`, "info"));
      }
      return out;
    } catch (e) {
      if (e instanceof SynqonixError && e.kind === "unauthorized") {
        await vscode.commands.executeCommand("synqonix.handleUnauthorized");
        return [];
      }
      return [note(e instanceof Error ? e.message : "Could not load", "error", { command: "synqonix.refresh", title: "Retry" })];
    }
  }

  /** Text beside the view title: which projects it shows. */
  describe() { return this.state.signedIn && this.state.workspace ? describeSelection(this.state.selection) : undefined; }
}

const statusGroups = (tasks: Task[]): Spec[] =>
  ([["To do", "TODO"], ["In progress", "IN_PROGRESS"], ["Done", "DONE"]] as const).map(([label, c]) => ({ label, tasks: tasks.filter((t) => t.status.category === c) }));

export function createTrees(state: State): Record<string, TaskTree> {
  return {
    "synqonix.myTasks": new TaskTree(state, "my", async (s, sel, max) => {
      const r = await s.service.myTasks(s.workspace!.id, sel, max);
      return {
        groups: [
          { label: "In progress", tasks: r.items.filter((t) => t.status.category === "IN_PROGRESS") },
          { label: "To do", tasks: r.items.filter((t) => t.status.category !== "IN_PROGRESS") },
        ],
        total: r.total, shown: r.items.length,
      };
    }),
    "synqonix.sprint": new TaskTree(state, "sprint", async (s, sel, max) => {
      const r = await s.service.sprintTasks(s.workspace!.id, sel, max);
      return { groups: byProject(r.items, (ts) => statusGroups(ts)), total: r.total, shown: r.items.length };
    }),
    "synqonix.backlog": new TaskTree(state, "backlog", async (s, sel, max) => {
      const ws = s.workspace!.id;
      if (sel.mode === "some" && sel.projects.length === 1) {
        // One project: its sprints and backlog, as planned in the web app.
        const b = await s.service.backlog(ws, sel.projects[0].id);
        return { groups: [...b.sprints.map((x) => ({ label: `${x.sprint.name}${x.sprint.state === "ACTIVE" ? " (active)" : ""}`, tasks: x.tasks })), { label: "Backlog", tasks: b.backlog.tasks }], total: b.backlog.total, shown: b.backlog.tasks.length };
      }
      const r = await s.service.backlogTasks(ws, sel, max);
      return { groups: byProject(r.items, (ts) => [{ label: "Backlog", tasks: ts }]), total: r.total, shown: r.items.length };
    }),
    "synqonix.recent": new TaskTree(state, "recent", async (s, sel) => ({ groups: [{ label: "Recent", tasks: await s.service.recent(s.workspace!.id, sel) }], flat: true })),
  };
}
