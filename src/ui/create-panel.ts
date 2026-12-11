import * as vscode from "vscode";
import { randomBytes } from "node:crypto";
import type { TaskDetail } from "../api/types";
import { buildCreateRequest, renderCreateForm, sanitizeDraft, type FormInitial, type FormProject, type FormValues, type TASK_TYPES } from "../core/create-form";
import { renderMarkdownLite } from "../core/markdown";
import type { State } from "./state";

type FromForm = { type: string } & Record<string, unknown>;

export interface OpenForm extends FormInitial {
  /** Called after the task exists (for example to link it to the chat message it came from). */
  afterCreate?: (task: TaskDetail) => Promise<void>;
}

const LAST_PROJECT = "synqonix.lastCreateProject";
/** Text typed into the form, kept for this folder until the task is created or the draft is discarded. */
const DRAFT = "synqonix.createDraft";

/** The "new task" form: one tab at a time. Nothing is created until Create is pressed. */
export class CreateTaskPanel {
  private current: { panel: vscode.WebviewPanel; projects: FormProject[]; dirty: boolean; afterCreate?: OpenForm["afterCreate"] } | undefined;

  constructor(private readonly state: State, private readonly run: (fn: () => Promise<unknown>) => Promise<void>) {}

  get isOpen() { return !!this.current; }
  get hasUnsavedText() { return !!this.current?.dirty; }

  /** The projects the form offers: the chosen ones, or every project of the workspace for "all". */
  private async projects(): Promise<FormProject[]> {
    const ws = this.state.workspace;
    const sel = this.state.selection;
    if (!ws || !sel) return [];
    if (sel.mode === "some") return sel.projects.map((p) => ({ id: p.id, key: p.key, name: p.name }));
    return (await this.state.service.projects(ws.id)).map((p) => ({ id: p.id, key: p.key, name: p.name }));
  }

  async open(init: OpenForm = {}) {
    const existing = this.current;
    if (existing) {
      existing.panel.reveal();
      if (init.title === undefined && init.description === undefined) return;
      if (existing.dirty) {
        void vscode.window.showInformationMessage("The new task form has text you have not created yet. Create or clear it first.");
        return;
      }
      existing.afterCreate = init.afterCreate;
      await existing.panel.webview.postMessage({ type: "prefill", title: init.title, description: init.description, projectId: init.projectId });
      return;
    }
    const projects = await this.projects();
    if (projects.length === 0) return void vscode.window.showInformationMessage("There are no projects to create a task in.");
    const remembered = this.state.context.workspaceState.get<string>(LAST_PROJECT);
    // A form opened from code or a chat message shows that text; otherwise an unfinished draft comes back.
    const draft = init.title === undefined && init.description === undefined ? sanitizeDraft(this.state.context.workspaceState.get(DRAFT)) : undefined;
    const panel = vscode.window.createWebviewPanel("synqonix.createTask", "New task", vscode.ViewColumn.Beside, { enableScripts: true, retainContextWhenHidden: true });
    const entry = { panel, projects, dirty: false, afterCreate: init.afterCreate };
    this.current = entry;
    panel.onDidDispose(() => { if (this.current === entry) this.current = undefined; });
    panel.webview.onDidReceiveMessage((m: FromForm) => this.run(() => this.handle(entry, m)));
    panel.webview.html = renderCreateForm({ projects, restored: !!draft, initial: draft ? { projectId: draft.projectId || remembered, title: draft.title, description: draft.description, type: draft.type as (typeof TASK_TYPES)[number], priority: draft.priority as FormInitial["priority"] } : { projectId: init.projectId ?? remembered, ...init }, nonce: randomBytes(16).toString("hex"), cspSource: panel.webview.cspSource });
  }

  private async handle(entry: NonNullable<CreateTaskPanel["current"]>, m: FromForm) {
    const ws = this.state.workspace;
    if (!ws) return;
    const post = (x: unknown) => entry.panel.webview.postMessage(x);
    switch (m.type) {
      case "dirty": entry.dirty = m.dirty === true; return;
      case "draft": {
        const d = sanitizeDraft(m.values);
        await this.state.context.workspaceState.update(DRAFT, d); // undefined clears it
        return;
      }
      case "people": {
        const projectId = String(m.projectId ?? "");
        await this.state.loadMe();
        const people = await this.state.service.members(ws.id).catch(() => []);
        await post({ type: "people", projectId, meId: this.state.me?.id ?? "", people: people.map((p) => ({ userId: p.userId, name: p.name })) });
        return;
      }
      case "preview": await post({ type: "previewHtml", html: renderMarkdownLite(String(m.value ?? "")) }); return;
      case "cancel": {
        if (m.dirty === true && (await vscode.window.showWarningMessage("Discard this task? What you typed will be lost.", { modal: true }, "Discard")) !== "Discard") return;
        await this.state.context.workspaceState.update(DRAFT, undefined);
        entry.panel.dispose();
        return;
      }
      case "create": {
        const built = buildCreateRequest(m.values as FormValues, entry.projects.map((p) => p.id));
        if (!built.ok) return void (await post({ type: "failed", message: built.reason }));
        let task: TaskDetail;
        try {
          task = await this.state.service.create(ws.id, built.value.projectId, built.value.input);
        } catch (e) {
          return void (await post({ type: "failed", message: e instanceof Error ? e.message : "Could not create the task." }));
        }
        await this.state.context.workspaceState.update(LAST_PROJECT, built.value.projectId);
        await this.state.context.workspaceState.update(DRAFT, undefined);
        entry.dirty = false;
        await post({ type: "created", key: task.key });
        // The task exists whatever happens next; a failure to link it elsewhere is reported but does not undo it.
        if (entry.afterCreate) await entry.afterCreate(task).catch((e: unknown) => void vscode.window.showWarningMessage(`${task.key} was created, but: ${e instanceof Error ? e.message : "the follow-up failed"}`));
        entry.afterCreate = undefined;
        await vscode.commands.executeCommand("synqonix.refresh");
        return;
      }
      case "after": {
        const key = String(m.key ?? "");
        if (m.action === "start") await vscode.commands.executeCommand("synqonix.startTask", key);
        else if (m.action === "open") await vscode.commands.executeCommand("synqonix.openTask", key);
        else if (m.action === "another") await post({ type: "reset" });
        return;
      }
    }
  }
}
