import * as vscode from "vscode";
import { SynqonixError } from "../core/api";
import { challengeFor, connectUrl, isApiToken, newState, newVerifier, parseAuthCallback } from "../core/auth";
import { descriptionFromCode, githubLines, titleFromCode } from "../core/code-task";
import { parseDuration } from "../core/duration";
import type { Task } from "../core/format";
import { branchNameFor, commitTemplate, compareUrl, GitError, isValidBranchName, parseRemote } from "../core/git";
import { describeSelection, MAX_SELECTED_PROJECTS, pruneSelection, selectionFrom, type ProjectRef, type Selection } from "../core/selection";
import type { Priority } from "../core/service";
import { SORT_LABELS, SORTS } from "../core/view-options";
import type { Notification } from "../api/types";
import { browsable, codeMessage, sections, titleFromMessage } from "../core/chat";
import { ChannelItem } from "./chat-tree";
import type { ChatPanels } from "./chat-panel";
import type { ChatStore } from "./chat-store";
import type { CreateTaskPanel } from "./create-panel";
import type { DashboardPanel } from "./dashboard-panel";
import { parseWhen, WHEN_HELP } from "../core/time-when";
import { SCREENS, type Screen } from "../core/dashboard-view";
import { chooseRepo, prefillCommitMessage } from "./git-watch";
import { NotificationItem, type InboxTree } from "./inbox-tree";
import type { StatusBar } from "./statusbar";
import type { State } from "./state";
import type { TaskPanels } from "./task-panel";
import { TimeEntryItem, type TimeTree } from "./time-tree";
import type { TaskTree } from "./trees";
import { TaskItem } from "./trees";

export interface Deps {
  state: State;
  panels: TaskPanels;
  statusBar: StatusBar;
  trees: Record<string, TaskTree>;
  timeTree: TimeTree;
  inbox: InboxTree;
  chat: ChatStore;
  chatPanels: ChatPanels;
  createPanel: CreateTaskPanel;
  dashboard: DashboardPanel;
  output: vscode.OutputChannel;
  pollNotifications(): Promise<unknown>;
}

const PRIORITIES: Priority[] = ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"];
/** How long a browser sign-in may take before its answer is ignored. */
const SIGN_IN_MS = 10 * 60_000;

