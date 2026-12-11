import { io } from "socket.io-client";
import * as vscode from "vscode";
import { SynqonixError } from "./core/api";
import { debounce, LiveConnection } from "./core/live";
import { NotificationPoller, shouldToast } from "./core/notifications";
import { ChatPanels } from "./ui/chat-panel";
import { ChatStore } from "./ui/chat-store";
import { ChatTree } from "./ui/chat-tree";
import { registerCommands } from "./ui/commands";
import { CreateTaskPanel } from "./ui/create-panel";
import { DashboardPanel } from "./ui/dashboard-panel";
import { watchCommits } from "./ui/git-watch";
import { IdleWatcher } from "./ui/idle";
import { InboxTree } from "./ui/inbox-tree";
import { State } from "./ui/state";
import { StatusBar } from "./ui/statusbar";
import { TaskPanels } from "./ui/task-panel";
import { TimeTree } from "./ui/time-tree";
import { createTrees } from "./ui/trees";

export async function activate(context: vscode.ExtensionContext) {
  const output = vscode.window.createOutputChannel("Synqonix");
  const state = new State(context);
  await state.init();

  const statusBar = new StatusBar(state);
  const run = async (fn: () => Promise<unknown>) => {
    try { await fn(); } catch (e) { void vscode.window.showErrorMessage(`Synqonix: ${(e as Error).message}`); }
  };
  const panels = new TaskPanels(state, run);
  const trees = createTrees(state);
  const timeTree = new TimeTree(state);
  const inbox = new InboxTree(state);
  const createPanel = new CreateTaskPanel(state, run);
  const chat = new ChatStore(state);
  const dashboard = new DashboardPanel(state, run, (key) => panels.open(key), chat);
  const chatTree = new ChatTree(state, chat);
  const chatPanels = new ChatPanels(state, chat, {
    watch: (id, on) => (on ? (state.workspace && live.watchChannel(state.workspace.id, id)) : live.unwatchChannel(id)),
    typing: (id) => live.typing(id),
    run,
  });
  chat.onDirectMessage = (c, text, author) => {
    void vscode.window.showInformationMessage(`${author}: ${text.replace(/\s+/g, " ").slice(0, 120)}`, "Open").then((p) => p && chatPanels.open(c.id));
  };

  const poller = new NotificationPoller({
    fetch: async () => (state.signedIn && state.workspace && state.setting("notifications.enabled", true) ? state.service.unreadNotifications(state.workspace.id, state.selection) : []),
    getLastSeen: () => state.lastSeen,
    setLastSeen: async (v) => { await state.setLastSeen(v); },
    intervalMs: Math.max(30, state.setting("notifications.intervalSeconds", 60)) * 1000,
    onError: (e) => {
      output.appendLine(`[notifications] ${(e as Error).message}`);
      if (e instanceof SynqonixError && e.kind === "unauthorized") void vscode.commands.executeCommand("synqonix.handleUnauthorized");
    },
    onNew: (fresh) => {
      inbox.refresh();
      for (const n of fresh.filter((x) => shouldToast(x, state.selection)).slice(0, 3)) {
        const key = n.taskKey;
        void vscode.window.showInformationMessage(n.title, ...(key ? ["Open"] : [])).then((p) => p && key && vscode.commands.executeCommand("synqonix.openTask", key));
      }
    },
  });

  // Live updates: notifications and task changes arrive at once; polling stays as the fallback.
  const live = new LiveConnection(
    (url, token) => io(url, { auth: { token }, transports: ["websocket"], reconnectionDelayMax: 30_000 }),
    {
      onNotification: debounce(() => void poller.pollOnce(), 500),
      onTask: (e) => {
        refreshLists();
        // Only the page of the task that changed, and only if it is open.
        if (panels.has(e.taskKey)) { panels.noteChange(e.taskKey, e.actorId, e.fields); refreshPanel(e.taskKey); }
        if (e.fields?.includes("time")) { timeTree.refresh(); void vscode.commands.executeCommand("synqonix.syncTimer"); }
      },
      // The timer or time entries changed in another window or the web app.
      onTimer: debounce(() => void vscode.commands.executeCommand("synqonix.syncTimer"), 300),
      // Events sent while disconnected were missed: refetch everything shown, after a short random delay so a
      // server restart does not bring every editor back in the same instant.
      onReconnect: () => {
        setTimeout(() => {
          void vscode.commands.executeCommand("synqonix.refresh");
          void vscode.commands.executeCommand("synqonix.catchUpChats"); // messages sent while disconnected
          void watchPresence();
        }, Math.random() * 2000);
      },
      onStatus: (connected) => output.appendLine(`[live] ${connected ? "connected" : "disconnected"}`),
      onChatMessage: (e) => { void chat.onMessage(e); chatPanels.onMessage(e); },
      onChatRead: (e) => chat.markReadLocally(e.channelId, e.seq),
      onChannelsChanged: debounce(() => { void chat.load().then(() => chatPanels.onChannelsChanged()); }, 500),
      onTyping: (e) => chatPanels.onTyping(e),
      onPresence: (e) => chat.setPresence(e.userId, e.online),
    },
  );
  let liveKey: string | undefined;
  const refreshLists = debounce(() => { Object.values(trees).forEach((t) => t.refresh()); timeTree.refresh(); void dashboard.refresh(); }, 1000);
  const panelTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** One refresh per burst of events for the same task. */
  const refreshPanel = (key: string) => {
    clearTimeout(panelTimers.get(key));
    panelTimers.set(key, setTimeout(() => { panelTimers.delete(key); void panels.refreshIfOpen(key); }, 500));
  };
  /** Task changes arrive for every project the folder follows ("all" means every project of the workspace). */
  const watchedProjects = async (): Promise<string[]> => {
    const sel = state.selection;
    const ws = state.workspace;
    if (!state.signedIn || !sel || !ws) return [];
    if (sel.mode === "some") return sel.projects.map((p) => p.id);
    return (await state.service.projects(ws.id).catch(() => [])).map((p) => p.id);
  };
  /** Tells the server this person is online in the workspace and learns who else is. */
  const watchPresence = async () => {
    const ws = state.workspace;
    if (!state.signedIn || !ws) return;
    for (const id of await live.subscribePresence(ws.id)) chat.setPresence(id, true);
  };
  let syncing = 0;
  const syncLive = () => {
    const token = state.apiToken;
    const key = state.signedIn && token ? `${state.apiUrl}|${token}` : undefined;
    if (key !== liveKey) {
      liveKey = key;
      if (key && token) { live.connect(state.apiUrl, token); void watchPresence(); }
      else live.disconnect();
    }
    const ticket = ++syncing;
    void watchedProjects().then((ids) => { if (ticket === syncing) live.watchProjects(key ? ids : []); });
  };

  const treeViews = Object.entries(trees).map(([id, provider]) => vscode.window.createTreeView(id, { treeDataProvider: provider }));
  const timeView = vscode.window.createTreeView("synqonix.myTime", { treeDataProvider: timeTree });
  const chatView = vscode.window.createTreeView("synqonix.chats", { treeDataProvider: chatTree });
  chatTree.onUnread = (count) => { chatView.badge = count > 0 ? { value: count, tooltip: `${count} unread message${count === 1 ? "" : "s"}` } : undefined; };
  const inboxView = vscode.window.createTreeView("synqonix.inbox", { treeDataProvider: inbox });
  inbox.onUnread = (count) => { inboxView.badge = count > 0 ? { value: count, tooltip: `${count} unread notification${count === 1 ? "" : "s"}` } : undefined; };
  /** The projects a view shows, in its title bar. */
  const describeViews = () => treeViews.forEach((v, i) => { v.description = Object.values(trees)[i].describe(); });
  const idle = new IdleWatcher(state, async () => { await vscode.commands.executeCommand("synqonix.refresh"); });

  context.subscriptions.push(
    output,
    statusBar,
    ...treeViews,
    timeView,
    inboxView,
    chatView,
    idle,
    ...registerCommands({ state, panels, statusBar, trees, timeTree, inbox, chat, chatPanels, createPanel, dashboard, output, pollNotifications: () => poller.pollOnce() }),
    watchCommits(state, async (key) => (state.workspace ? (await state.service.task(state.workspace.id, key).catch(() => null))?.title : undefined)),
    { dispose: () => poller.stop() },
    { dispose: () => live.disconnect() },
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("synqonix.apiUrl") && void state.enforceOrigin().then(syncLive)),
  );

  if (state.signedIn) {
    void vscode.commands.executeCommand("synqonix.refresh");
    poller.start();
  }
  syncLive();
  describeViews();
  state.changed.event(() => {
    if (state.signedIn) poller.start();
    else poller.stop();
    syncLive();
    describeViews();
  });
}

export function deactivate() {}
