import { any, array, object, withArray } from "../api/guards";
import type {
  Activity, Backlog, BoardData, Burndown, CumulativeFlow, UploadTarget, SearchResults, CreatedResolved, EpicProgress, Milestone, OverdueTask, Release, ReleaseNotes, Sprint, Velocity, WorkloadRow, Checklist, Comment, TaskLabel, CreatedToken, CreateTask, LogTime, Member, Notification, NotificationList, Priority, Project, ProjectDetail, Status, Task,
  Overview, SavedView, TaskDetail, TaskGithub, TaskHit, TaskList, TimeEntry, Timer, UpdateTask, User, Workspace,
  Team,
} from "../api/types";
import type { Api } from "./api";
import { startStatus } from "./format";
import { projectIdsOf, scopeSearch, type Selection } from "./selection";

export type { Backlog, Priority, Project, Status, Task, TaskDetail, TimeEntry, Workspace };

/** One page-by-page read of a list: what arrived, and how many there are in all. */
export interface Listed { items: Task[]; total: number }

/** Tasks per request (the API maximum), and the most a sidebar list loads. */
export const PAGE_SIZE = 200;
export const LIST_CAP = 1000;

/** A task key or id as it appears in a URL. */
const seg = encodeURIComponent;
const ws = (workspaceId: string) => `/api/v1/workspaces/${seg(workspaceId)}`;

const TASK = object("id", "key", "title", "status");
const TASKS = withArray("items", TASK);

export interface StartWorkOptions {
  moveToInProgress: boolean;
  assignToMe: boolean;
  startTimer?: boolean;
}

export interface StartWorkResult {
  movedTo: string | null;
  assigned: boolean;
  timerStarted: boolean;
  task: TaskDetail;
}

/** Everything the extension asks of Synqonix, in terms of tasks rather than HTTP. */
export class TaskService {
  constructor(private readonly api: Api) {}

  // ---------------------------------------------------------------- who and where

  me() {
    return this.api.get<User>("/api/v1/users/me", object("id", "email"));
  }

  workspaces() {
    return this.api.get<Workspace[]>("/api/v1/workspaces", array(object("id", "name")));
  }

  members(workspaceId: string) {
    return this.api.get<Member[]>(`${ws(workspaceId)}/members`, array(object("userId", "name")));
  }

  /** Teams of the workspace; empty when the server predates teams. */
  async teams(workspaceId: string): Promise<Team[]> {
    return this.api.get<Team[]>(`${ws(workspaceId)}/teams`, array(object("id", "name"))).catch(() => []);
  }

  async projects(workspaceId: string): Promise<Project[]> {
    const all = await this.api.get<Project[]>(`${ws(workspaceId)}/projects`, array(object("id", "key", "name")));
    return all.filter((p) => !p.archived);
  }

  async statuses(workspaceId: string, projectId: string): Promise<Status[]> {
    const p = await this.api.get<ProjectDetail>(`${ws(workspaceId)}/projects/${seg(projectId)}`, withArray("statuses", object("id", "name", "position")));
    return [...p.statuses].sort((a, b) => a.position - b.position);
  }

  // ---------------------------------------------------------------- lists

  /**
   * Reads a task list page by page (200 at a time) until `max` tasks are in or the list ends.
   * `total` is how many match in all, so a view can offer "Load more".
   */
  private async listAll(workspaceId: string, query: Record<string, string | number | boolean | undefined>, max = PAGE_SIZE): Promise<Listed> {
    const items: Task[] = [];
    let total = 0;
    let cursor: string | undefined;
    do {
      const page = await this.api.get<TaskList>(`${ws(workspaceId)}/tasks`, TASKS, { query: { ...query, limit: Math.min(PAGE_SIZE, max - items.length), cursor } });
      items.push(...page.items);
      total = page.total ?? items.length;
      cursor = page.nextCursor ?? undefined;
    } while (cursor && items.length < max);
    return { items, total };
  }

