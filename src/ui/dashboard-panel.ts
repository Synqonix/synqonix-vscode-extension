import * as vscode from "vscode";
import type { Screen } from "../core/dashboard-view";
import type { Sink } from "../core/sink";
import { DashboardController } from "./dashboard-controller";
import type { ChatStore } from "./chat-store";
import type { State } from "./state";

const LAST_SCREEN = "synqonix.dashboardScreen";

function panelSink(panel: vscode.WebviewPanel): Sink {
  return {
    cspSource: panel.webview.cspSource,
    setHtml: (html) => { panel.webview.html = html; },
    post: async (m) => { await panel.webview.postMessage(m); },
    setTitle: (t) => { panel.title = t; },
  };
}

/** The dashboard: one editor tab. Opening it again shows the same tab. */
export class DashboardPanel {
  private current: { panel: vscode.WebviewPanel; controller: DashboardController } | undefined;

  constructor(private readonly state: State, private readonly run: (fn: () => Promise<unknown>) => Promise<void>, private readonly openTask: (key: string) => Promise<void>, private readonly chats: ChatStore) {}

  get isOpen() { return !!this.current; }

  async open(screen?: Screen) {
    // Without a screen asked for, the dashboard opens where it was last left (per folder).
    screen ??= this.state.context.workspaceState.get<Screen>(LAST_SCREEN) ?? "home";
    if (this.current) {
      this.current.panel.reveal();
      await this.current.controller.show(screen);
      return;
    }
    const panel = vscode.window.createWebviewPanel("synqonix.dashboard", "Synqonix", vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true });
    const controller = new DashboardController(this.state, panelSink(panel), this.openTask, this.chats, screen, (s) => void this.state.context.workspaceState.update(LAST_SCREEN, s));
    const entry = { panel, controller };
    this.current = entry;
    panel.onDidDispose(() => { if (this.current === entry) this.current = undefined; });
    panel.webview.onDidReceiveMessage((m: { type: string } & Record<string, unknown>) => this.run(() => controller.handle(m)));
    panel.webview.html = controller.html();
  }

  /** Reloads what is showing (only if the tab is open). */
  async refresh() { await this.current?.controller.refresh(); }
}
