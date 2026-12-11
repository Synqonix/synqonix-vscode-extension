import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import type { Comment, TaskDetail } from "../api/types";
import { renderMarkdownLite } from "../core/markdown";
import type { Sink } from "../core/sink";
import { DATE_HELP, dateValue, parseDateInput, parseMinutes, parsePoints, requireText, type Parsed } from "../core/task-edit";
import { renderShell, renderTaskParts } from "../core/task-view";
import type { State } from "./state";

/** A message from the page. Fields beyond `type` depend on the action (see task-view). */
export type FromTaskPage = { type: string } & Record<string, unknown>;

const MAX_FILE = 50 * 1024 * 1024;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const msg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

/**
 * Loads one task, draws it on a Sink, and carries out what the page asks for. It knows nothing about tabs,
 * so the dashboard can use it for a task shown inside its own page.
 */
export class TaskController {
  /** Whether the page's shell was sent (and whether it has a comment box). Later updates are messages. */
  private shell: { canEdit: boolean } | undefined;
  private members: { userId: string; name: string; team?: boolean }[] = [];
  private last: TaskDetail | undefined;
  private comments: Comment[] = [];
  /** Who last changed each field (from live events), so a conflict can say who. */
  private changers = new Map<string, string>();
  private names = new Map<string, string>();

  constructor(private readonly state: State, private readonly sink: Sink, readonly key: string) {}

  /** A live event for this task: remember who changed which fields (other people only). */
  noteChange(actorId: string, fields: string[] | undefined) {
    if (!actorId || actorId === this.state.me?.id) return;
    for (const f of fields ?? []) this.changers.set(f, actorId);
  }

  /** field -> name of the person who last changed it, for the page. */
  private changedBy() {
    const out: Record<string, string> = {};
    for (const [f, id] of this.changers) { const n = this.names.get(id); if (n) out[f] = n; }
    return out;
  }

  async refresh() {
    const ws = this.state.workspace;
    if (!ws) return;
    const s = this.state.service;
    try {
      await this.state.loadMe();
      const [task, comments, activity, github, members, timer] = await Promise.all([
        s.task(ws.id, this.key), s.comments(ws.id, this.key), s.activity(ws.id, this.key), s.github(ws.id, this.key).catch(() => null),
        s.members(ws.id).catch(() => []), s.timer(ws.id).catch(() => null),
      ]);
      const teams = await s.teams(ws.id);
      const statuses = await s.statuses(ws.id, task.projectId);
      this.last = task;
      this.comments = comments;
      this.members = [...members.map((m) => ({ userId: m.userId, name: m.name })), ...teams.filter((t) => t.memberCount !== 0).map((t) => ({ userId: t.id, name: t.name, team: true }))];
      this.names = new Map(members.map((m) => [m.userId, m.name]));
      this.sink.setTitle?.(this.key);
      const parts = renderTaskParts({
        task, statuses, comments, activity, github,
        names: new Map(members.map((m) => [m.userId, m.name])),
        timerRunning: timer?.taskKey === this.key,
        timerElsewhere: !!timer && timer.taskKey !== this.key,
        myId: this.state.me?.id,
        now: Date.now(),
        webUrl: this.state.webUrl,
      });
      if (this.shell && this.shell.canEdit === task.canEdit) {
        // Replace only the parts that change: whatever is being typed or edited is kept by the page.
        await this.sink.post({ type: "render", ...parts, changedBy: this.changedBy() });
      } else {
        this.sink.setHtml(renderShell(task.canEdit, parts.top, parts.activity, parts.values, randomBytes(16).toString("hex"), this.sink.cspSource));
        this.shell = { canEdit: task.canEdit };
      }
      void this.sink.post({ type: "members", members: this.members.filter((m) => m.userId !== this.state.me?.id) });
    } catch (e) {
      this.shell = undefined; // the next successful load builds the page again
      this.sink.setHtml(`<!doctype html><body style="font-family:sans-serif;padding:20px">Could not load ${this.key.replace(/[<&]/g, "")}: ${msg(e).replace(/[<&]/g, "")}</body>`);
    }
  }

  private async afterChange() {
    await this.refresh();
    await vscode.commands.executeCommand("synqonix.refresh");
  }