  /** `projectIds` as the API wants it: omitted for "all projects". */
  private scope(sel: Selection): { projectIds?: string } {
    const ids = projectIdsOf(sel);
    return ids ? { projectIds: ids.join(",") } : {};
  }

  /** Open tasks assigned to the caller in the chosen projects (in progress first). */
  async myTasks(workspaceId: string, sel: Selection, max = PAGE_SIZE): Promise<Listed> {
    const [doing, todo] = await Promise.all(
      (["IN_PROGRESS", "TODO"] as const).map((statusCategory) =>
        this.listAll(workspaceId, { ...this.scope(sel), assignee: "me", statusCategory, excludeSubtasks: false }, max)),
    );
    return { items: [...doing.items, ...todo.items], total: doing.total + todo.total };
  }

  /** Tasks in an active sprint of the chosen projects. */
  sprintTasks(workspaceId: string, sel: Selection, max = PAGE_SIZE): Promise<Listed> {
    return this.listAll(workspaceId, { ...this.scope(sel), sprintId: "active" }, max);
  }

  /** Open tasks that are in no sprint in the chosen projects. */
  async backlogTasks(workspaceId: string, sel: Selection, max = PAGE_SIZE): Promise<Listed> {
    const [doing, todo] = await Promise.all(
      (["IN_PROGRESS", "TODO"] as const).map((statusCategory) => this.listAll(workspaceId, { ...this.scope(sel), sprintId: "none", statusCategory, sort: "position" }, max)),
    );
    return { items: [...doing.items, ...todo.items], total: doing.total + todo.total };
  }

  /** The planning view of one project: its sprints and its backlog. */
  backlog(workspaceId: string, projectId: string) {
    return this.api.get<Backlog>(`${ws(workspaceId)}/projects/${seg(projectId)}/backlog`, object("sprints", "backlog"));
  }

  /** Tasks due in a time range, in every chosen project (for the calendar). */
  async dueBetween(workspaceId: string, sel: Selection, from: string, to: string, max = 500): Promise<Task[]> {
    return (await this.listAll(workspaceId, { ...this.scope(sel), dueAfter: from, dueBefore: to, sort: "dueDate", order: "asc", includeArchived: false }, max)).items;
  }

  // ---------------------------------------------------------------- planning

  /** Moves a task into a sprint (`sprintId` null: the backlog), next to another task of that list. */
  backlogRank(workspaceId: string, key: string, body: { sprintId: string | null; beforeId?: string; afterId?: string }) {
    return this.api.post<unknown>(`${ws(workspaceId)}/tasks/${seg(key)}/backlog-rank`, any, { body });
  }

  sprints(workspaceId: string, projectId: string) {
    return this.api.get<Sprint[]>(`${ws(workspaceId)}/projects/${seg(projectId)}/sprints`, array());
  }
  createSprint(workspaceId: string, projectId: string, body: { name?: string; goal?: string }) {
    return this.api.post<Sprint>(`${ws(workspaceId)}/projects/${seg(projectId)}/sprints`, object("id"), { body });
  }
  startSprint(workspaceId: string, projectId: string, sprintId: string) {
    return this.api.post<Sprint>(`${ws(workspaceId)}/projects/${seg(projectId)}/sprints/${seg(sprintId)}/start`, object("id"));
  }
  completeSprint(workspaceId: string, projectId: string, sprintId: string, carryOver: "BACKLOG" | "NEXT_SPRINT") {
    return this.api.post<unknown>(`${ws(workspaceId)}/projects/${seg(projectId)}/sprints/${seg(sprintId)}/complete`, any, { body: { carryOver } });
  }
  async deleteSprint(workspaceId: string, projectId: string, sprintId: string) {
    await this.api.del(`${ws(workspaceId)}/projects/${seg(projectId)}/sprints/${seg(sprintId)}`);
  }

  // ---------------------------------------------------------------- releases and reports

