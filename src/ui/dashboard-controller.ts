import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import type { BoardData, Task } from "../api/types";
import { monthGrid, monthOf, gridRange, placeTasks, MONTH_NAMES } from "../core/calendar";
import { barFor, monthMarks, todayAt, windowFor, type Zoom } from "../core/timeline";
import { DATE_HELP, dateValue, parseDateInput } from "../core/task-edit";
import { ago, applyMove, burndownSeries, thin, dropTarget, groupByDue, isNoop, listQuery, type ListFilters } from "../core/dashboard-model";
import { renderDashboardShell, SCREENS, toRow, type Screen } from "../core/dashboard-view";
import type { ProjectRef, Selection } from "../core/selection";
import type { Sink } from "../core/sink";
import { cachedLoad } from "../core/cache";
import { sections } from "../core/chat";
import type { ChatStore } from "./chat-store";
import type { State } from "./state";

type FromPage = { type: string } & Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const msg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");
const LIST_PAGE = 50;
const MINE_CAP = 200;
/** The dashboard always covers every project of the workspace, whatever the sidebar's project choice is (DB-5). */
const ALL: Selection = { mode: "all" };

/**
 * Loads what each dashboard screen shows and carries out what the page asks (open, timer, move a card).
 * Works against any Sink, so the dashboard can be an editor tab or part of another page.
 */
export class DashboardController {
  private screen: Screen = "home";
  private projectId = "";
  private filters: ListFilters = {};
  private board: BoardData | undefined;
  private started = false;
  private query = "";
  private monthOffset = 0;
  private zoom: Zoom = "week";
  /** Cards loaded per board column, and tasks loaded on the timeline; "Show more" raises them. */
  private boardLimit = 50;
  /** Days the reports look back. */
  private rangeDays = 30;
  private timelineMax = 300;
  private tlOffset = 0;
  /** Release notes being shown on the releases screen. */
  private notesFor: string | undefined;
  /** The backlog's lists as last shown (a sprint id, or "backlog"), for working out where a drop goes. */
  private lists: { id: string; tasks: Task[] }[] = [];
  /** The person's role in the workspace (viewers cannot move cards). */
  private role: string | undefined;
  /** Bumped by every load, so a slow answer for a screen the person has left is dropped. */
  private ticket = 0;

  constructor(private readonly state: State, private readonly sink: Sink, private readonly openTask: (key: string) => Promise<void>, private readonly chats: ChatStore, initial: Screen = "home", private readonly remember: (s: Screen) => void = () => undefined) {
    this.screen = initial;
  }

  /** The page's HTML (once); everything after is messages. */
  html() { return renderDashboardShell(randomBytes(16).toString("hex"), this.sink.cspSource); }

  /** Projects the board can show: the chosen ones, or every project of the workspace for "all". */
  private async boardProjects(): Promise<ProjectRef[]> {
    const ws = this.state.workspace;
    if (!ws) return [];
    return (await this.state.service.projects(ws.id)).filter((p) => !p.archived).map((p) => ({ id: p.id, key: p.key, name: p.name }));
  }

  async show(screen: Screen) {
    this.screen = screen;
    this.remember(screen);
    if (!this.started) return;
    await this.sink.post({ type: "screen", screen });
    await this.refresh();
  }

  private running: Promise<void> | undefined;
  private again = false;

  /**
   * Reloads what is showing. A request that arrives while a load is running does not start a second one beside it
   * (the older one could finish last and show data from before a change): it makes the running one go round again.
   */
  async refresh() {
    if (!this.started) return;
    if (this.running) { this.again = true; return this.running; }
    this.running = (async () => {
      try { do { this.again = false; await this.loadAndPost(); } while (this.again); } finally { this.running = undefined; }
    })();
    return this.running;
  }

  private async loadAndPost() {
    const ticket = ++this.ticket;
    const ws = this.state.workspace;
    if (!ws) return void (await this.sink.post({ type: "error", message: "Choose a workspace first." }));
    try {
      // Without a connection the last data this screen showed is used, and the page says how old it is.
      const { data, staleSince } = await cachedLoad(this.state.cache, `dash:${ws.id}:${this.screen}:${this.variant()}`, () => this.load(this.screen, ws.id));
      if (ticket === this.ticket && data) await this.sink.post(staleSince === undefined ? data : { ...data, staleSince });
    } catch (e) {
      if (ticket === this.ticket) await this.sink.post({ type: "error", message: `Could not load: ${msg(e)}` });
    }
  }

