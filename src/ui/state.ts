import * as vscode from "vscode";
import { createApi } from "../core/api";
import { OfflineCache } from "../core/cache";
import { Git } from "../core/git";
import { originOf, safeApiUrl } from "../config";
import { ChatService } from "../core/chat-service";
import { HiddenChats } from "../core/chat";
import { TaskService, type Workspace } from "../core/service";
import { parseSelection, selectionCacheKey, type Selection } from "../core/selection";
import { parseViewOptions, type ViewOptions } from "../core/view-options";

const WORKSPACE_KEY = "synqonix.workspace";
const SELECTION_KEY = "synqonix.selection";
const VIEW_OPTIONS_KEY = "synqonix.viewOptions";
const TOKEN_KEY = "synqonix.token";
/** The API origin the stored token was issued for; the token is never sent anywhere else. */
const TOKEN_ORIGIN_KEY = "synqonix.tokenOrigin";

/** Everything the UI shares: settings, the token, the chosen workspace/project and the current task. */
export class State {
  readonly changed = new vscode.EventEmitter<void>();
  readonly git = new Git();
  readonly cache: OfflineCache;
  readonly service: TaskService;
  readonly chat: ChatService;
  /** Chats hidden on this machine, shared by every VS Code workspace (per server, person and Synqonix workspace). */
  readonly hidden: HiddenChats;
  /** The signed-in person, once known. */
  me: { id: string; name: string } | undefined;
  private token: string | undefined;
  /** Set when the last request could not reach the server. */
  offline = false;
  timerRunning = false;
  /** The task the running timer is on, if any. */
  timerKey: string | undefined;

  constructor(readonly context: vscode.ExtensionContext) {
    this.cache = new OfflineCache(context.globalState);
    const api = createApi(() => ({ baseUrl: this.apiUrl, token: this.apiToken }));
    this.service = new TaskService(api);
    this.chat = new ChatService(api);
    this.hidden = new HiddenChats(context.globalState, () => (this.me && this.workspace ? `${this.apiUrl}|${this.me.id}|${this.workspace.id}` : undefined));
  }

  async init() {
    // Before 0.2 the workspace and project were saved for every window together; they are chosen per folder now.
    await this.context.globalState.update("synqonix.workspace", undefined);
    await this.context.globalState.update("synqonix.project", undefined);
    await this.context.globalState.update("synqonix.lastSeenNotification", undefined);
    this.token = await this.context.secrets.get(TOKEN_KEY);
    if (this.token) {
      const bound = await this.context.secrets.get(TOKEN_ORIGIN_KEY);
      // Tokens saved before origin binding adopt the current (machine-scoped) origin.
      if (!bound) await this.context.secrets.store(TOKEN_ORIGIN_KEY, this.origin ?? "");
    }
    await this.enforceOrigin();
    await vscode.commands.executeCommand("setContext", "synqonix.signedIn", !!this.apiToken);
  }

  private cfg() { return vscode.workspace.getConfiguration("synqonix"); }
  setting<T>(key: string, fallback: T): T { return this.cfg().get<T>(key) ?? fallback; }
  get apiUrl() { return safeApiUrl(this.cfg().get<string>("apiUrl")); }
  private get origin() { return originOf(this.apiUrl); }
  get webUrl() { return (this.cfg().get<string>("webUrl") || "http://localhost:3000").replace(/\/+$/, ""); }
  get signedIn() { return !!this.apiToken; }
  /**
   * The API token, only while the configured API origin is the one it was issued for.
   * If the endpoint changes, the token is withheld (and dropped on the next check) so it cannot be
   * sent to a different server.
   */
  get apiToken() { return this.token && this.tokenOrigin === this.origin ? this.token : undefined; }
  private tokenOrigin: string | undefined;

  /** Drops the stored token when the API origin no longer matches the one it was issued for. */
  async enforceOrigin() {
    if (!this.token) return;
    const bound = await this.context.secrets.get(TOKEN_ORIGIN_KEY);
    this.tokenOrigin = bound || undefined;
    if (bound !== this.origin) await this.setToken(undefined);
  }