  releases(workspaceId: string, projectId: string) {
    return this.api.get<Release[]>(`${ws(workspaceId)}/projects/${seg(projectId)}/releases`, array());
  }
  milestones(workspaceId: string, projectId: string) {
    return this.api.get<Milestone[]>(`${ws(workspaceId)}/projects/${seg(projectId)}/milestones`, array());
  }
  createRelease(workspaceId: string, projectId: string, body: { name: string; releaseDate?: string }) {
    return this.api.post<Release>(`${ws(workspaceId)}/projects/${seg(projectId)}/releases`, object("id"), { body });
  }
  shipRelease(workspaceId: string, projectId: string, releaseId: string, moveUnfinishedTo?: string) {
    return this.api.post<Release>(`${ws(workspaceId)}/projects/${seg(projectId)}/releases/${seg(releaseId)}/ship`, object("id"), { body: moveUnfinishedTo ? { moveUnfinishedTo } : {} });
  }
  releaseNotes(workspaceId: string, projectId: string, releaseId: string) {
    return this.api.get<ReleaseNotes>(`${ws(workspaceId)}/projects/${seg(projectId)}/releases/${seg(releaseId)}/notes`, withArray("sections"));
  }
  velocity(workspaceId: string, projectId: string) {
    return this.api.get<Velocity>(`${ws(workspaceId)}/projects/${seg(projectId)}/velocity`, withArray("sprints"), { query: { limit: 10 } });
  }
  createdResolved(workspaceId: string, projectId: string, days = 30) {
    return this.api.get<CreatedResolved>(`${ws(workspaceId)}/projects/${seg(projectId)}/insights/created-resolved`, withArray("points"), { query: { days, bucket: days > 45 ? "week" : "day" } });
  }
  async workload(workspaceId: string, projectId: string) {
    return (await this.api.get<{ rows: WorkloadRow[] }>(`${ws(workspaceId)}/projects/${seg(projectId)}/insights/workload`, withArray("rows"))).rows;
  }
  overdue(workspaceId: string, projectId: string) {
    return this.api.get<OverdueTask[]>(`${ws(workspaceId)}/projects/${seg(projectId)}/insights/overdue`, array());
  }
  /** Tasks of one project for the timeline (dated ones first; the screen counts the ones it cannot place). */
  async timelineTasks(workspaceId: string, projectId: string, max = 300): Promise<Task[]> {
    return (await this.listAll(workspaceId, { projectIds: projectId, sort: "dueDate", order: "asc" }, max)).items;
  }

  burndown(workspaceId: string, projectId: string, sprintId: string) {
    return this.api.get<Burndown>(`${ws(workspaceId)}/projects/${seg(projectId)}/sprints/${seg(sprintId)}/burndown`, object("points", "ideal"));
  }
  cumulativeFlow(workspaceId: string, projectId: string, days: number) {
    return this.api.get<CumulativeFlow>(`${ws(workspaceId)}/projects/${seg(projectId)}/insights/cumulative-flow`, withArray("points"), { query: { days, bucket: days > 45 ? "week" : "day" } });
  }
  updateRelease(workspaceId: string, projectId: string, releaseId: string, body: { name?: string; description?: string | null; releaseDate?: string | null; status?: "UNRELEASED" | "ARCHIVED" }) {
    return this.api.patch<Release>(`${ws(workspaceId)}/projects/${seg(projectId)}/releases/${seg(releaseId)}`, object("id"), { body });
  }
  createMilestone(workspaceId: string, projectId: string, body: { name: string; dueDate?: string }) {
    return this.api.post<Milestone>(`${ws(workspaceId)}/projects/${seg(projectId)}/milestones`, object("id"), { body });
  }
  updateMilestone(workspaceId: string, projectId: string, milestoneId: string, body: { name?: string; description?: string | null; dueDate?: string | null; closed?: boolean }) {
    return this.api.patch<Milestone>(`${ws(workspaceId)}/projects/${seg(projectId)}/milestones/${seg(milestoneId)}`, object("id"), { body });
  }