  private async load(screen: Screen, wsId: string) {
    const sel = ALL;
    const s = this.state.service;
    const now = Date.now();
    switch (screen) {
      case "home": {
        const [overview, mine, recent, timer, unread] = await Promise.all([
          s.overview(wsId).catch(() => ({ projects: [], totalOpen: 0, totalOverdue: 0 })), s.myTasks(wsId, sel, 15), s.recent(wsId, sel).catch(() => []),
          s.timer(wsId).catch(() => null), s.unreadCount(wsId).catch(() => 0),
        ]);
        return {
          type: "home", timer: timer?.taskKey ?? "", counts: unread ? `${unread} unread notification${unread === 1 ? "" : "s"}` : "No unread notifications",
          projects: overview.projects,
          mine: mine.items.slice(0, 10).map((t) => toRow(t, now)), recent: recent.slice(0, 10).map((t) => toRow(t, now)),
        };
      }
      case "mine": {
        const mine = await s.myTasks(wsId, sel, MINE_CAP);
        return { type: "mine", total: mine.total, shown: mine.items.length, groups: groupByDue(mine.items, now).map((g) => ({ ...g, tasks: g.tasks.map((t) => toRow(t, now)) })) };
      }
      case "list": {
        const page = await s.listPage(wsId, sel, listQuery(this.filters), undefined, LIST_PAGE);
        return { type: "list", filters: this.filters, items: page.items.map((t) => toRow(t, now)), total: page.total, nextCursor: page.nextCursor };
      }
      case "backlog": {
        const pid = await this.currentProject();
        if (!pid) return { type: "error", message: "There are no projects to show." };
        const b = await s.backlog(wsId, pid);
        this.lists = [...b.sprints.filter((x) => x.sprint.state !== "COMPLETED").map((x) => ({ id: x.sprint.id, tasks: x.tasks })), { id: "backlog", tasks: b.backlog.tasks }];
        return this.backlogMessage(b.backlog.total, b.sprints.filter((x) => x.sprint.state !== "COMPLETED").map((x) => x.sprint));
      }
      case "sprints": {
        const pid = await this.currentProject();
        if (!pid) return { type: "error", message: "There are no projects to show." };
        const [all, b] = await Promise.all([s.sprints(wsId, pid), s.backlog(wsId, pid)]);
        const counts = new Map(b.sprints.map((x) => [x.sprint.id, x.tasks]));
        const day = (v: string | null) => (v ? v.slice(0, 10) : "");
        const active = all.find((x) => x.state === "ACTIVE");
        const bd = active ? await s.burndown(wsId, pid, active.id).catch(() => null) : null;
        const burn = bd ? burndownSeries(bd.ideal, bd.points.map((p) => ({ at: p.at, remaining: p.remainingPoints }))) : null;
        return {
          type: "sprints", canEdit: this.role !== "VIEWER", burndownFor: active?.id ?? "", burndown: burn && burn.ideal.length ? burn : null,
          sprints: [...all].sort((a, c) => (c.startDate ?? "").localeCompare(a.startDate ?? "")).map((x) => {
            const tasks = counts.get(x.id);
            return { id: x.id, name: x.name, state: x.state, goal: x.goal ?? "", dates: [day(x.startDate), day(x.endDate)].filter(Boolean).join(" – "), summary: tasks ? `${tasks.filter((t) => t.status.category === "DONE").length} of ${tasks.length} tasks done` : "" };
          }),
        };
      }
      case "epics": {
        const pid = await this.currentProject();
        if (!pid) return { type: "error", message: "There are no projects to show." };
        return { type: "epics", epics: (await s.epics(wsId, pid)).map((e) => ({ key: e.key, title: e.title, count: e.childCount, done: e.doneCount, progress: Math.max(0, Math.min(100, Math.round(e.progress))), due: e.dueDate ? e.dueDate.slice(0, 10) : "" })) };
      }
      case "calendar": {
        const { year, month } = monthOf(now, this.monthOffset);
        const grid = monthGrid(year, month, now);
        const { from, to } = gridRange(grid);
        const tasks = await s.dueBetween(wsId, sel, from, to);
        return { type: "calendar", title: `${MONTH_NAMES[month]} ${year}`, more: tasks.length >= 500 ? "Showing the first 500 tasks of the month." : "", weeks: placeTasks(grid, tasks).map((w) => w.map((d) => ({ day: d.day, inMonth: d.inMonth, today: d.today, tasks: d.tasks.map((t) => ({ key: t.key, title: t.title })) }))) };
      }
      case "chat": {
        await this.chats.load(); // a fresh list each time the screen is shown or refreshed
        const sec = sections(this.chats.channels, this.state.hidden.ids());
        const row = (c: (typeof sec.project)[number]) => ({ id: c.id, title: this.chats.title(c), unread: c.unreadCount, mentions: c.mentionCount });
        return { type: "chat", groups: [{ title: "Project channels", chats: sec.project.map(row) }, { title: "Channels", chats: sec.channels.map(row) }, { title: "Direct messages", chats: sec.direct.map(row) }].filter((g) => g.chats.length) };
      }
      case "timeline": {
        const pid = await this.currentProject();
        if (!pid) return { type: "error", message: "There are no projects to show." };
        const w = windowFor(now, this.zoom, this.tlOffset);
        const tasks = await s.timelineTasks(wsId, pid, this.timelineMax);
        const rows = tasks.flatMap((t) => { const b = barFor(t.key, t.startDate, t.dueDate, w); return b ? [{ ...b, title: t.title }] : []; });
        const title = `${new Date(w.from).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} – ${new Date(w.to - 1).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;
        return { type: "timeline", zoom: this.zoom, title, marks: monthMarks(w), today: todayAt(now, w) ?? null, rows, hidden: tasks.length - rows.length, more: tasks.length >= this.timelineMax && this.timelineMax < 1000 };
      }
      case "roadmap": {
        const pid = await this.currentProject();
        if (!pid) return { type: "error", message: "There are no projects to show." };
        const [rel, mil] = await Promise.all([s.releases(wsId, pid), s.milestones(wsId, pid)]);
        const day = (v: string | null) => (v ? v.slice(0, 10) : "");
        const items = [
          ...rel.map((r) => ({ kind: "release", id: r.id, name: r.name, status: r.status.toLowerCase(), date: day(r.releasedAt ?? r.releaseDate), total: r.counts.total, done: r.counts.done })),
          ...mil.map((m) => ({ kind: "milestone", id: m.id, name: m.name, status: m.closedAt ? "closed" : "open", date: day(m.dueDate), total: m.counts.total, done: m.counts.done })),
        ].sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999"));
        return { type: "roadmap", canEdit: this.role !== "VIEWER", items };
      }
      case "releases": {
        const pid = await this.currentProject();
        if (!pid) return { type: "error", message: "There are no projects to show." };
        const rel = await s.releases(wsId, pid);
        const shown = rel.find((r) => r.id === this.notesFor);
        const notes = shown ? await s.releaseNotes(wsId, pid, shown.id).catch(() => undefined) : undefined;
        return {
          type: "releases", canEdit: this.role !== "VIEWER",
          releases: rel.map((r) => ({ id: r.id, name: r.name, status: r.status.toLowerCase(), date: (r.releasedAt ?? r.releaseDate ?? "").slice(0, 10), total: r.counts.total, done: r.counts.done })),
          notes: shown && notes ? { name: shown.name, sections: notes.sections, unfinished: notes.unfinished } : null,
        };
      }
      case "reports": {
        const pid = await this.currentProject();
        if (!pid) return { type: "error", message: "There are no projects to show." };
        const [v, f, w, o, cf] = await Promise.all([s.velocity(wsId, pid), s.createdResolved(wsId, pid, this.rangeDays), s.workload(wsId, pid), s.overdue(wsId, pid), s.cumulativeFlow(wsId, pid, this.rangeDays).catch(() => null)]);
        return {
          type: "reports",
          velocity: { unit: v.unit, average: v.average, recent: v.recentAverage, sprints: v.sprints.map((x) => ({ name: x.name, committed: x.committedPoints, completed: x.completedPoints })) },
          range: this.rangeDays, cumulative: thin(cf?.points ?? [], 40).map((p) => ({ date: p.date, todo: p.todo, inProgress: p.inProgress, done: p.done })),
          flow: { days: this.rangeDays, created: f.totalCreated, resolved: f.totalResolved, openNow: f.openNow, points: f.points },
          workload: w.map((x) => ({ name: x.name, open: x.openTasks, overdue: x.overdueTasks, done: x.doneLast30Days })),
          overdue: o.slice(0, 30).map((t) => ({ key: t.key, title: t.title, days: t.daysOverdue, assignees: t.assignees })),
        };
      }
      case "search": {
        const q = this.query.trim();
        const r = await s.searchAll(wsId, q);
        return {
          type: "search", q,
          tasks: r.tasks.map((t) => ({ key: t.key, title: t.title, status: { name: t.status.name, color: t.status.color }, snippet: t.snippet ?? "" })),
          comments: r.comments.map((c) => ({ taskKey: c.taskKey, snippet: c.snippet, authorName: c.authorName ?? "" })),
          projects: r.projects, channels: r.channels.map((c) => ({ id: c.id, name: c.name ?? "" })),
          messages: r.messages.map((m) => ({ channelId: m.channelId, channelName: m.channelName, snippet: m.snippet, authorName: m.authorName ?? "" })),
          people: r.people,
        };
      }
      case "notifications": {
        const [items, unread] = await Promise.all([s.inbox(wsId, 50), s.unreadCount(wsId).catch(() => 0)]);
        return { type: "notifications", unread, items: items.map((n) => ({ id: n.id, title: n.title, body: n.body ?? "", read: n.read, taskKey: n.taskKey ?? "", age: ago(n.surfacedAt, now) })) };
      }
      case "board": {
        const projects = await this.boardProjects();
        if (projects.length === 0) return { type: "error", message: "There are no projects to show." };
        if (!projects.some((p) => p.id === this.projectId)) this.projectId = projects[0].id;
        this.board = await s.board(wsId, this.projectId, this.boardLimit);
        return this.boardMessage(now);
      }
    }
  }

  /** What distinguishes two views of the same screen (its saved copy is kept per view). */
  private variant(): string {
    switch (this.screen) {
      case "list": return JSON.stringify(listQuery(this.filters));
      case "calendar": return String(this.monthOffset);
      case "timeline": return `${this.projectId}:${this.zoom}:${this.tlOffset}`;
      case "search": return this.query.trim();
      case "releases": return `${this.projectId}:${this.notesFor ?? ""}`;
      case "board": case "backlog": case "sprints": case "epics": case "roadmap": case "reports": return this.projectId;
      default: return "";
    }
  }

  /** The project the board, backlog, sprints and epics are about: the switcher's, else the first. */
  private async currentProject(): Promise<string> {
    const projects = await this.boardProjects();
    if (!projects.some((p) => p.id === this.projectId)) this.projectId = projects[0]?.id ?? "";
    return this.projectId;
  }

  private backlogMessage(backlogTotal: number, sprints: { id: string; name: string; state: string }[], now = Date.now()) {
    const info = new Map(sprints.map((x) => [x.id, x]));
    return {
      type: "backlog", canMove: this.role !== "VIEWER", canEdit: this.role !== "VIEWER",
      lists: this.lists.map((l) => {
        const sp = info.get(l.id);
        const total = l.id === "backlog" ? backlogTotal : l.tasks.length;
        return { id: l.id, name: sp?.name ?? "Backlog", state: sp?.state ?? "", total, hasMore: total > l.tasks.length, tasks: l.tasks.map((t) => toRow(t, now)) };
      }),
    };
  }

  private boardMessage(now = Date.now()) {
    const b = this.board;
    return {
      type: "board", canMove: this.role !== "VIEWER", canMore: this.boardLimit < 200,
      columns: (b?.columns ?? []).map((c) => ({ id: c.status.id, name: c.status.name, total: c.total, wipLimit: c.status.wipLimit ?? null, hasMore: c.hasMore, tasks: c.tasks.map((t) => toRow(t, now)) })),
    };
  }

  async handle(m: FromPage) {
    const ws = this.state.workspace;
    switch (m.type) {
      case "ready": {
        this.started = true;
        const projects = await this.boardProjects().catch(() => []);
        if (!projects.some((p) => p.id === this.projectId)) this.projectId = projects[0]?.id ?? "";
        this.role = ws ? (await this.state.service.workspaces().catch(() => []))?.find((w) => w.id === ws.id)?.role : undefined;
        const views = ws ? await this.state.service.views(ws.id).catch(() => []) : [];
        await this.sink.post({ type: "init", screen: this.screen, projects, projectId: this.projectId, views });
        return this.refresh();
      }
      case "screen": return SCREENS.includes(m.screen as Screen) ? this.show(m.screen as Screen) : undefined;
      case "refresh": return this.refresh();
      case "project": this.projectId = str(m.projectId); this.boardLimit = 50; this.timelineMax = 300; return this.refresh();
      case "open": return str(m.key) ? this.openTask(str(m.key)) : undefined;
      case "timer": await vscode.commands.executeCommand("synqonix.toggleTimer", str(m.key)); return this.refresh();
      case "list": {
        if (!ws) return;
        const ticket = ++this.ticket;
        const cursor = typeof m.cursor === "string" ? m.cursor : undefined;
        const f = (typeof m.filters === "object" && m.filters ? m.filters : {}) as ListFilters;
        if (!cursor) this.filters = f;
        try {
          const page = await this.state.service.listPage(ws.id, ALL, listQuery(f), cursor, LIST_PAGE);
          if (ticket === this.ticket) await this.sink.post({ type: "list", append: !!cursor, items: page.items.map((t) => toRow(t, Date.now())), total: page.total, nextCursor: page.nextCursor });
        } catch (e) { if (ticket === this.ticket) await this.sink.post({ type: "error", message: `Could not load: ${msg(e)}` }); }
        return;
      }
      case "move": return this.move(str(m.key), str(m.statusId), Number(m.index));
      case "backlogMove": return this.moveInBacklog(str(m.key), str(m.statusId), Number(m.index));
      case "search": this.query = str(m.q).slice(0, 200); return this.refresh();
      case "notification": {
        if (str(m.id)) await this.state.service.markRead(str(m.id)).catch(() => undefined);
        if (str(m.key)) await this.openTask(str(m.key));
        await vscode.commands.executeCommand("synqonix.refresh");
        return this.refresh();
      }
      case "act": return this.act(str(m.action), str(m.id));
      case "openChat": return str(m.id) ? void (await vscode.commands.executeCommand("synqonix.openChat", str(m.id))) : undefined;
      case "openProject": this.projectId = str(m.id); await this.sink.post({ type: "setProject", projectId: this.projectId }); return this.show("board");
      case "personTasks": this.filters = { assignee: str(m.id) }; return this.show("list");
    }
  }

  /** A card was dropped: show the result at once, tell the server, then reload so the board is the server's truth. */
  private async move(key: string, statusId: string, index: number) {
    const ws = this.state.workspace;
    const b = this.board;
    if (!ws || !b || !Number.isFinite(index) || this.role === "VIEWER") return;
    const card = b.columns.flatMap((c) => c.tasks).find((t) => t.key === key);
    if (!card) return;
    const cols = b.columns.map((c) => ({ statusId: c.status.id, tasks: c.tasks.map((t) => ({ id: t.id, key: t.key })) }));
    const drop = dropTarget(cols, card.id, statusId, Math.trunc(index));
    if (!drop || isNoop(cols, card.id, drop)) return;
    const before = this.board;
    this.board = { ...b, columns: applyMove(b.columns.map((c) => ({ statusId: c.status.id, tasks: c.tasks, col: c })), card.id, drop).map((c) => ({ ...(c as unknown as { col: BoardData["columns"][number] }).col, tasks: c.tasks })) };
    await this.sink.post(this.boardMessage());
    try {
      await this.state.service.rank(ws.id, key, drop);
      await vscode.commands.executeCommand("synqonix.refresh");
    } catch (e) {
      this.board = before;
      await this.sink.post({ type: "notice", message: `Could not move ${key}: ${msg(e)}` });
      void vscode.window.showWarningMessage(`Could not move ${key}: ${msg(e)}`);
    }
    await this.refresh();
  }

  /** Moving a task between the backlog and sprints, or within one: the same steps as a board move. */
  private async moveInBacklog(key: string, listId: string, index: number) {
    const ws = this.state.workspace;
    if (!ws || !Number.isFinite(index) || this.role === "VIEWER") return;
    const card = this.lists.flatMap((l) => l.tasks).find((t) => t.key === key);
    if (!card) return;
    const cols = this.lists.map((l) => ({ statusId: l.id, tasks: l.tasks.map((t) => ({ id: t.id, key: t.key })) }));
    const drop = dropTarget(cols, card.id, listId, Math.trunc(index));
    if (!drop || isNoop(cols, card.id, drop)) return;
    try {
      await this.state.service.backlogRank(ws.id, key, { sprintId: drop.statusId === "backlog" ? null : drop.statusId, beforeId: drop.beforeId, afterId: drop.afterId });
      await vscode.commands.executeCommand("synqonix.refresh");
    } catch (e) {
      await this.sink.post({ type: "notice", message: `Could not move ${key}: ${msg(e)}` });
      void vscode.window.showWarningMessage(`Could not move ${key}: ${msg(e)}`);
    }
    await this.refresh();
  }

  /** Buttons on the screens: sprint actions, calendar months, mark all read. */
  private async act(action: string, id: string) {
    const ws = this.state.workspace;
    if (!ws) return;
    const s = this.state.service;
    const pid = this.projectId;
    try {
      switch (action) {
        case "cal-prev": this.monthOffset--; break;
        case "cal-next": this.monthOffset++; break;
        case "cal-today": this.monthOffset = 0; break;
        case "tl-prev": this.tlOffset--; break;
        case "tl-next": this.tlOffset++; break;
        case "tl-today": this.tlOffset = 0; break;
        case "tl-week": this.zoom = "week"; this.tlOffset = 0; break;
        case "tl-month": this.zoom = "month"; this.tlOffset = 0; break;
        case "range-14": case "range-30": case "range-90": this.rangeDays = Number(action.slice(6)); break;
        case "tl-more": this.timelineMax = Math.min(1000, this.timelineMax + 350); break;
        case "board-more": this.boardLimit = Math.min(200, this.boardLimit + 50); break;
        case "release-notes": this.notesFor = id; break;
        case "release-new": {
          const name = await vscode.window.showInputBox({ prompt: "Release name (for example 1.4.0)", validateInput: (v) => (v.trim() && v.length <= 60 ? undefined : "1 to 60 characters") });
          if (!name?.trim()) return;
          await s.createRelease(ws.id, pid, { name: name.trim() });
          break;
        }
        case "release-edit": {
          const rel = (await s.releases(ws.id, pid)).find((r) => r.id === id);
          if (!rel) return;
          const name = await vscode.window.showInputBox({ prompt: "Release name", value: rel.name, validateInput: (v) => (v.trim() && v.length <= 60 ? undefined : "1 to 60 characters") });
          if (!name?.trim()) return;
          const dateRaw = await vscode.window.showInputBox({ prompt: `Planned release date: ${DATE_HELP}`, value: dateValue(rel.releaseDate), validateInput: (v) => { const r = parseDateInput(v, new Date()); return r.ok ? undefined : r.reason; } });
          if (dateRaw === undefined) return;
          const date = parseDateInput(dateRaw, new Date());
          if (!date.ok) return;
          const description = await vscode.window.showInputBox({ prompt: "Description (optional)", value: rel.description ?? "" });
          if (description === undefined) return;
          await s.updateRelease(ws.id, pid, id, { name: name.trim(), releaseDate: date.value, description: description.trim() || null });
          break;
        }
        case "release-archive": case "release-unarchive": {
          if (action === "release-archive" && (await vscode.window.showWarningMessage("Archive this release? It is hidden from the active list and keeps its history; you can bring it back.", { modal: true }, "Archive")) !== "Archive") return;
          await s.updateRelease(ws.id, pid, id, { status: action === "release-archive" ? "ARCHIVED" : "UNRELEASED" });
          break;
        }
        case "milestone-new": {
          const name = await vscode.window.showInputBox({ prompt: "Milestone name", validateInput: (v) => (v.trim() && v.length <= 60 ? undefined : "1 to 60 characters") });
          if (!name?.trim()) return;
          const dueRaw = await vscode.window.showInputBox({ prompt: `Due date (optional): ${DATE_HELP}`, validateInput: (v) => { const r = parseDateInput(v, new Date()); return r.ok ? undefined : r.reason; } });
          if (dueRaw === undefined) return;
          const due = parseDateInput(dueRaw, new Date());
          await s.createMilestone(ws.id, pid, { name: name.trim(), ...(due.ok && due.value ? { dueDate: due.value } : {}) });
          break;
        }
        case "milestone-edit": {
          const ms = (await s.milestones(ws.id, pid)).find((x) => x.id === id);
          if (!ms) return;
          const name = await vscode.window.showInputBox({ prompt: "Milestone name", value: ms.name, validateInput: (v) => (v.trim() && v.length <= 60 ? undefined : "1 to 60 characters") });
          if (!name?.trim()) return;
          const dueRaw = await vscode.window.showInputBox({ prompt: `Due date: ${DATE_HELP}`, value: dateValue(ms.dueDate), validateInput: (v) => { const r = parseDateInput(v, new Date()); return r.ok ? undefined : r.reason; } });
          if (dueRaw === undefined) return;
          const due = parseDateInput(dueRaw, new Date());
          if (!due.ok) return;
          await s.updateMilestone(ws.id, pid, id, { name: name.trim(), dueDate: due.value });
          break;
        }
        case "milestone-close": case "milestone-reopen": await s.updateMilestone(ws.id, pid, id, { closed: action === "milestone-close" }); break;
        case "release-ship": {
          const rel = (await s.releases(ws.id, pid)).find((r) => r.id === id);
          if (!rel) return;
          const open = rel.counts.total - rel.counts.done;
          let moveTo: string | undefined;
          if (open > 0) {
            const others = (await s.releases(ws.id, pid)).filter((r) => r.id !== id && r.status !== "RELEASED");
            const pick = await vscode.window.showQuickPick([{ label: `Leave ${open} unfinished task(s) on ${rel.name}`, id: undefined as string | undefined }, ...others.map((r) => ({ label: `Move ${open} unfinished task(s) to ${r.name}`, id: r.id as string | undefined }))], { placeHolder: `${rel.name} has ${open} unfinished task(s)` });
            if (!pick) return;
            moveTo = pick.id;
          }
          if ((await vscode.window.showWarningMessage(`Ship ${rel.name}? This marks it as released.`, { modal: true }, "Ship")) !== "Ship") return;
          await s.shipRelease(ws.id, pid, id, moveTo);
          this.notesFor = id;
          break;
        }
        case "read-all": await s.markAllRead(ws.id); await vscode.commands.executeCommand("synqonix.refresh"); break;
        case "sprint-new": {
          const name = await vscode.window.showInputBox({ prompt: "Sprint name (empty for the next number)", validateInput: (v) => (v.length <= 80 ? undefined : "At most 80 characters") });
          if (name === undefined) return;
          await s.createSprint(ws.id, pid, name.trim() ? { name: name.trim() } : {});
          break;
        }
        case "sprint-start": await s.startSprint(ws.id, pid, id); break;
        case "sprint-complete": {
          const pick = await vscode.window.showQuickPick([{ label: "Move unfinished tasks to the backlog", value: "BACKLOG" as const }, { label: "Move unfinished tasks to the next sprint", value: "NEXT_SPRINT" as const }], { placeHolder: "Complete this sprint: what happens to unfinished tasks?" });
          if (!pick) return;
          await s.completeSprint(ws.id, pid, id, pick.value);
          break;
        }
        case "sprint-delete":
          if ((await vscode.window.showWarningMessage("Delete this sprint? Its tasks go back to the backlog.", { modal: true }, "Delete")) !== "Delete") return;
          await s.deleteSprint(ws.id, pid, id);
          break;
        default: return;
      }
    } catch (e) {
      await this.sink.post({ type: "notice", message: msg(e) });
      void vscode.window.showWarningMessage(msg(e));
    }
    await this.refresh();
  }
}