  async setToken(token: string | undefined) {
    this.token = token;
    this.tokenOrigin = token ? this.origin : undefined;
    this.me = undefined; // a different person may sign in next
    if (token) {
      await this.context.secrets.store(TOKEN_KEY, token);
      await this.context.secrets.store(TOKEN_ORIGIN_KEY, this.origin ?? "");
    } else {
      await this.context.secrets.delete(TOKEN_KEY);
      await this.context.secrets.delete(TOKEN_ORIGIN_KEY);
      await this.cache.clear();
      await this.context.workspaceState.update(WORKSPACE_KEY, undefined);
      await this.context.workspaceState.update(SELECTION_KEY, undefined);
      await this.context.workspaceState.update("synqonix.currentTask", undefined);
      await this.context.workspaceState.update("synqonix.lastSeenNotification", undefined);
    }
    await vscode.commands.executeCommand("setContext", "synqonix.signedIn", !!this.apiToken);
    this.changed.fire();
  }

  /** The Synqonix workspace this VS Code workspace uses. Saved per folder, so each codebase keeps its own. */
  get workspace(): { id: string; name: string } | undefined { return this.context.workspaceState.get(WORKSPACE_KEY); }
  /** Which projects the sidebars follow; undefined until the user chooses ("No project selected"). */
  /** Looks up who is signed in (needed to tell your own messages from others'). Quiet when offline. */
  /** Ids of the teams the signed-in person belongs to, so a team mention counts as a mention of them. */
  myTeamIds: string[] = [];
  async loadTeams(workspaceId: string) {
    if (!this.me) await this.loadMe();
    const me = this.me?.id;
    if (!me) return;
    this.myTeamIds = (await this.service.teams(workspaceId)).filter((t) => t.members?.some((m) => m.userId === me)).map((t) => t.id);
  }

  async loadMe() {
    if (!this.signedIn) { this.me = undefined; return; }
    if (this.me) return;
    try {
      const u = await this.service.me();
      this.me = { id: u.id, name: u.name };
    } catch { /* offline: try again next time */ }
  }

  get selection(): Selection | undefined { return parseSelection(this.context.workspaceState.get(SELECTION_KEY)); }
  /** How the task lists are filtered and sorted in this VS Code workspace. */
  get viewOptions(): ViewOptions { return parseViewOptions(this.context.workspaceState.get(VIEW_OPTIONS_KEY)); }
  async setViewOptions(o: ViewOptions) {
    await this.context.workspaceState.update(VIEW_OPTIONS_KEY, o);
    this.changed.fire();
  }
  /** Part of cache keys, so one choice never shows another's saved lists. */
  get scopeKey() { return `${this.workspace?.id ?? ""}:${selectionCacheKey(this.selection)}`; }
  get currentTask(): string | undefined { return this.context.workspaceState.get("synqonix.currentTask"); }

  async setWorkspace(w: Workspace) {
    if (this.workspace?.id !== w.id) await this.context.workspaceState.update(SELECTION_KEY, undefined);
    await this.context.workspaceState.update(WORKSPACE_KEY, { id: w.id, name: w.name });
    this.changed.fire();
  }
  async setSelection(sel: Selection | undefined) {
    await this.context.workspaceState.update(SELECTION_KEY, sel);
    this.changed.fire();
  }
  async setCurrentTask(key: string | undefined) {
    if (key === this.currentTask) return;
    await this.context.workspaceState.update("synqonix.currentTask", key);
    this.changed.fire();
  }

  /** Where notifications stood the last time this VS Code workspace looked; per workspace so another window cannot hide them. */
  get lastSeen(): string | undefined { return this.context.workspaceState.get("synqonix.lastSeenNotification"); }
  setLastSeen(v: string) { return this.context.workspaceState.update("synqonix.lastSeenNotification", v); }
}