  epics(workspaceId: string, projectId: string) {
    return this.api.get<EpicProgress[]>(`${ws(workspaceId)}/projects/${seg(projectId)}/epics`, array());
  }

  /** One page of a filtered list for the list screen, with the cursor for the next page. */
  async listPage(workspaceId: string, sel: Selection, query: Record<string, string>, cursor?: string, limit = 50): Promise<{ items: Task[]; total: number; nextCursor: string | null }> {
    const page = await this.api.get<TaskList>(`${ws(workspaceId)}/tasks`, TASKS, { query: { ...this.scope(sel), excludeSubtasks: false, ...query, limit, cursor } });
    return { items: page.items, total: page.total ?? page.items.length, nextCursor: page.nextCursor ?? null };
  }

  /** The kanban board of one project (50 cards per column). */
  board(workspaceId: string, projectId: string, limit = 50) {
    return this.api.get<BoardData>(`${ws(workspaceId)}/projects/${seg(projectId)}/board`, withArray("columns"), { query: { limit: Math.min(200, limit) } });
  }

  /** Moves a card: into a column, and next to another card there. */
  rank(workspaceId: string, key: string, body: { statusId?: string; beforeId?: string; afterId?: string }) {
    return this.api.post<unknown>(`${ws(workspaceId)}/tasks/${seg(key)}/rank`, any, { body });
  }

  overview(workspaceId: string) {
    return this.api.get<Overview>(`${ws(workspaceId)}/insights/overview`, withArray("projects"));
  }

  async views(workspaceId: string): Promise<SavedView[]> {
    const r = await this.api.get<SavedView[] | { items: SavedView[] }>(`${ws(workspaceId)}/views`, any).catch(() => []);
    return (Array.isArray(r) ? r : r.items ?? []).map((v) => ({ id: v.id, name: v.name }));
  }

  async recent(workspaceId: string, sel: Selection): Promise<Task[]> {
    return (await this.api.get<TaskList>(`${ws(workspaceId)}/recent-tasks`, TASKS, { query: { ...this.scope(sel), limit: 50 } })).items;
  }

  /** Free-text search with the same filters as the web app (`assignee:me status:open`), limited to the chosen projects. */
  async search(workspaceId: string, q: string, sel?: Selection): Promise<TaskHit[]> {
    if (!q.trim()) return [];
    return (await this.api.get<{ tasks: TaskHit[] }>(`${ws(workspaceId)}/search`, withArray("tasks"), { query: { q: scopeSearch(q, sel), types: "tasks", limit: 20 } })).tasks;
  }

  /** Everything the search finds in the whole workspace (tasks, comments, projects, chats, messages, people). */
  async searchAll(workspaceId: string, q: string): Promise<SearchResults> {
    const empty: SearchResults = { tasks: [], comments: [], projects: [], channels: [], messages: [], people: [] };
    if (!q.trim()) return empty;
    const r = await this.api.get<Partial<SearchResults>>(`${ws(workspaceId)}/search`, withArray("tasks"), { query: { q, types: "tasks,comments,projects,channels,messages,people", limit: 10 } });
    return { ...empty, ...r };
  }

  // ---------------------------------------------------------------- one task

  task(workspaceId: string, key: string) {
    return this.api.get<TaskDetail>(`${ws(workspaceId)}/tasks/${seg(key)}`, object("id", "key", "title", "status"));
  }

  comments(workspaceId: string, key: string) {
    return this.api.get<Comment[]>(`${ws(workspaceId)}/tasks/${seg(key)}/comments`, array(object("id", "body")));
  }

  activity(workspaceId: string, key: string) {
    return this.api.get<Activity[]>(`${ws(workspaceId)}/tasks/${seg(key)}/activity`, array(object("id", "type")), { query: { limit: 30 } });
  }