export function registerCommands(d: Deps): vscode.Disposable[] {
  const { state, output } = d;
  const s = state.service;
  let pending: { state: string; verifier: string; at: number } | undefined;

  /** Runs an action, turning API failures into one clear message instead of an unhandled rejection. */
  async function guard(fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (e) {
      if (e instanceof SynqonixError && e.kind === "unauthorized") return handleUnauthorized();
      const msg = e instanceof Error ? e.message : String(e);
      output.appendLine(`[error] ${msg}`);
      void vscode.window.showErrorMessage(`Synqonix: ${msg}`);
    }
  }

  async function handleUnauthorized() {
    if (!state.signedIn) return;
    await state.setToken(undefined);
    const pick = await vscode.window.showWarningMessage("Synqonix: your session is no longer valid. Sign in again?", "Sign in");
    if (pick === "Sign in") await vscode.commands.executeCommand("synqonix.signIn");
  }

  const needWorkspace = async (): Promise<{ id: string; name: string } | undefined> => {
    if (!state.signedIn) {
      void vscode.window.showInformationMessage("Sign in to Synqonix first.", "Sign in").then((p) => p && vscode.commands.executeCommand("synqonix.signIn"));
      return undefined;
    }
    if (!state.workspace) await vscode.commands.executeCommand("synqonix.selectWorkspace");
    return state.workspace;
  };

  /** A workspace and a project choice, asking for whichever is missing. Undefined when the user backs out. */
  async function needSelection(): Promise<{ ws: { id: string; name: string }; sel: Selection } | undefined> {
    const ws = await needWorkspace();
    if (!ws) return undefined;
    if (!state.selection) await chooseProjects();
    const sel = state.selection;
    return sel ? { ws, sel } : undefined;
  }

  async function pickTask(placeHolder: string): Promise<string | undefined> {
    const ctx = await needSelection();
    if (!ctx) return undefined;
    const mine = await s.myTasks(ctx.ws.id, ctx.sel).then((r) => r.items, () => [] as Task[]);
    const items: (vscode.QuickPickItem & { key?: string })[] = [
      ...mine.map((t) => ({ label: `${t.key}  ${t.title}`, description: t.status.name, key: t.key })),
      { label: `Search tasks in ${describeSelection(ctx.sel)}…`, alwaysShow: true },
    ];
    const pick = await vscode.window.showQuickPick(items, { placeHolder });
    if (!pick) return undefined;
    return pick.key ?? (await searchPick(ctx.ws.id, ctx.sel));
  }

  /** A chat from the sidebar's lists (hidden ones excluded), asked for by name. */
  async function pickChat(placeHolder: string): Promise<string | undefined> {
    if (!(await needWorkspace())) return undefined;
    await d.chat.ensureLoaded();
    const sec = sections(d.chat.channels, state.hidden.ids());
    const all = [...sec.project, ...sec.channels, ...sec.direct];
    if (all.length === 0) return void vscode.window.showInformationMessage("You have no chats yet. Use Browse channels or start a direct message.");
    return (await vscode.window.showQuickPick(all.map((c) => ({ label: d.chat.title(c), description: c.unreadCount ? `${c.unreadCount} unread` : undefined, id: c.id })), { placeHolder }))?.id;
  }

  async function searchPick(workspaceId: string, sel: Selection): Promise<string | undefined> {
    const q = await vscode.window.showInputBox({ prompt: `Search tasks in ${describeSelection(sel)} (e.g. login bug, or assignee:me status:open)` });
    if (!q?.trim()) return undefined;
    const hits = await s.search(workspaceId, q, sel);
    if (hits.length === 0) {
      void vscode.window.showInformationMessage(`No tasks match “${q}” in ${describeSelection(sel)}.`);
      return undefined;
    }
    return (await vscode.window.showQuickPick(hits.map((h) => ({ label: `${h.key}  ${h.title}`, description: h.status.name, key: h.key })), { placeHolder: "Pick a task" }))?.key;
  }

  /** A command argument can be a key, a tree item, or nothing (then ask). */
  async function keyOf(arg: unknown, prompt: string): Promise<string | undefined> {
    if (typeof arg === "string") return arg;
    if (arg instanceof TaskItem) return arg.task.key;
    return (await pickTask(prompt)) ?? undefined;
  }

  /** Like {@link keyOf}, but a missing argument means the current task before asking. */
  async function keyOrCurrent(arg: unknown, prompt: string): Promise<string | undefined> {
    if (typeof arg === "string") return arg;
    if (arg instanceof TaskItem) return arg.task.key;
    return state.currentTask ?? (await pickTask(prompt)) ?? undefined;
  }

  const refreshTimer = async () => {
    const ws = state.workspace;
    if (!ws || !state.signedIn) return d.statusBar.setTimer(null);
    // Offline is fine (keep the last known timer); a rejected token is not.
    d.statusBar.setTimer(await s.timer(ws.id).catch((e) => { if (e instanceof SynqonixError && e.kind === "unauthorized") throw e; return null; }));
  };

  async function refreshAll() {
    for (const t of Object.values(d.trees)) t.refresh();
    d.timeTree.refresh();
    d.inbox.refresh();
    void d.chat.load();
    await d.panels.refreshAll();
    await refreshTimer();
  }

  // ---------------------------------------------------------------- projects

  async function chooseWorkspace() {
    if (!state.signedIn) return void vscode.commands.executeCommand("synqonix.signIn");
    const all = await s.workspaces();
    if (all.length === 0) return void vscode.window.showInformationMessage("You are not in any workspace yet — create one in the web app.");
    const w = all.length === 1 ? all[0] : (await vscode.window.showQuickPick(all.map((x) => ({ label: x.name, w: x })), { placeHolder: "Workspace for this folder" }))?.w;
    if (!w) return;
    await state.setWorkspace(w);
    await refreshAll();
  }

  /** Pick all projects or several specific ones; saved for this folder. */
  async function chooseProjects() {
    const ws = await needWorkspace();
    if (!ws) return;
    const projects = await s.projects(ws.id);
    if (projects.length === 0) return void vscode.window.showInformationMessage("This workspace has no projects yet.");
    const cur = state.selection;
    type Item = vscode.QuickPickItem & { all?: boolean; p?: ProjectRef };
    const items: Item[] = [
      { label: "All projects", description: `everything in ${ws.name}`, all: true, picked: cur?.mode === "all" },
      ...projects.map((p): Item => ({ label: `${p.key}  ${p.name}`, p: { id: p.id, key: p.key, name: p.name }, picked: cur?.mode === "some" && cur.projects.some((x) => x.id === p.id) })),
    ];
    const picks = await vscode.window.showQuickPick(items, { canPickMany: true, placeHolder: `Projects this folder follows (all, or up to ${MAX_SELECTED_PROJECTS})` });
    if (!picks) return;
    const all = picks.some((x) => x.all);
    const chosen = picks.flatMap((x) => (x.p ? [x.p] : []));
    if (!all && chosen.length > MAX_SELECTED_PROJECTS) return void vscode.window.showWarningMessage(`Pick at most ${MAX_SELECTED_PROJECTS} projects, or choose “All projects”.`);
    const sel = selectionFrom(all, chosen);
    if (!sel) return void vscode.window.showInformationMessage("Nothing was ticked, so the choice is unchanged.");
    await state.setSelection(sel);
    await refreshAll();
  }

  /** Drops chosen projects that were deleted or archived since. */
  async function pruneChoice() {
    const ws = state.workspace;
    const sel = state.selection;
    if (!ws || !sel || sel.mode === "all") return;
    const live = await s.projects(ws.id).catch(() => undefined);
    if (!live) return;
    const next = pruneSelection(sel, live.map((p) => ({ id: p.id, key: p.key, name: p.name })));
    if (JSON.stringify(next) !== JSON.stringify(sel)) await state.setSelection(next);
  }

  /** The project a new task goes into: the only chosen one, else ask. Undefined when cancelled. */
  async function createTask() {
    const ctx = await needSelection();
    if (!ctx) return;
    await d.createPanel.open();
  }

  async function createTaskFromSelection() {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return void vscode.window.showInformationMessage("Open a file and select some code first.");
    const ctx = await needSelection();
    if (!ctx) return;
    const range = editor.selection.isEmpty ? editor.document.lineAt(editor.selection.active.line).range : editor.selection;
    const text = editor.document.getText(range);
    if (!text.trim()) return void vscode.window.showInformationMessage("There is no code on that line.");
    const startLine = range.start.line + 1;
    const endLine = range.end.character === 0 && range.end.line > range.start.line ? range.end.line : range.end.line + 1;
    const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri)?.uri.fsPath;
    const root = (folder && (await state.git.root(folder))) || folder;
    const file = root && editor.document.uri.fsPath.startsWith(root) ? editor.document.uri.fsPath.slice(root.length).replace(/^[/\\]+/, "").replace(/\\/g, "/") : vscode.workspace.asRelativePath(editor.document.uri);
    let url: string | null = null;
    if (root) {
      const remote = parseRemote(await state.git.remoteUrl(root));
      const ref = (await state.git.currentBranch(root)) ?? (await state.git.defaultBranch(root));
      if (remote?.host === "github.com" && ref) url = githubLines(remote.fullName, ref, file, startLine, Math.max(startLine, endLine));
    }
    const description = descriptionFromCode(text, { file, startLine, endLine: Math.max(startLine, endLine), language: editor.document.languageId, url });
    // The form opens with the code's text; nothing is created until the person presses Create.
    await d.createPanel.open({ title: titleFromCode(text), description });
  }

  async function startTask(arg: unknown) {
    const key = await keyOf(arg, "Start which task?");
    const ws = state.workspace;
    if (!key || !ws) return;
    const r = await s.startWork(ws.id, key, {
      moveToInProgress: state.setting("startTask.moveToInProgress", true),
      assignToMe: state.setting("startTask.assignToMe", true),
      startTimer: state.setting("startTask.startTimer", false),
    });
    await state.setCurrentTask(r.task.key);
    if (state.setting("git.commitTemplate", true)) await prefillCommitMessage(r.task.key, r.task.title);
    const bits = [r.movedTo && `moved to ${r.movedTo}`, r.assigned && "assigned to you", r.timerStarted && "timer started"].filter(Boolean);
    await refreshAll();
    const next = await vscode.window.showInformationMessage(`${r.task.key} is your current task${bits.length ? `: ${bits.join(", ")}` : ""}.`, "Create branch");
    if (next === "Create branch") await createBranch(r.task.key);
  }

  async function transition(arg: unknown) {
    const key = await keyOf(arg, "Move which task?");
    const ws = state.workspace;
    if (!key || !ws) return;
    const task = await s.task(ws.id, key);
    const statuses = await s.statuses(ws.id, task.projectId);
    const pick = await vscode.window.showQuickPick(statuses.map((st) => ({ label: st.name, description: st.id === task.status.id ? "current" : st.category.toLowerCase().replace("_", " "), id: st.id })), { placeHolder: `${key} is ${task.status.name}` });
    if (!pick || pick.id === task.status.id) return;
    await s.transition(ws.id, key, pick.id);
    await refreshAll();
  }

  // ---------------------------------------------------------------- branches and pull requests

  /** Tells Synqonix the branch belongs to the task, when this repository is one the project has connected. */
  async function linkBranch(root: string, key: string, name: string, created: boolean) {
    const ws = state.workspace;
    if (!ws) return;
    const remote = parseRemote(await state.git.remoteUrl(root));
    const gh = await s.github(ws.id, key).catch(() => null);
    const repo = remote && gh?.repos.find((r) => r.fullName.toLowerCase() === remote.fullName.toLowerCase());
    if (!repo) {
      void vscode.window.showInformationMessage(`${created ? "Created" : "Chose"} ${name}. It is not linked to ${key}, because this repository is not connected to the project in Synqonix.`);
      return;
    }
    await s.linkBranch(ws.id, key, repo.id, name);
    void vscode.window.showInformationMessage(`${created ? `Created ${name} and linked` : `Linked ${name}`} to ${key}.`);
    await d.panels.refresh(key);
  }

  async function createBranch(arg: unknown) {
    const key = await keyOrCurrent(arg, "Create a branch for which task?");
    const ws = state.workspace;
    if (!key || !ws) return;
    const root = await chooseRepo(state);
    if (!root) return;
    const how = await vscode.window.showQuickPick(
      [{ label: "Create a new branch", how: "new" }, { label: "Link a branch that already exists", description: "no changes to git", how: "link" }],
      { placeHolder: `Branch for ${key}` },
    );
    if (!how) return;
    const existing = await state.git.branches(root);

    if (how.how === "link") {
      const pick = await vscode.window.showQuickPick(existing.map((b) => ({ label: b })), { placeHolder: `Which branch belongs to ${key}?` });
      if (pick) await linkBranch(root, key, pick.label, false);
      return;
    }

    const task = await s.task(ws.id, key);
    const name = (await vscode.window.showInputBox({
      prompt: `Branch name for ${key}`, value: branchNameFor(task.key, task.title),
      validateInput: (v) => (isValidBranchName(v.trim()) ? undefined : "Use letters, numbers, . _ - and /; no spaces"),
    }))?.trim();
    if (!name) return;
    if (existing.includes(name)) {
      const sw = await vscode.window.showWarningMessage(`${name} already exists.`, "Switch to it and link", "Cancel");
      if (sw !== "Switch to it and link") return;
      await state.git.checkout(root, name);
      return linkBranch(root, key, name, false);
    }
    const preferred = state.setting("git.baseBranch", "") || state.setting("startTask.baseBranch", "") || (await state.git.defaultBranch(root)) || existing[0];
    const baseOptions = [...new Set([preferred, ...existing].filter((b): b is string => !!b))];
    const base = baseOptions.length > 1 ? (await vscode.window.showQuickPick(baseOptions.map((b) => ({ label: b, description: b === preferred ? "start here" : undefined })), { placeHolder: "Start from which branch?" }))?.label : baseOptions[0];
    if (baseOptions.length > 0 && !base) return;
    if (await state.git.isDirty(root)) {
      const go = await vscode.window.showWarningMessage("You have uncommitted changes. They will come with you to the new branch.", "Continue", "Cancel");
      if (go !== "Continue") return;
    }
    try {
      await state.git.createBranch(root, name, base);
    } catch (e) {
      if (e instanceof GitError) return void vscode.window.showErrorMessage(`Synqonix: git said — ${e.message}.`);
      throw e;
    }
    await linkBranch(root, key, name, true);
  }

  async function openPullRequest(arg: unknown) {
    const key = await keyOrCurrent(arg, "Open a pull request for which task?");
    const ws = state.workspace;
    if (!key || !ws) return;
    const root = await chooseRepo(state);
    if (!root) return;
    const head = await state.git.currentBranch(root);
    if (!head) return void vscode.window.showWarningMessage("Check out the branch you want to open a pull request from first.");
    const remote = parseRemote(await state.git.remoteUrl(root));
    if (!remote || remote.host !== "github.com") return void vscode.window.showWarningMessage("Pull requests can only be opened for repositories on github.com.");
    const base = state.setting("git.baseBranch", "") || state.setting("startTask.baseBranch", "") || (await state.git.defaultBranch(root)) || "main";
    if (head === base) return void vscode.window.showWarningMessage(`You are on ${base}. Switch to your own branch first.`);
    const task = await s.task(ws.id, key);
    const link = `${state.webUrl}/w/${ws.id}/tasks/${task.key}`;
    const url = compareUrl(remote.fullName, base, head, commitTemplate(task.key, task.title), `${task.key}: ${link}`);
    await vscode.env.openExternal(vscode.Uri.parse(url));
    void vscode.window.showInformationMessage(`Opened GitHub for ${head} → ${base}. If ${head} is not on GitHub yet, push it first.`);
  }

  // ---------------------------------------------------------------- time

  async function startOrSwitchTimer(arg: unknown) {
    const ws = await needWorkspace();
    if (!ws) return;
    if (state.timerRunning && typeof arg !== "string" && !(arg instanceof TaskItem)) return void (await vscode.commands.executeCommand("synqonix.stopTimer"));
    const key = await keyOf(arg, "Time which task?");
    if (!key) return;
    if (state.timerRunning && state.timerKey === key) return void (await vscode.commands.executeCommand("synqonix.stopTimer"));
    const from = state.timerKey;
    await s.startTimer(ws.id, key); // a timer on another task is saved and replaced in the same step
    if (from) void vscode.window.showInformationMessage(`Timer moved from ${from} to ${key}.`);
    await refreshTimer();
    d.timeTree.refresh();
    await d.panels.refreshAll();
  }

  /**
   * Asks when the work started. Returns `undefined` when the person cancelled, `{}` to leave the time as it is
   * (for a new entry the server counts back from now), or the chosen start.
   */
  async function askStart(current?: string): Promise<{ startedAt?: string } | undefined> {
    const keep = current ? `Keep the start time (${new Date(current).toLocaleString()})` : "Just finished (counted back from now)";
    const pick = await vscode.window.showQuickPick([{ label: keep, enter: false }, { label: "Enter a start time…", enter: true }], { placeHolder: "When did you start?" });
    if (!pick) return undefined;
    if (!pick.enter) return {};
    const raw = await vscode.window.showInputBox({
      prompt: `When did you start? ${WHEN_HELP}`,
      validateInput: (v) => { const r = parseWhen(v, Date.now()); return r.ok ? undefined : r.reason; },
    });
    if (raw === undefined) return undefined;
    const r = parseWhen(raw, Date.now());
    return r.ok ? { startedAt: r.value.toISOString() } : undefined;
  }

  async function logTime(arg: unknown) {
    const key = await keyOrCurrent(arg, "Log time on which task?");
    const ws = state.workspace;
    if (!key || !ws) return;
    const text = await vscode.window.showInputBox({
      prompt: `Time spent on ${key}`, placeHolder: "45m, 1h 30m, 1.5h or 1:30",
      validateInput: (v) => (parseDuration(v) ? undefined : "Enter a duration between 1 minute and 24 hours, such as 45m or 1h 30m"),
    });
    const minutes = text ? parseDuration(text) : null;
    if (!minutes) return;
    const note = await vscode.window.showInputBox({ prompt: "What did you work on? (optional)", placeHolder: "Note" });
    if (note === undefined) return; // Escape cancels; empty is fine
    const when = await askStart();
    if (!when) return;
    await s.logTime(ws.id, key, { minutes, ...(note.trim() ? { note: note.trim() } : {}), ...when });
    void vscode.window.showInformationMessage(`Logged ${text!.trim()} on ${key}.`);
    d.timeTree.refresh();
    await d.panels.refresh(key);
  }

  async function editTime(arg: unknown) {
    const ws = state.workspace;
    if (!(arg instanceof TimeEntryItem) || !ws) return;
    const e = arg.entry;
    const text = await vscode.window.showInputBox({ prompt: `Time on ${e.taskKey}`, value: `${e.minutes}m`, validateInput: (v) => (parseDuration(v) ? undefined : "Enter a duration such as 45m or 1h 30m") });
    const minutes = text ? parseDuration(text) : null;
    if (!minutes) return;
    const note = await vscode.window.showInputBox({ prompt: "Note", value: e.note ?? "" });
    if (note === undefined) return;
    const when = await askStart(e.startedAt);
    if (!when) return;
    await s.updateTime(ws.id, e.taskKey, e.id, { minutes, note: note.trim() || null, ...when });
    d.timeTree.refresh();
    await d.panels.refresh(e.taskKey);
  }

  async function deleteTime(arg: unknown) {
    const ws = state.workspace;
    if (!(arg instanceof TimeEntryItem) || !ws) return;
    const e = arg.entry;
    const ok = await vscode.window.showWarningMessage(`Delete ${e.minutes} min on ${e.taskKey}?`, { modal: true }, "Delete");
    if (ok !== "Delete") return;
    await s.deleteTime(ws.id, e.taskKey, e.id);
    d.timeTree.refresh();
    await d.panels.refresh(e.taskKey);
  }

  // ---------------------------------------------------------------- registration

  const reg = (id: string, fn: (...a: never[]) => unknown) => vscode.commands.registerCommand(id, (...a: unknown[]) => guard(async () => void (await (fn as (...x: unknown[]) => unknown)(...a))));

  return [
    vscode.commands.registerCommand("synqonix.handleUnauthorized", handleUnauthorized),
    reg("synqonix.signIn", async () => {
      pending = { state: newState(), verifier: newVerifier(), at: Date.now() };
      const url = connectUrl(state.webUrl, pending.state, challengeFor(pending.verifier), vscode.env.uriScheme);
      const ok = await vscode.env.openExternal(vscode.Uri.parse(url));
      if (!ok) void vscode.window.showWarningMessage("Could not open the browser. Use “Synqonix: Sign in with an API token” instead.");
    }),
    reg("synqonix.signInWithToken", async () => {
      const token = (await vscode.window.showInputBox({ prompt: "Paste a personal API token (Settings → API tokens in Synqonix)", password: true, ignoreFocusOut: true, validateInput: (v) => (isApiToken(v) ? undefined : "Tokens start with sqx_") }))?.trim();
      if (!token) return;
      await finishSignIn(token);
    }),
    reg("synqonix.signOut", async () => {
      // End the token on the server first, so signing out leaves nothing valid behind.
      let revoked = true;
      try {
        await s.revokeOwnToken();
      } catch (e) {
        revoked = false;
        output.appendLine(`[sign-out] could not revoke the token: ${(e as Error).message}`);
      }
      await state.setToken(undefined);
      d.statusBar.setTimer(null);
      void vscode.window.showInformationMessage(revoked ? "Signed out of Synqonix. The token was revoked." : "Signed out here, but Synqonix could not be reached to revoke the token. Revoke it under Settings → API tokens in the web app.");
    }),
    reg("synqonix.selectWorkspace", chooseWorkspace),
    reg("synqonix.selectProjects", chooseProjects),
    vscode.commands.registerCommand("synqonix.refresh", () => guard(async () => { await pruneChoice(); await refreshAll(); })),
    reg("synqonix.createTask", createTask),
    reg("synqonix.createTaskFromSelection", createTaskFromSelection),
    reg("synqonix.searchTasks", async () => {
      const ctx = await needSelection();
      const key = ctx && (await searchPick(ctx.ws.id, ctx.sel));
      if (key) await d.panels.open(key);
    }),
    reg("synqonix.filterTasks", async () => {
      const o = state.viewOptions;
      const filter = await vscode.window.showInputBox({ prompt: "Show only tasks containing… (key, title, status, priority; empty clears)", value: o.filter });
      if (filter !== undefined) await state.setViewOptions({ ...o, filter: filter.trim() });
    }),
    reg("synqonix.sortTasks", async () => {
      const o = state.viewOptions;
      const pick = await vscode.window.showQuickPick(SORTS.map((x) => ({ label: SORT_LABELS[x], description: x === o.sort ? "current" : undefined, sort: x })), { placeHolder: "Sort tasks by" });
      if (pick) await state.setViewOptions({ ...o, sort: pick.sort });
    }),
    reg("synqonix.loadMore", (name: string) => Object.values(d.trees).find((t) => t.name === name)?.loadMore()),
    reg("synqonix.openDashboard", async (screen?: unknown) => {
      if (!(await needSelection())) return;
      await d.dashboard.open(SCREENS.includes(screen as Screen) ? (screen as Screen) : undefined);
    }),
    reg("synqonix.openBoard", () => vscode.commands.executeCommand("synqonix.openDashboard", "board")),
    reg("synqonix.openList", () => vscode.commands.executeCommand("synqonix.openDashboard", "list")),
    reg("synqonix.openTask", async (arg: unknown) => {
      const key = await keyOf(arg, "Open which task?");
      if (key) await d.panels.open(key);
    }),
    reg("synqonix.openInBrowser", async (arg: unknown) => {
      const key = await keyOf(arg, "Open which task?");
      const ws = state.workspace;
      if (key && ws) await vscode.env.openExternal(vscode.Uri.parse(`${state.webUrl}/w/${ws.id}/tasks/${key}`));
    }),
    reg("synqonix.startTask", startTask),
    reg("synqonix.createBranch", createBranch),
    reg("synqonix.openPullRequest", openPullRequest),
    reg("synqonix.transitionTask", transition),
    reg("synqonix.assignToMe", async (arg: unknown) => {
      const key = await keyOf(arg, "Assign which task?");
      const ws = state.workspace;
      if (!key || !ws) return;
      await s.assignToMe(ws.id, key);
      await refreshAll();
    }),
    reg("synqonix.setPriority", async (arg: unknown) => {
      const key = await keyOf(arg, "Which task?");
      const ws = state.workspace;
      if (!key || !ws) return;
      const p = (await vscode.window.showQuickPick(PRIORITIES.map((x) => x.charAt(0) + x.slice(1).toLowerCase()), { placeHolder: "Priority" }))?.toUpperCase() as Priority | undefined;
      if (!p) return;
      await s.setPriority(ws.id, key, p);
      await refreshAll();
    }),
    reg("synqonix.commentOnTask", async (arg: unknown) => {
      const key = await keyOf(arg, "Comment on which task?");
      const ws = state.workspace;
      if (!key || !ws) return;
      const body = await vscode.window.showInputBox({ prompt: `Comment on ${key}`, placeHolder: "Markdown is supported" });
      if (!body?.trim()) return;
      await s.comment(ws.id, key, body.trim());
      void vscode.window.showInformationMessage(`Comment added to ${key}.`);
      await d.panels.refresh(key);
    }),
    reg("synqonix.toggleTimer", startOrSwitchTimer),
    reg("synqonix.stopTimer", async () => {
      const ws = state.workspace;
      if (!ws) return;
      const done = await s.stopTimer(ws.id);
      void vscode.window.showInformationMessage(done ? `Logged ${done.minutes} min on ${done.taskKey}.` : "Timer stopped (under a minute, nothing logged).");
      await refreshTimer();
      d.timeTree.refresh();
      await d.panels.refreshAll();
    }),
    reg("synqonix.logTime", logTime),
    reg("synqonix.editTime", editTime),
    reg("synqonix.deleteTime", deleteTime),
    reg("synqonix.setCurrentTask", async (arg: unknown) => {
      const key = await keyOf(arg, "Set current task");
      if (key) await state.setCurrentTask(key);
    }),
    reg("synqonix.clearCurrentTask", () => state.setCurrentTask(undefined)),
    reg("synqonix.insertCommitTemplate", async () => {
      const key = state.currentTask ?? (await pickTask("Which task is this commit for?"));
      const ws = state.workspace;
      if (!key || !ws) return;
      const title = (await s.task(ws.id, key).catch(() => null))?.title;
      if (await prefillCommitMessage(key, title)) return;
      await vscode.env.clipboard.writeText(commitTemplate(key, title));
      void vscode.window.showInformationMessage(`Copied “${commitTemplate(key, title)}” to the clipboard.`);
    }),
    reg("synqonix.currentTaskMenu", async () => {
      const key = state.currentTask;
      if (!key) return;
      const actions = [
        ["Open task", "synqonix.openTask"], ["Move to another status", "synqonix.transitionTask"], ["Add comment", "synqonix.commentOnTask"],
        [state.timerRunning && state.timerKey === key ? "Stop timer" : "Start timer", "synqonix.toggleTimer"], ["Log time", "synqonix.logTime"],
        ["Create or link branch", "synqonix.createBranch"], ["Open pull request", "synqonix.openPullRequest"], ["Insert commit message", "synqonix.insertCommitTemplate"],
        ["Open in browser", "synqonix.openInBrowser"], ["Clear current task", "synqonix.clearCurrentTask"],
      ] as const;
      const pick = await vscode.window.showQuickPick(actions.map(([label, command]) => ({ label, command })), { placeHolder: key });
      if (pick) await vscode.commands.executeCommand(pick.command, key);
    }),
    reg("synqonix.showOutput", () => output.show()),
    // ---------------------------------------------------------------- chat
    reg("synqonix.openChat", async (arg: unknown) => {
      const id = typeof arg === "string" ? arg : arg instanceof ChannelItem ? arg.channel.id : await pickChat("Open which chat?");
      if (id) await d.chatPanels.open(id);
    }),
    reg("synqonix.hideChat", async (arg: unknown) => {
      if (arg instanceof ChannelItem) await d.chat.hide(arg.channel.id);
    }),
    reg("synqonix.markChatRead", async (arg: unknown) => {
      const ws = state.workspace;
      if (!(arg instanceof ChannelItem) || !ws) return;
      await state.chat.markRead(ws.id, arg.channel.id);
      d.chat.markReadLocally(arg.channel.id, arg.channel.lastSeq);
    }),
    reg("synqonix.leaveChat", async (arg: unknown) => {
      const ws = state.workspace;
      if (!(arg instanceof ChannelItem) || !ws) return;
      const name = d.chat.title(arg.channel);
      if ((await vscode.window.showWarningMessage(`Leave ${name}?`, { modal: true }, "Leave")) !== "Leave") return;
      await state.chat.leave(ws.id, arg.channel.id);
      await d.chat.load();
    }),
    reg("synqonix.catchUpChats", async () => { await d.chat.load(); await d.chatPanels.catchUpAll(); }),
    reg("synqonix.browseChannels", async () => {
      const ws = await needWorkspace();
      if (!ws) return;
      await d.chat.load();
      const b = browsable(d.chat.channels, state.hidden.ids());
      type Pick = vscode.QuickPickItem & { id?: string; join?: boolean; show?: boolean };
      const items: Pick[] = [
        ...(b.joinable.length ? [{ label: "Channels you can join", kind: vscode.QuickPickItemKind.Separator } as Pick] : []),
        ...b.joinable.map((c): Pick => ({ label: `# ${c.name}`, description: `${c.memberCount} members`, detail: c.topic ?? undefined, id: c.id, join: true })),
        ...(b.hidden.length ? [{ label: "Hidden chats", kind: vscode.QuickPickItemKind.Separator } as Pick] : []),
        ...b.hidden.map((c): Pick => ({ label: d.chat.title(c), description: "Show again", id: c.id, show: true })),
      ];
      if (items.length === 0) return void vscode.window.showInformationMessage("There are no other channels to join and no hidden chats.");
      const pick = await vscode.window.showQuickPick(items, { placeHolder: "Browse channels" });
      if (!pick?.id) return;
      if (pick.show) { await d.chat.show(pick.id); return void (await d.chatPanels.open(pick.id)); }
      await state.chat.join(ws.id, pick.id);
      await d.chat.load();
      await d.chatPanels.open(pick.id);
    }),
    reg("synqonix.newDirectMessage", async () => {
      const ws = await needWorkspace();
      if (!ws) return;
      await state.loadMe();
      const members = (await s.members(ws.id)).filter((m) => m.userId !== state.me?.id);
      const picked = await vscode.window.showQuickPick(members.map((m) => ({ label: m.name, description: m.email, id: m.userId })), { placeHolder: "Who do you want to message? (up to 7 people)", canPickMany: true });
      if (!picked?.length) return;
      const c = await state.chat.direct(ws.id, picked.map((p) => p.id));
      await d.chat.load();
      await d.chatPanels.open(c.id);
    }),
    reg("synqonix.newChannel", async () => {
      const ws = await needWorkspace();
      if (!ws) return;
      const name = await vscode.window.showInputBox({ prompt: "Channel name", validateInput: (v) => (v.trim() && v.trim().length <= 60 ? undefined : "1 to 60 characters") });
      if (!name?.trim()) return;
      const kind = await vscode.window.showQuickPick([{ label: "Public", description: "Anyone in the workspace can join", type: "PUBLIC" as const }, { label: "Private", description: "Only people you add", type: "PRIVATE" as const }], { placeHolder: "Who can see it?" });
      if (!kind) return;
      const c = await state.chat.create(ws.id, name.trim(), kind.type);
      await d.chat.load();
      await d.chatPanels.open(c.id);
    }),
    reg("synqonix.sendSelectionToChat", async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return void vscode.window.showInformationMessage("Open a file and select some code first.");
      const ws = await needWorkspace();
      if (!ws) return;
      const range = editor.selection.isEmpty ? editor.document.lineAt(editor.selection.active.line).range : editor.selection;
      const code = editor.document.getText(range);
      if (!code.trim()) return void vscode.window.showInformationMessage("There is no code on that line.");
      const chatId = await pickChat("Send to which chat?");
      if (!chatId) return;
      const note = await vscode.window.showInputBox({ prompt: "Add a note (optional)", placeHolder: "What should they look at?" });
      if (note === undefined) return; // cancelled
      const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri)?.uri.fsPath;
      const root = (folder && (await state.git.root(folder))) || folder;
      const path = root && editor.document.uri.fsPath.startsWith(root) ? editor.document.uri.fsPath.slice(root.length).replace(/^[/\\]+/, "").replace(/\\/g, "/") : vscode.workspace.asRelativePath(editor.document.uri);
      let repoUrl: string | undefined;
      let ref: string | undefined;
      if (root) {
        const remote = parseRemote(await state.git.remoteUrl(root));
        if (remote?.host === "github.com") { repoUrl = `https://github.com/${remote.fullName}`; ref = (await state.git.currentBranch(root)) ?? (await state.git.defaultBranch(root)) ?? undefined; }
      }
      await d.chatPanels.send(chatId, codeMessage({ note, code, language: editor.document.languageId, path, line: range.start.line + 1, repoUrl, ref }));
    }),
    reg("synqonix.chatCreateTask", async (channelId: string, messageId: string) => {
      const ctx = await needSelection();
      if (!ctx || !channelId || !messageId) return;
      const message = await state.chat.message(ctx.ws.id, channelId, messageId);
      if (message.deleted) return void vscode.window.showInformationMessage("That message was deleted.");
      // The form opens with the message; the task is linked to the message once it exists.
      await d.createPanel.open({
        title: titleFromMessage(message.body), description: message.body,
        afterCreate: async (task) => { await d.chatPanels.apply(channelId, await state.chat.linkTask(ctx.ws.id, channelId, messageId, task.key)); },
      });
    }),
    reg("synqonix.chatLinkTask", async (channelId: string, messageId: string) => {
      const ws = state.workspace;
      const key = await pickTask("Link which task to this message?");
      if (!key || !ws || !channelId || !messageId) return;
      await d.chatPanels.apply(channelId, await state.chat.linkTask(ws.id, channelId, messageId, key));
    }),
    // Something changed elsewhere (another window, the web app): bring the timer, time list and task pages up to date.
    reg("synqonix.syncTimer", async () => {
      await refreshTimer();
      d.timeTree.refresh();
      await d.panels.refreshAll();
    }),
    reg("synqonix.openNotification", async (n: Notification) => {
      if (!n || !state.workspace) return;
      if (!n.read) await s.markRead(n.id).catch(() => undefined);
      d.inbox.refresh();
      if (n.taskKey) await d.panels.open(n.taskKey);
      else if (n.url?.startsWith("/")) await vscode.env.openExternal(vscode.Uri.parse(`${state.webUrl}${n.url}`));
    }),
    reg("synqonix.markNotificationRead", async (arg: unknown) => {
      if (!(arg instanceof NotificationItem)) return;
      await s.markRead(arg.notification.id);
      d.inbox.refresh();
    }),
    reg("synqonix.markAllNotificationsRead", async () => {
      const ws = state.workspace;
      if (!ws) return;
      await s.markAllRead(ws.id);
      d.inbox.refresh();
    }),

    vscode.window.registerUriHandler({
      handleUri: (uri) =>
        guard(async () => {
          const cb = parseAuthCallback({ path: uri.path, query: uri.query });
          const mine = pending;
          if (!cb || !mine || cb.state !== mine.state || Date.now() - mine.at > SIGN_IN_MS) {
            void vscode.window.showWarningMessage("Synqonix: ignored a sign-in response that did not match a request from this window.");
            return;
          }
          pending = undefined;
          // The link carries a one-time code, not a token: trade it using the secret only this window knows.
          const created = await s.exchangeCode(cb.code, mine.verifier);
          await finishSignIn(created.token);
        }),
    }),
  ];

  async function finishSignIn(token: string) {
    await state.setToken(token);
    try {
      const me = await s.me();
      void vscode.window.showInformationMessage(`Signed in to Synqonix as ${me.name}.`);
    } catch (e) {
      await state.setToken(undefined);
      throw e instanceof SynqonixError && e.kind === "unauthorized" ? new Error("That token was not accepted.") : e;
    }
    await chooseWorkspace();
    await refreshAll();
    void d.pollNotifications();
  }
}
