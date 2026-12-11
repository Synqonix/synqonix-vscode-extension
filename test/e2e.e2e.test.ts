import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as vscode from "vscode";
import { activate } from "../src/extension";
import { State } from "../src/ui/state";
import { createTrees } from "../src/ui/trees";
import { host, Uri } from "./fake-vscode";

const API = process.env.SYNQONIX_API ?? "http://localhost:4000";
const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();

async function http<T>(path: string, init: { method?: string; token?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(`${API}/api/v1${path}`, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  if (!r.ok) throw new Error(`${path} → ${r.status} ${await r.text()}`);
  return r.status === 204 ? (undefined as T) : ((await r.json()) as T);
}

const memento = () => {
  const m = new Map<string, unknown>();
  return { get: <T>(k: string) => m.get(k) as T | undefined, update: async (k: string, v: unknown) => void (v === undefined ? m.delete(k) : m.set(k, v)), keys: () => [...m.keys()] };
};

const MAIL_URL = process.env.SYNQONIX_MAIL_URL ?? "http://localhost:6245";

/** Token from the newest `path` link emailed to `to` (read from Dev-Remail's Resend-compatible API). */
async function emailedToken(to: string, path: string): Promise<string> {
  const get = async <T>(p: string) => (await (await fetch(`${MAIL_URL}${p}`, { headers: { authorization: "Bearer re_dev" } })).json()) as T;
  for (let i = 0; i < 50; i++) {
    const { data } = await get<{ data: { id: string; to: string[]; created_at: string }[] }>("/emails?limit=100");
    const mine = data.filter((e) => e.to.includes(to)).sort((a, b) => b.created_at.localeCompare(a.created_at));
    for (const e of mine) {
      const token = new RegExp(`${path}\\?token=([^\\s"<]+)`).exec((await get<{ text: string }>(`/emails/${e.id}`)).text)?.[1];
      if (token) return decodeURIComponent(token);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`No ${path} link emailed to ${to} (is Dev-Remail running at ${MAIL_URL}?)`);
}

describe("extension against the real API", () => {
  let repo: string;
  let apiToken: string;
  let wsId: string;
  let session: string;
  let keys: string[];
  let ctx: vscode.ExtensionContext;
  const run = (id: string, ...a: unknown[]) => vscode.commands.executeCommand(id, ...a);
  const freshState = async () => { const s = new State(ctx); await s.init(); return s; };
  /** What the browser does: the signed-in web app asks for a one-time code and hands it back to the editor. */
  const signIn = async () => {
    await run("synqonix.signIn");
    const params = new URL(host.opened.at(-1)!).searchParams;
    const { code } = await http<{ code: string }>("/api-tokens/handoff", { token: session, body: { challenge: params.get("challenge"), name: "e2e editor" } });
    await host.uriHandler!.handleUri(Uri.parse(`vscode://synqonix.synqonix/auth?code=${code}&state=${params.get("state")}`));
    return code;
  };
  const tokenNow = () => host.secrets.get("synqonix.token")!;
  const selectProjects = (...keys: string[]) => {
    host.answers = [(items: { label: string; all?: boolean }[]) => (keys.length ? items.filter((i) => keys.some((k) => i.label.startsWith(k))) : items.filter((i) => i.all))];
    return run("synqonix.selectProjects");
  };

  beforeAll(async () => {
    const stamp = Date.now();
    const email = `vsc${stamp}@example.com`;
    await http("/auth/register", { body: { email, name: "Vee Esc", password: "correct horse battery 9" } });
    // Sign-up finishes through the emailed link (caught by Dev-Remail in development).
    const reg = await http<{ accessToken: string }>("/auth/verify-email", { body: { token: await emailedToken(email, "/verify-email"), password: "correct horse battery 9" } });
    session = reg.accessToken;
    apiToken = (await http<{ token: string }>("/api-tokens", { token: session, body: { name: "e2e" } })).token; // for the paste-a-token sign-in
    wsId = (await http<{ id: string }>("/workspaces", { token: session, body: { name: `E2E ${stamp}` } })).id;
    const project = await http<{ id: string }>(`/workspaces/${wsId}/projects`, { token: session, body: { name: "Editor", key: "EDT", template: "SCRUM" } });
    keys = [];
    for (const title of ["Fix the login redirect", "Write release notes"]) {
      keys.push((await http<{ key: string }>(`/workspaces/${wsId}/projects/${project.id}/tasks`, { token: session, body: { title, type: "TASK" } })).key);
    }

    repo = mkdtempSync(join(tmpdir(), "sqx-e2e-"));
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "t@example.com");
    git(repo, "config", "user.name", "T");
    writeFileSync(join(repo, "a.txt"), "a");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "init");

    host.reset();
    host.folders = [repo];
    host.config = { apiUrl: API, webUrl: "http://localhost:3000" };
    const ws = memento();
    const g = memento();
    ctx = {
      subscriptions: [],
      globalState: g,
      workspaceState: ws,
      secrets: { get: async (k: string) => host.secrets.get(k), store: async (k: string, v: string) => void host.secrets.set(k, v), delete: async (k: string) => void host.secrets.delete(k) },
    } as unknown as vscode.ExtensionContext;
    await activate(ctx);
  });

  afterAll(() => {
    for (const d of ctx.subscriptions) d.dispose();
    rmSync(repo, { recursive: true, force: true });
  });

  it("starts the browser sign-in with the editor's scheme and the hash of a secret, never the secret", async () => {
    await run("synqonix.signIn");
    const url = new URL(host.opened.at(-1)!);
    expect(url.origin + url.pathname).toBe("http://localhost:3000/connect/vscode");
    expect(url.searchParams.get("state")).toMatch(/^[a-f0-9]{32}$/);
    expect(url.searchParams.get("challenge")).toMatch(/^[a-f0-9]{64}$/);
    expect(url.searchParams.get("scheme")).toBe("vscode");
  });

  it("ignores a sign-in response that does not match the request", async () => {
    await host.uriHandler!.handleUri(Uri.parse(`vscode://synqonix.synqonix/auth?code=${"a".repeat(30)}&state=${"0".repeat(32)}`));
    expect(host.secrets.size).toBe(0);
    expect(host.messages.some((m) => m.level === "warn" && /did not match/.test(m.text))).toBe(true);
  });

  it("signs in through the one-time code, ending with a token that is not in the link, and picks the only workspace", async () => {
    const code = await signIn();
    expect(tokenNow()).toMatch(/^sqx_/);
    expect(tokenNow()).not.toBe(apiToken);
    expect(host.opened.join(" ")).not.toContain(tokenNow());
    expect(host.messages.some((m) => /Signed in to Synqonix as Vee Esc/.test(m.text))).toBe(true);
    expect((ctx.workspaceState.get("synqonix.workspace") as { id: string }).id).toBe(wsId);
    // The code works once: a replay is refused.
    const challenge = new URL(host.opened.at(-1)!).searchParams.get("challenge");
    expect(challenge).toBeTruthy();
    const replay = await fetch(`${API}/api/v1/auth/extension/exchange`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, verifier: "x".repeat(43) }) });
    expect(replay.status).toBe(400);
    const me = await http<{ name: string }>("/users/me", { token: tokenNow() });
    expect(me.name).toBe("Vee Esc");
  });

  it("asks for a project before showing any tasks", async () => {
    for (const view of ["synqonix.myTasks", "synqonix.sprint", "synqonix.backlog", "synqonix.recent"]) {
      const nodes = await createTrees(await freshState())[view].getChildren();
      expect(String(nodes[0].label), view).toBe("No project selected");
    }
  });

  it("remembers the project choice for this folder only", async () => {
    await selectProjects("EDT");
    expect(await (await freshState()).selection).toMatchObject({ mode: "some", projects: [{ key: "EDT" }] });
    // Another VS Code workspace (its own workspaceState) has no choice yet.
    const other = new State({ ...ctx, workspaceState: memento() } as unknown as vscode.ExtensionContext);
    expect(other.selection).toBeUndefined();
  });

  it("starts a task without touching git: assigns, moves to in progress, sets current task", async () => {
    await run("synqonix.startTask", keys[0]);
    expect(git(repo, "branch", "--show-current")).toBe("main");
    expect(git(repo, "branch", "--list")).not.toContain(keys[0].toLowerCase());
    const t = await http<{ status: { category: string }; assignees: { name: string }[] }>(`/workspaces/${wsId}/tasks/${keys[0]}`, { token: session });
    expect(t.status.category).toBe("IN_PROGRESS");
    expect(t.assignees.map((a) => a.name)).toContain("Vee Esc");
    expect(ctx.workspaceState.get("synqonix.currentTask")).toBe(keys[0]);
    expect(host.statusBars.some((s) => s.visible && s.text.includes(keys[0]))).toBe(true);
  });

  it("creates a branch only when asked, and keeps the current task as it was", async () => {
    const name = `${keys[0].toLowerCase()}-fix-the-login-redirect`;
    host.answers = ["Create a new branch", name];
    await run("synqonix.createBranch", keys[0]);
    expect(git(repo, "branch", "--show-current")).toBe(name);
    expect(ctx.workspaceState.get("synqonix.currentTask")).toBe(keys[0]);
    // Another task on the same branch: starting it does not create or switch anything.
    await run("synqonix.startTask", keys[1]);
    expect(git(repo, "branch", "--show-current")).toBe(name);
    expect(ctx.workspaceState.get("synqonix.currentTask")).toBe(keys[1]);
    await run("synqonix.setCurrentTask", keys[0]);
  });

  it("keeps the current task when the branch changes (it is only set by the developer)", async () => {
    git(repo, "checkout", "-q", "main");
    expect(ctx.workspaceState.get("synqonix.currentTask")).toBe(keys[0]);
  });

  it("shows my tasks in the tree, grouped by status", async () => {
    const tree = createTrees(await freshState())["synqonix.myTasks"];
    const groups = await tree.getChildren();
    expect(groups.map((g) => g.label)).toEqual(["In progress", "To do"]);
    const items = await tree.getChildren(groups[0]);
    expect(items[0].label).toContain(keys[0]);
    expect(String(items[0].description)).toMatch(/^current · /); // the current task stands out
  });

  it("filters and sorts the lists", async () => {
    const s = await freshState();
    await s.setViewOptions({ sort: "key", filter: "release" });
    const tree = createTrees(s)["synqonix.myTasks"];
    const shown: string[] = [];
    for (const g of await tree.getChildren()) shown.push(...(await tree.getChildren(g)).map((n) => String(n.label)));
    expect(shown).toEqual([expect.stringContaining(keys[1])]); // only the task matching "release"
    await s.setViewOptions({ sort: "default", filter: "" });
  });

  it("moves a task, comments, and renders the task panel", async () => {
    host.answers = ["Done"];
    await run("synqonix.transitionTask", keys[0]);
    expect((await http<{ status: { category: string } }>(`/workspaces/${wsId}/tasks/${keys[0]}`, { token: session })).status.category).toBe("DONE");

    host.answers = ["Shipped from the editor"];
    await run("synqonix.commentOnTask", keys[0]);
    await run("synqonix.openTask", keys[0]);
    const html = host.panels.at(-1)!.webview.html;
    expect(html).toContain("Shipped from the editor");
    expect(html).toContain("Content-Security-Policy");
  });

  it("panel messages change the task", async () => {
    const panel = host.panels.at(-1)!;
    await panel.webview.handler!({ type: "priority", value: "URGENT" });
    await new Promise((r) => setTimeout(r, 200));
    expect((await http<{ priority: string }>(`/workspaces/${wsId}/tasks/${keys[0]}`, { token: session })).priority).toBe("URGENT");
  });

  /** The open "new task" form, and what a click in it sends. */
  const form = () => host.panels.filter((p) => p.viewType === "synqonix.createTask" && !p.disposed).at(-1)!;
  const projectId = async (key: string) => (await http<{ id: string; key: string }[]>(`/workspaces/${wsId}/projects`, { token: session })).find((p) => p.key === key)!.id;

  it("creates a task from the form, with the chosen type, priority, assignee and description", async () => {
    await run("synqonix.createTask");
    expect(form().webview.html).toContain("New task");
    await form().webview.handler!({ type: "create", values: { projectId: await projectId("EDT"), title: "Created from VS Code", type: "BUG", priority: "HIGH", assigneeId: "", description: "Some **details**" } });
    expect(form().webview.posted).toContainEqual({ type: "created", key: expect.stringMatching(/^EDT-/) });
    const list = await http<{ items: { key: string; title: string; type: string; priority: string; assignees: unknown[] }[] }>(`/workspaces/${wsId}/tasks?limit=50`, { token: session });
    const t = list.items.find((x) => x.title === "Created from VS Code")!;
    expect(t).toMatchObject({ type: "BUG", priority: "HIGH", assignees: [] }); // unassigned on purpose
    expect((await http<{ description: string }>(`/workspaces/${wsId}/tasks/${t.key}`, { token: session })).description).toBe("Some **details**");
    form().dispose();
  });

  it("assigns the creator by default through the form's people list", async () => {
    await run("synqonix.createTask");
    await form().webview.handler!({ type: "people", projectId: await projectId("EDT") });
    const people = form().webview.posted.find((m) => (m as { type: string }).type === "people") as { meId: string; people: { userId: string }[] };
    expect(people.people.some((p) => p.userId === people.meId)).toBe(true);
    await form().webview.handler!({ type: "create", values: { projectId: await projectId("EDT"), title: "Mine by default", type: "TASK", priority: "MEDIUM", assigneeId: people.meId, description: "" } });
    const list = await http<{ items: { title: string; assignees: { userId: string }[] }[] }>(`/workspaces/${wsId}/tasks?limit=50`, { token: session });
    expect(list.items.find((x) => x.title === "Mine by default")!.assignees[0].userId).toBe(people.meId);
    form().dispose();
  });

  it("creates nothing until Create is pressed, and an invalid form creates nothing", async () => {
    const total = async () => (await http<{ total: number }>(`/workspaces/${wsId}/tasks?limit=1`, { token: session })).total;
    const before = await total();
    await run("synqonix.createTask");
    await form().webview.handler!({ type: "create", values: { projectId: await projectId("EDT"), title: "   ", type: "TASK", priority: "MEDIUM", assigneeId: "", description: "" } });
    expect(form().webview.posted).toContainEqual({ type: "failed", message: "A title is required." });
    // Cancelling with text asks first; declining keeps the form, accepting closes it.
    await form().webview.handler!({ type: "dirty", dirty: true });
    await form().webview.handler!({ type: "cancel", dirty: true });
    expect(form()).toBeTruthy();
    host.buttons = ["Discard"];
    await form().webview.handler!({ type: "cancel", dirty: true });
    expect(host.panels.filter((p) => p.viewType === "synqonix.createTask" && !p.disposed)).toHaveLength(0);
    expect(await total()).toBe(before);
  });

  it("times work: start, switch in one step, status bar ticks, stop", async () => {
    await run("synqonix.toggleTimer", keys[1]);
    expect((await http<{ entry: { taskKey: string } | null }>(`/workspaces/${wsId}/time/timer`, { token: session })).entry?.taskKey).toBe(keys[1]);
    expect(host.statusBars.some((s) => s.visible && s.text.startsWith("$(clock)"))).toBe(true);
    await run("synqonix.toggleTimer", keys[0]); // another task: switches, no error
    expect((await http<{ entry: { taskKey: string } | null }>(`/workspaces/${wsId}/time/timer`, { token: session })).entry?.taskKey).toBe(keys[0]);
    await run("synqonix.stopTimer");
    expect((await http<{ entry: unknown }>(`/workspaces/${wsId}/time/timer`, { token: session })).entry).toBeNull();
    expect(host.statusBars.some((s) => s.visible && s.text.startsWith("$(clock)"))).toBe(false);
  });

  it("logs time with a start time typed in, and edits an entry's start time", async () => {
    host.answers = ["30m", "Yesterday's review", (items: { enter: boolean }[]) => items.find((i) => i.enter), "yesterday 10:00"];
    await run("synqonix.logTime", keys[0]);
    const mine = () => http<{ id: string; taskKey: string; startedAt: string; minutes: number; note: string }[]>(`/workspaces/${wsId}/time/mine?from=${new Date(Date.now() - 5 * 86_400_000).toISOString()}`, { token: session });
    const made = (await mine()).find((e) => e.note === "Yesterday's review")!;
    const expected = new Date(); expected.setDate(expected.getDate() - 1); expected.setHours(10, 0, 0, 0);
    expect(new Date(made.startedAt).getTime()).toBe(expected.getTime());
    expect(made.minutes).toBe(30);
    // Editing: keep the start time (nothing else moves), then change it.
    const { TimeEntryItem } = await import("../src/ui/time-tree");
    host.answers = ["45m", "Longer review", (items: { enter: boolean }[]) => items.find((i) => !i.enter)];
    await run("synqonix.editTime", new TimeEntryItem({ ...made, taskTitle: "", userId: "", userName: "", taskId: "", endedAt: null, running: false } as never));
    let edited = (await mine()).find((e) => e.id === made.id)!;
    expect(edited).toMatchObject({ minutes: 45, note: "Longer review" });
    expect(new Date(edited.startedAt).getTime()).toBe(expected.getTime());
    host.answers = ["45m", "Longer review", (items: { enter: boolean }[]) => items.find((i) => i.enter), "yesterday 11:15"];
    await run("synqonix.editTime", new TimeEntryItem({ ...edited, taskTitle: "", userId: "", userName: "", taskId: "", endedAt: null, running: false } as never));
    edited = (await mine()).find((e) => e.id === made.id)!;
    expect(new Date(edited.startedAt).getHours()).toBe(11);
    // A time in the future is refused by the prompt itself, and cancelling the start creates nothing.
    const before = (await mine()).length;
    host.answers = ["10m", "", undefined];
    await run("synqonix.logTime", keys[0]);
    expect((await mine()).length).toBe(before);
  });

  it("logs time by hand and lists it in My time, following the project choice", async () => {
    host.answers = ["1h 15m", "Pairing on the redirect", (items: unknown[]) => items[0]]; // "Just finished"
    await run("synqonix.logTime", keys[0]);
    const entries = await http<{ taskKey: string; minutes: number; note: string }[]>(`/workspaces/${wsId}/time/mine`, { token: session });
    expect(entries.find((e) => e.note === "Pairing on the redirect")).toMatchObject({ taskKey: keys[0], minutes: 75 });
    const { TimeTree } = await import("../src/ui/time-tree");
    const nodes = await new TimeTree(await freshState()).getChildren();
    expect(String(nodes[0].label)).toMatch(/^This week: /);
    expect(nodes.some((n) => n.label === "Today")).toBe(true);
    // Choosing a project the entries do not belong to hides them; "all projects" shows everything again.
    const other = await http<{ id: string }>(`/workspaces/${wsId}/projects`, { token: session, body: { name: "Other", key: "OTH", template: "SCRUM" } });
    await selectProjects("OTH");
    expect(String((await new TimeTree(await freshState()).getChildren())[1].label)).toBe("No time logged yet");
    await selectProjects();
    expect((await new TimeTree(await freshState()).getChildren()).some((n) => n.label === "Today")).toBe(true);
    await selectProjects("EDT");
    expect(other.id).toBeTruthy();
  });

  it("asks which project a new task is for when several are chosen, and each list shows only the chosen projects", async () => {
    await http(`/workspaces/${wsId}/projects/${(await http<{ id: string; key: string }[]>(`/workspaces/${wsId}/projects`, { token: session })).find((p) => p.key === "OTH")!.id}/tasks`, { token: session, body: { title: "Other project task", type: "TASK" } });
    await selectProjects("EDT", "OTH");
    await run("synqonix.createTask");
    expect(form().webview.html).toContain("OTH · Other"); // several projects chosen: the form asks which
    await form().webview.handler!({ type: "create", values: { projectId: await projectId("OTH"), title: "Made in OTH", type: "TASK", priority: "MEDIUM", assigneeId: "", description: "" } });
    form().dispose();
    const list = await http<{ items: { key: string; title: string }[] }>(`/workspaces/${wsId}/tasks?limit=50`, { token: session });
    expect(list.items.find((t) => t.title === "Made in OTH")?.key).toMatch(/^OTH-/);
    const s = await freshState();
    const recent = await s.service.recent(wsId, { mode: "some", projects: [{ id: "none", key: "ZZZ", name: "none" }] });
    expect(recent).toEqual([]); // hidden or unknown projects never leak in
    const mine = await s.service.myTasks(wsId, { mode: "some", projects: [(await s.service.projects(wsId)).find((p) => p.key === "OTH")!] });
    expect(mine.items.every((t) => t.projectKey === "OTH")).toBe(true);
    await selectProjects("EDT");
  });

  it("reads the inbox with the personal token", async () => {
    const service = (await freshState()).service;
    expect(Array.isArray(await service.unreadNotifications(wsId, { mode: "some", projects: [] }))).toBe(true);
    expect(Array.isArray(await service.inbox(wsId))).toBe(true);
    expect(typeof (await service.unreadCount(wsId))).toBe("number");
    await service.markAllRead(wsId);
  });

  it("follows a timer started elsewhere (the web app) without a refresh", async () => {
    await run("synqonix.stopTimer");
    const clockShown = () => host.statusBars.some((s) => s.visible && s.text.startsWith("$(clock)"));
    expect(clockShown()).toBe(false);
    // Started with the signed-in web session, not through the extension.
    await http(`/workspaces/${wsId}/time/timer/start`, { token: session, body: { taskRef: keys[1] } });
    for (let i = 0; i < 100 && !clockShown(); i++) await new Promise((r) => setTimeout(r, 100));
    expect(clockShown()).toBe(true);
    await http(`/workspaces/${wsId}/time/timer/stop`, { token: session, body: {} });
    for (let i = 0; i < 100 && clockShown(); i++) await new Promise((r) => setTimeout(r, 100));
    expect(clockShown()).toBe(false);
  });

  it("keeps showing cached tasks when the server is unreachable", async () => {
    const online = createTrees(await freshState())["synqonix.myTasks"];
    await online.getChildren(); // fill the cache while online
    // A server that cannot be reached, with the token issued for that address (a token is never sent elsewhere).
    const real = host.secrets.get("synqonix.tokenOrigin");
    try {
      host.config = { apiUrl: "http://127.0.0.1:9", webUrl: "http://localhost:3000" };
      host.secrets.set("synqonix.tokenOrigin", "http://127.0.0.1:9");
      const nodes = await createTrees(await freshState())["synqonix.myTasks"].getChildren();
      expect(String(nodes[0].label)).toMatch(/^Offline — showing data from/);
      expect(nodes.length).toBeGreaterThan(1);
    } finally {
      host.config = { apiUrl: API, webUrl: "http://localhost:3000" };
      if (real) host.secrets.set("synqonix.tokenOrigin", real);
    }
  });

  it("reads the backlog, recent tasks and search results in the shape the extension expects", async () => {
    const { service } = await freshState();
    const project = (await service.projects(wsId)).find((p) => p.key === "EDT")!;
    // Its own task, so what earlier tests did to the others does not matter.
    const probe = (await http<{ key: string }>(`/workspaces/${wsId}/projects/${project.id}/tasks`, { token: session, body: { title: "Zebra crossing probe", type: "TASK" } })).key;
    const backlog = await service.backlog(wsId, project.id);
    expect(Array.isArray(backlog.sprints)).toBe(true);
    expect([...backlog.backlog.tasks, ...backlog.sprints.flatMap((x) => x.tasks)].map((t) => t.key)).toContain(probe);
    await http(`/workspaces/${wsId}/tasks/${probe}/viewed`, { method: "POST", token: session }); // the web app records views
    const sel = { mode: "some" as const, projects: [{ id: project.id, key: project.key, name: project.name }] };
    expect((await service.recent(wsId, sel)).map((t) => t.key)).toContain(probe);
    expect((await service.search(wsId, "zebra", sel)).map((h) => h.key)).toContain(probe);
    expect((await service.search(wsId, "zebra", { mode: "some", projects: [{ id: "x", key: "OTH", name: "o" }] })).map((h) => h.key)).not.toContain(probe);
    expect(await service.search(wsId, "   ", sel)).toEqual([]);
  });

  it("does not send the token to another address than the one it was issued for", async () => {
    const other = await freshState();
    host.config = { apiUrl: "http://127.0.0.1:9", webUrl: "http://localhost:3000" };
    try {
      expect(other.apiToken).toBeUndefined();
      expect(other.signedIn).toBe(false);
    } finally {
      host.config = { apiUrl: API, webUrl: "http://localhost:3000" };
    }
  });

  it("a revoked token signs the user out with a prompt", async () => {
    const id = (await http<{ id: string; prefix: string }[]>("/api-tokens", { token: session })).find((t) => tokenNow().startsWith(t.prefix))!.id;
    await http(`/api-tokens/${id}`, { method: "DELETE", token: session });
    host.buttons = [];
    await run("synqonix.refresh");
    await run("synqonix.createTask").catch(() => undefined);
    expect(host.secrets.has("synqonix.token")).toBe(false);
    expect(host.messages.some((m) => /no longer valid/.test(m.text))).toBe(true);
  });

  it("signing out revokes the token on the server", async () => {
    host.secrets.clear();
    host.answers = [apiToken];
    await run("synqonix.signInWithToken");
    expect(tokenNow()).toBe(apiToken);
    await http("/users/me", { token: apiToken });
    await run("synqonix.signOut");
    expect(host.secrets.has("synqonix.token")).toBe(false);
    await expect(http("/users/me", { token: apiToken })).rejects.toThrow(/401/);
    expect(host.messages.some((m) => /token was revoked/.test(m.text))).toBe(true);
  });

  it("hears task changes live over the API token", async () => {
    const { io } = await import("socket.io-client");
    const { LiveConnection } = await import("../src/core/live");
    const project = (await http<{ id: string }[]>(`/workspaces/${wsId}/projects`, { token: session }))[0];
    const heard: string[] = [];
    let connected!: () => void;
    const ready = new Promise<void>((r) => (connected = r));
    const live = new LiveConnection((url, token) => io(url, { auth: { token }, transports: ["websocket"], reconnection: false }), {
      onNotification: () => undefined,
      onTask: (e) => heard.push(`${e.type} ${e.taskKey}`),
      onStatus: (c) => c && connected(),
    });
    const token = (await http<{ token: string }>("/api-tokens", { token: session, body: { name: "live" } })).token; // the shared one was revoked above
    live.watchProjects([project.id]);
    live.connect(API, token);
    await ready;
    await new Promise((r) => setTimeout(r, 200)); // let the subscription land
    const task = await http<{ key: string }>(`/workspaces/${wsId}/projects/${project.id}/tasks`, { token: session, body: { title: "Live one", type: "TASK" } });
    for (let i = 0; i < 50 && !heard.includes(`created ${task.key}`); i++) await new Promise((r) => setTimeout(r, 100));
    live.disconnect();
    expect(heard).toContain(`created ${task.key}`);
  });
});
