import * as vscode from "vscode";
import type { Sink } from "../core/sink";
import { TaskController, type FromTaskPage } from "./task-controller";
import type { State } from "./state";

/** Draws on a VS Code editor tab. */
function panelSink(panel: vscode.WebviewPanel): Sink {
  return {
    cspSource: panel.webview.cspSource,
    setHtml: (html) => { panel.webview.html = html; },
    post: async (m) => { await panel.webview.postMessage(m); },
    setTitle: (t) => { panel.title = t; },
  };
}

/** One editor tab per task; the work is done by a TaskController that draws on the tab. */
export class TaskPanels {
  private readonly panels = new Map<string, { panel: vscode.WebviewPanel; controller: TaskController }>();

  constructor(private readonly state: State, private readonly run: (fn: () => Promise<unknown>) => Promise<void>) {}

  async open(key: string) {
    const existing = this.panels.get(key);
    if (existing) {
      existing.panel.reveal();
      await existing.controller.refresh();
      return;
    }
    const panel = vscode.window.createWebviewPanel("synqonix.task", key, vscode.ViewColumn.Beside, { enableScripts: true, retainContextWhenHidden: false });
    const controller = new TaskController(this.state, panelSink(panel), key);
    this.panels.set(key, { panel, controller });
    panel.onDidDispose(() => this.panels.delete(key));
    // The promise is returned so tests can wait for the action; VS Code ignores it.
    panel.webview.onDidReceiveMessage((m: FromTaskPage) => this.run(() => controller.handle(m)));
    await controller.refresh();
  }

  /** Whether a page for this task is open. */
  has(key: string) { return this.panels.has(key); }

  /** Refreshes the page for a task only if it is open. */
  async refreshIfOpen(key: string) {
    await this.panels.get(key)?.controller.refresh();
  }

  /** A live event arrived for a task: tell its page who changed what (if the page is open). */
  noteChange(key: string, actorId: string, fields: string[] | undefined) {
    this.panels.get(key)?.controller.noteChange(actorId, fields);
  }

  async refreshAll() {
    await Promise.all([...this.panels.values()].map((p) => p.controller.refresh()));
  }

  async refresh(key: string) { await this.refreshIfOpen(key); }
}