  async handle(m: FromTaskPage) {
    const ws = this.state.workspace;
    if (!ws) return;
    const s = this.state.service;
    const key = this.key;
    switch (m.type) {
      // ----- existing actions
      case "transition": await s.transition(ws.id, key, str(m.statusId)); break;
      case "priority": await s.setPriority(ws.id, key, str(m.value) as never); break;
      case "comment": if (str(m.body).trim()) await s.comment(ws.id, key, str(m.body)); break;
      case "start": await vscode.commands.executeCommand("synqonix.startTask", key); return;
      case "assignMe": await vscode.commands.executeCommand("synqonix.assignToMe", key); return;
      case "timer": await vscode.commands.executeCommand("synqonix.toggleTimer", key); return;
      case "logTime": await vscode.commands.executeCommand("synqonix.logTime", key); return;
      case "createBranch": await vscode.commands.executeCommand("synqonix.createBranch", key); return;
      case "openPr": await vscode.commands.executeCommand("synqonix.openPullRequest", key); return;
      case "open": await vscode.commands.executeCommand("synqonix.openInBrowser", key); return;
      case "refresh": break;
      case "openTask": await vscode.commands.executeCommand("synqonix.openTask", str(m.key)); return;
      case "link": if (/^https?:\/\//i.test(str(m.href))) await vscode.env.openExternal(vscode.Uri.parse(str(m.href))); return;
      case "download": await vscode.env.openExternal(vscode.Uri.parse(await s.attachmentUrl(ws.id, key, str(m.attachment)))); return;

      // ----- text edited in the page
      case "saveField": return this.saveField(str(m.field), str(m.value));
      case "preview": {
        const known = new Set([key, ...(this.last?.subtasks ?? []).map((t) => t.key)]);
        await this.sink.post({ type: "previewHtml", field: str(m.field), html: renderMarkdownLite(str(m.value), { taskKeys: known }) });
        return;
      }
      case "deleteComment": {
        if ((await vscode.window.showWarningMessage("Delete this comment?", { modal: true }, "Delete")) !== "Delete") return;
        await s.deleteComment(ws.id, key, str(m.comment));
        break;
      }

      // ----- subtasks, links and files
      case "addSubtask": {
        const t = this.last;
        if (!t) return;
        const title = await vscode.window.showInputBox({ prompt: `New subtask of ${key}`, validateInput: (v) => (v.trim() ? (v.length <= 300 ? undefined : "At most 300 characters") : "A title is required") });
        if (!title?.trim()) return;
        await s.create(ws.id, t.projectId, { title: title.trim(), type: "SUBTASK", parentId: t.id });
        break;
      }
      case "addLink": if (!(await this.addLink())) return; break;
      case "removeLink": await s.removeRelation(ws.id, key, str(m.relation)); break;
      case "attachFile": if (!(await this.attachFiles())) return; break;
      case "deleteFile": {
        const file = this.last?.attachments?.find((a) => a.id === m.attachment);
        if ((await vscode.window.showWarningMessage(`Remove ${file?.filename ?? "this file"} from the task?`, { modal: true }, "Remove")) !== "Remove") return;
        await s.deleteAttachment(ws.id, key, str(m.attachment));
        break;
      }

      // ----- checklists
      case "toggleItem": await s.updateChecklistItem(ws.id, key, str(m.checklist), str(m.item), { done: m.done === true || m.done === "true" }); break;
      case "addItem": await s.addChecklistItem(ws.id, key, str(m.checklist), str(m.text)); break;
      case "deleteItem": await s.deleteChecklistItem(ws.id, key, str(m.checklist), str(m.item)); break;
      case "addChecklist": {
        const title = await vscode.window.showInputBox({ prompt: "Checklist title", value: "Checklist", validateInput: (v) => (v.trim() && v.length <= 100 ? undefined : "1 to 100 characters") });
        if (!title?.trim()) return;
        await s.addChecklist(ws.id, key, title.trim());
        break;
      }
      case "renameChecklist": {
        const current = this.last?.checklists.find((c) => c.id === m.checklist);
        const title = await vscode.window.showInputBox({ prompt: "Checklist title", value: current?.title, validateInput: (v) => (v.trim() && v.length <= 100 ? undefined : "1 to 100 characters") });
        if (!title?.trim() || title === current?.title) return;
        await s.renameChecklist(ws.id, key, str(m.checklist), title.trim());
        break;
      }
      case "deleteChecklist": {
        if ((await vscode.window.showWarningMessage("Delete this checklist and its items?", { modal: true }, "Delete")) !== "Delete") return;
        await s.deleteChecklist(ws.id, key, str(m.checklist));
        break;
      }

      // ----- fields with their own pickers
      case "editAssignees": if (!(await this.pickPeople())) return; break;
      case "editLabels": if (!(await this.pickLabels())) return; break;
      case "editTeam": if (!(await this.pickTeam())) return; break;
      case "editSprint": if (!(await this.pickSprint())) return; break;
      case "editDue": if (!(await this.askDate("Due date", "dueDate", this.last?.dueDate))) return; break;
      case "editStart": if (!(await this.askDate("Start date", "startDate", this.last?.startDate))) return; break;
      case "editEstimate": if (!(await this.ask("Estimate in points (a number such as 3 or 0.5, or none)", this.last?.estimate?.toString() ?? "", parsePoints, (v) => ({ estimate: v })))) return; break;
      case "editTimeEstimate": if (!(await this.ask("Time estimate (90m, 2h, 1h 30m, 1:30, or none)", this.last?.timeEstimateMinutes ? `${this.last.timeEstimateMinutes}m` : "", parseMinutes, (v) => ({ timeEstimateMinutes: v })))) return; break;
      default: return;
    }
    await this.afterChange();
  }

  // ---------------------------------------------------------------- text fields

  /** Saves one edited text. A failure goes back to the page next to the text, which stays as it was typed. */
  private async saveField(field: string, value: string) {
    const ws = this.state.workspace;
    if (!ws) return;
    const s = this.state.service;
    try {
      if (field.startsWith("comment:")) {
        const problem = requireText(value);
        if (problem) throw new Error("A comment cannot be empty.");
        await s.editComment(ws.id, this.key, field.slice("comment:".length), value);
      } else if (field === "title") {
        if (requireText(value)) throw new Error("The title cannot be empty.");
        await s.update(ws.id, this.key, { title: value.trim() });
      } else if (field === "description" || field === "acceptanceCriteria") {
        await s.update(ws.id, this.key, { [field]: value.trim() ? value : null });
      } else {
        return;
      }
    } catch (e) {
      await this.sink.post({ type: "saveFailed", field, message: msg(e) });
      return;
    }
    await this.sink.post({ type: "saved", field });
    await this.afterChange();
  }

  // ---------------------------------------------------------------- links and files

  /** Link this task to another: the kind, then the other task (a key, or words to search for). */
  private async addLink() {
    const ws = this.state.workspace;
    if (!ws) return false;
    const kind = await vscode.window.showQuickPick([
      { label: "Blocks", type: "BLOCKS" as const }, { label: "Relates to", type: "RELATES" as const }, { label: "Duplicates", type: "DUPLICATES" as const },
    ], { placeHolder: `${this.key} …` });
    if (!kind) return false;
    const typed = await vscode.window.showInputBox({ prompt: `${this.key} ${kind.label.toLowerCase()} which task? (a key such as SYN-12, or words to search for)`, validateInput: (v) => (v.trim() ? undefined : "Enter a key or some words") });
    if (!typed?.trim()) return false;
    let target = typed.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9]{1,9}-\d+$/.test(target)) {
      const hits = (await this.state.service.search(ws.id, typed.trim())).filter((h) => h.key !== this.key);
      if (hits.length === 0) { void vscode.window.showInformationMessage("No task found."); return false; }
      const pick = await vscode.window.showQuickPick(hits.map((h) => ({ label: h.key, description: h.title })), { placeHolder: "Which task?" });
      if (!pick) return false;
      target = pick.label;
    }
    if (target === this.key) { void vscode.window.showWarningMessage("A task cannot be linked to itself."); return false; }
    await this.state.service.addRelation(ws.id, this.key, kind.type, target);
    return true;
  }

  /** Uploads files from disk to the task through the presigned links. */
  private async attachFiles() {
    const ws = this.state.workspace;
    if (!ws) return false;
    const files = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: "Attach" });
    let any = false;
    for (const f of files ?? []) {
      const size = (await stat(f.fsPath)).size;
      if (size > MAX_FILE) { void vscode.window.showWarningMessage(`${basename(f.fsPath)} is larger than 50 MB.`); continue; }
      const target = await this.state.service.taskUploadTarget(ws.id, this.key, { filename: basename(f.fsPath), size });
      // The upload link carries its own credential: our token is never sent to it.
      const res = await fetch(target.uploadUrl, { method: "PUT", headers: target.headers, body: await readFile(f.fsPath) });
      if (!res.ok) throw new Error(`Upload of ${basename(f.fsPath)} failed (${res.status})`);
      await this.state.service.confirmTaskUpload(ws.id, this.key, target.uploadToken);
      any = true;
    }
    return any;
  }

  // ---------------------------------------------------------------- pickers

  private async change(body: Parameters<State["service"]["update"]>[2]) {
    const ws = this.state.workspace;
    if (!ws) return false;
    await this.state.service.update(ws.id, this.key, body);
    return true;
  }

  private async ask<T>(prompt: string, value: string, parse: (raw: string) => Parsed<T>, body: (v: T) => Parameters<State["service"]["update"]>[2]) {
    const raw = await vscode.window.showInputBox({ prompt, value, validateInput: (v) => { const r = parse(v); return r.ok ? undefined : r.reason; } });
    if (raw === undefined) return false;
    const parsed = parse(raw);
    return parsed.ok ? this.change(body(parsed.value)) : false;
  }

  private askDate(label: string, field: "dueDate" | "startDate", current: string | null | undefined) {
    const today = new Date();
    return this.ask(`${label}: ${DATE_HELP}`, dateValue(current), (raw) => parseDateInput(raw, today), (v) => ({ [field]: v }));
  }

  private async pickPeople() {
    const ws = this.state.workspace;
    const t = this.last;
    if (!ws || !t) return false;
    // As in the web app: anyone in the workspace is offered; the server refuses someone who cannot see the project.
    const people = await this.state.service.members(ws.id);
    const have = new Set(t.assignees.map((a) => a.userId));
    const picked = await vscode.window.showQuickPick(people.map((p) => ({ label: p.name, description: p.email, id: p.userId, picked: have.has(p.userId) })), { canPickMany: true, placeHolder: "Who is working on this?" });
    return picked ? this.change({ assigneeIds: picked.map((p) => p.id) }) : false;
  }

  private async pickLabels() {
    const ws = this.state.workspace;
    const t = this.last;
    if (!ws || !t) return false;
    const labels = await this.state.service.labels(ws.id, t.projectId);
    if (labels.length === 0) { void vscode.window.showInformationMessage("This project has no labels yet. Create them in the web app."); return false; }
    const have = new Set(t.labels.map((l) => l.id));
    const picked = await vscode.window.showQuickPick(labels.map((l) => ({ label: l.name, id: l.id, picked: have.has(l.id) })), { canPickMany: true, placeHolder: "Labels" });
    return picked ? this.change({ labelIds: picked.map((p) => p.id) }) : false;
  }

  private async pickTeam() {
    const ws = this.state.workspace;
    const t = this.last;
    if (!ws || !t) return false;
    const teams = await this.state.service.teams(ws.id);
    const items = [{ label: "No team", id: null as string | null, description: t.team ? undefined : "current" }, ...teams.map((x) => ({ label: x.name, id: x.id as string | null, description: t.team?.id === x.id ? "current" : undefined }))];
    const picked = await vscode.window.showQuickPick(items, { placeHolder: "Team" });
    return picked ? this.change({ teamId: picked.id }) : false;
  }

  private async pickSprint() {
    const ws = this.state.workspace;
    const t = this.last;
    if (!ws || !t) return false;
    const plan = await this.state.service.backlog(ws.id, t.projectId);
    const sprints = plan.sprints.map((x) => x.sprint).filter((x) => x.state !== "COMPLETED");
    const items = [{ label: "No sprint", id: null as string | null, description: t.sprint ? undefined : "current" }, ...sprints.map((x) => ({ label: x.name, id: x.id as string | null, description: `${x.state.toLowerCase()}${t.sprint?.id === x.id ? " · current" : ""}` }))];
    const picked = await vscode.window.showQuickPick(items, { placeHolder: "Sprint" });
    return picked ? this.change({ sprintId: picked.id }) : false;
  }

  /** Comments known to the page (used by tests and by the dashboard). */
  get currentComments() { return this.comments; }
}