  github(workspaceId: string, key: string) {
    return this.api.get<TaskGithub>(`${ws(workspaceId)}/tasks/${seg(key)}/github`, object("branches", "pullRequests", "suggestedBranch"));
  }

  // ---------------------------------------------------------------- changes

  async create(workspaceId: string, projectId: string, input: { title: string; type?: Task["type"]; description?: string; priority?: Priority; assignToMe?: boolean; assigneeIds?: string[]; parentId?: string }): Promise<TaskDetail> {
    const me = input.assignToMe ? (await this.me()).id : undefined;
    const assignees = input.assigneeIds ?? (me ? [me] : undefined);
    const body: CreateTask = {
      title: input.title, ...(input.type ? { type: input.type } : {}), ...(input.description ? { description: input.description } : {}),
      ...(input.priority ? { priority: input.priority } : {}), ...(assignees?.length ? { assigneeIds: assignees } : {}),
      ...(input.parentId ? { parentId: input.parentId } : {}),
    };
    return this.api.post<TaskDetail>(`${ws(workspaceId)}/projects/${seg(projectId)}/tasks`, TASK, { body });
  }

  /** Changes any editable field of a task. */
  update(workspaceId: string, key: string, body: UpdateTask) { return this.patch(workspaceId, key, body); }

  private patch(workspaceId: string, key: string, body: UpdateTask) {
    return this.api.patch<TaskDetail>(`${ws(workspaceId)}/tasks/${seg(key)}`, TASK, { body });
  }

  transition(workspaceId: string, key: string, statusId: string) { return this.patch(workspaceId, key, { statusId }); }
  setPriority(workspaceId: string, key: string, priority: Priority) { return this.patch(workspaceId, key, { priority }); }
  setAssignees(workspaceId: string, key: string, assigneeIds: string[]) { return this.patch(workspaceId, key, { assigneeIds }); }

  async assignToMe(workspaceId: string, key: string): Promise<TaskDetail> {
    const [me, task] = await Promise.all([this.me(), this.task(workspaceId, key)]);
    return task.assignees.some((a) => a.userId === me.id) ? task : this.setAssignees(workspaceId, key, [...task.assignees.map((a) => a.userId), me.id]);
  }

  labels(workspaceId: string, projectId: string) {
    return this.api.get<TaskLabel[]>(`${ws(workspaceId)}/projects/${seg(projectId)}/labels`, array(object("id", "name")));
  }

  editComment(workspaceId: string, key: string, commentId: string, body: string) {
    return this.api.patch<Comment>(`${ws(workspaceId)}/tasks/${seg(key)}/comments/${seg(commentId)}`, object("id", "body"), { body: { body } });
  }

  deleteComment(workspaceId: string, key: string, commentId: string) {
    return this.api.del(`${ws(workspaceId)}/tasks/${seg(key)}/comments/${seg(commentId)}`);
  }

  // ---------------------------------------------------------------- checklists

  addChecklist(workspaceId: string, key: string, title: string) {
    return this.api.post<Checklist>(`${ws(workspaceId)}/tasks/${seg(key)}/checklists`, object("id", "items"), { body: { title } });
  }

  renameChecklist(workspaceId: string, key: string, checklistId: string, title: string) {
    return this.api.patch<Checklist>(`${ws(workspaceId)}/tasks/${seg(key)}/checklists/${seg(checklistId)}`, object("id", "items"), { body: { title } });
  }

  deleteChecklist(workspaceId: string, key: string, checklistId: string) {
    return this.api.del(`${ws(workspaceId)}/tasks/${seg(key)}/checklists/${seg(checklistId)}`);
  }

  addChecklistItem(workspaceId: string, key: string, checklistId: string, text: string) {
    return this.api.post<Checklist>(`${ws(workspaceId)}/tasks/${seg(key)}/checklists/${seg(checklistId)}/items`, object("id", "items"), { body: { text } });
  }

  updateChecklistItem(workspaceId: string, key: string, checklistId: string, itemId: string, change: { done?: boolean; text?: string }) {
    return this.api.patch<Checklist>(`${ws(workspaceId)}/tasks/${seg(key)}/checklists/${seg(checklistId)}/items/${seg(itemId)}`, object("id", "items"), { body: change });
  }

  deleteChecklistItem(workspaceId: string, key: string, checklistId: string, itemId: string) {
    return this.api.del(`${ws(workspaceId)}/tasks/${seg(key)}/checklists/${seg(checklistId)}/items/${seg(itemId)}`);
  }

  addRelation(workspaceId: string, key: string, type: "BLOCKS" | "RELATES" | "DUPLICATES", targetTask: string) {
    return this.api.post<undefined>(`${ws(workspaceId)}/tasks/${seg(key)}/relations`, any, { body: { type, targetTask } });
  }
  removeRelation(workspaceId: string, key: string, relationId: string) {
    return this.api.del(`${ws(workspaceId)}/tasks/${seg(key)}/relations/${seg(relationId)}`);
  }

  taskUploadTarget(workspaceId: string, key: string, file: { filename: string; size: number; mimeType?: string }) {
    return this.api.post<UploadTarget>(`${ws(workspaceId)}/tasks/${seg(key)}/attachments/upload-url`, object("uploadUrl", "uploadToken"), { body: file });
  }
  confirmTaskUpload(workspaceId: string, key: string, uploadToken: string) {
    return this.api.post<{ id: string; filename: string }>(`${ws(workspaceId)}/tasks/${seg(key)}/attachments`, object("id"), { body: { uploadToken } });
  }
  deleteAttachment(workspaceId: string, key: string, attachmentId: string) {
    return this.api.del(`${ws(workspaceId)}/tasks/${seg(key)}/attachments/${seg(attachmentId)}`);
  }

  async attachmentUrl(workspaceId: string, key: string, attachmentId: string): Promise<string> {
    return (await this.api.get<{ url: string }>(`${ws(workspaceId)}/tasks/${seg(key)}/attachments/${seg(attachmentId)}/download-url`, object("url"))).url;
  }

  comment(workspaceId: string, key: string, body: string) {
    return this.api.post<Comment>(`${ws(workspaceId)}/tasks/${seg(key)}/comments`, object("id", "body"), { body: { body } });
  }

  // ---------------------------------------------------------------- time

  async timer(workspaceId: string): Promise<TimeEntry | null> {
    return (await this.api.get<Timer>(`${ws(workspaceId)}/time/timer`, object("entry"))).entry;
  }

  /** Starts the timer on a task; one already running (on any task) is stopped and saved first, in the same step. */
  async startTimer(workspaceId: string, key: string): Promise<TimeEntry | null> {
    return (await this.api.post<Timer>(`${ws(workspaceId)}/time/timer/start`, object("entry"), { body: { taskRef: key } })).entry;
  }

  /** Stops the running timer; the finished entry, or null if none was running (or it ran under a minute). */
  async stopTimer(workspaceId: string): Promise<TimeEntry | null> {
    return (await this.api.post<Timer>(`${ws(workspaceId)}/time/timer/stop`, object("entry"))).entry;
  }

  /** The caller's own entries in a period, newest first. */
  myTime(workspaceId: string, from: string, to: string): Promise<TimeEntry[]> {
    return this.api.get<TimeEntry[]>(`${ws(workspaceId)}/time/mine`, array(object("id", "taskKey", "minutes")), { query: { from, to } });
  }

  logTime(workspaceId: string, key: string, input: LogTime): Promise<TimeEntry> {
    return this.api.post<TimeEntry>(`${ws(workspaceId)}/tasks/${seg(key)}/time`, object("id", "minutes"), { body: input });
  }

  updateTime(workspaceId: string, key: string, entryId: string, input: Partial<Omit<LogTime, "note">> & { note?: string | null }): Promise<TimeEntry> {
    return this.api.patch<TimeEntry>(`${ws(workspaceId)}/tasks/${seg(key)}/time/${seg(entryId)}`, object("id", "minutes"), { body: input });
  }

  deleteTime(workspaceId: string, key: string, entryId: string) {
    return this.api.del(`${ws(workspaceId)}/tasks/${seg(key)}/time/${seg(entryId)}`);
  }

  // ---------------------------------------------------------------- inbox

  /**
   * Unread notifications of one workspace for pop-ups. With some projects chosen the server leaves out the
   * other projects, but keeps what belongs to no project and chat mentions.
   */
  async unreadNotifications(workspaceId: string, sel?: Selection): Promise<Notification[]> {
    return (await this.api.get<NotificationList>("/api/v1/notifications", withArray("items"), { query: { workspaceId, unread: true, limit: 30, ...(sel ? this.scope(sel) : {}) } })).items;
  }

  /** The inbox view: everything recent in the workspace, whichever projects are chosen. */
  async inbox(workspaceId: string, limit = 50): Promise<Notification[]> {
    return (await this.api.get<NotificationList>("/api/v1/notifications", withArray("items"), { query: { workspaceId, limit } })).items;
  }

  async unreadCount(workspaceId: string): Promise<number> {
    return (await this.api.get<{ count: number }>("/api/v1/notifications/unread-count", object("count"), { query: { workspaceId } })).count;
  }

  markRead(id: string) {
    return this.api.post<undefined>(`/api/v1/notifications/${seg(id)}/read`, any);
  }

  markAllRead(workspaceId: string) {
    return this.api.post<undefined>("/api/v1/notifications/read-all", any, { body: { workspaceId } });
  }

  // ---------------------------------------------------------------- start working

  /**
   * "Start task": assigns you, moves the task to the first in-progress status and starts the timer,
   * as asked. It never touches git: a branch is a separate step (see {@link linkBranch}).
   */
  async startWork(workspaceId: string, key: string, opts: StartWorkOptions): Promise<StartWorkResult> {
    let task = await this.task(workspaceId, key);
    let assigned = false;
    if (opts.assignToMe) {
      const me = await this.me();
      if (!task.assignees.some((a) => a.userId === me.id)) {
        task = await this.setAssignees(workspaceId, key, [...task.assignees.map((a) => a.userId), me.id]);
        assigned = true;
      }
    }
    let movedTo: string | null = null;
    if (opts.moveToInProgress) {
      const next = startStatus(await this.statuses(workspaceId, task.projectId), task.status);
      if (next) {
        task = await this.transition(workspaceId, key, next.id);
        movedTo = next.name;
      }
    }
    let timerStarted = false;
    if (opts.startTimer) timerStarted = (await this.startTimer(workspaceId, key)) !== null;
    return { movedTo, assigned, timerStarted, task };
  }

  /** Tells Synqonix that a branch (which may only exist on this machine so far) belongs to the task. GitHub is not contacted. */
  linkBranch(workspaceId: string, key: string, repoId: string, name: string): Promise<TaskGithub> {
    return this.api.post<TaskGithub>(`${ws(workspaceId)}/tasks/${seg(key)}/github/branches/link`, object("branches", "pullRequests", "suggestedBranch"), { body: { repoId, name } });
  }

  // ---------------------------------------------------------------- signing in

  /** Trades the one-time code from the browser (plus the secret only this editor knew) for a token that expires. */
  exchangeCode(code: string, verifier: string): Promise<CreatedToken> {
    return this.api.post<CreatedToken>("/api/v1/auth/extension/exchange", object("token"), { body: { code, verifier } });
  }

  /** Ends the token being used, so signing out leaves nothing valid behind. */
  revokeOwnToken() {
    return this.api.del("/api/v1/api-tokens/current");
  }
}
