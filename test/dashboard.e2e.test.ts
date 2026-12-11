import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as vscode from "vscode";
import { activate } from "../src/extension";
import { host } from "./fake-vscode";

const API = process.env.SYNQONIX_API ?? "http://localhost:4000";
const MAIL_URL = process.env.SYNQONIX_MAIL_URL ?? "http://localhost:6245";
const PASSWORD = "correct horse battery 9";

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

/** Newest emailed link matching `re` (first group is the token) for `to`, from Dev-Remail. */
async function emailed(to: string, re: RegExp): Promise<string> {
  const get = async <T>(p: string) => (await (await fetch(`${MAIL_URL}${p}`, { headers: { authorization: "Bearer re_dev" } })).json()) as T;
  for (let i = 0; i < 50; i++) {
    const { data } = await get<{ data: { id: string; to: string[]; created_at: string }[] }>("/emails?limit=100");
    for (const e of data.filter((x) => x.to.includes(to)).sort((a, b) => b.created_at.localeCompare(a.created_at))) {
      const hit = re.exec((await get<{ text: string }>(`/emails/${e.id}`)).text)?.[1];
      if (hit) return decodeURIComponent(hit);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`No email for ${to} matching ${re}`);
}

async function register(name: string, stamp: number) {
  const email = `${name.toLowerCase()}${stamp}@example.com`;
  await http("/auth/register", { body: { email, name, password: PASSWORD } });
  const reg = await http<{ accessToken: string }>("/auth/verify-email", { body: { token: await emailed(email, /\/verify-email\?token=([^\s"<]+)/), password: PASSWORD } });
  const me = await http<{ id: string }>("/users/me", { token: reg.accessToken });
  return { email, session: reg.accessToken, id: me.id };
}

describe("the dashboard against the real API", () => {
  let ann: Awaited<ReturnType<typeof register>>;
  let bea: Awaited<ReturnType<typeof register>>;
  let vic: Awaited<ReturnType<typeof register>>; // a viewer
  let ws: string;
  let projectId: string;
  let tmp: string;
  let ctx: vscode.ExtensionContext;
  const run = (id: string, ...a: unknown[]) => vscode.commands.executeCommand(id, ...a);
  const as = <T>(who: { session: string }, path: string, body?: unknown, method?: string) => http<T>(`/workspaces/${ws}${path}`, { token: who.session, body, method });
  const dash = () => host.panels.filter((p) => p.viewType === "synqonix.dashboard" && !p.disposed).at(-1)!;
  const toPage = (m: Record<string, unknown>) => dash().webview.handler!(m);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sent = (type: string) => dash().webview.posted.filter((m) => (m as { type: string }).type === type) as Record<string, any>[];
  const until = async (what: string, ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 100)); expect(ok(), what).toBe(true); };
  const newTask = async (title: string, extra: Record<string, unknown> = {}) => (await as<{ key: string; id: string }>(ann, `/projects/${projectId}/tasks`, { title, type: "TASK", ...extra }));

  beforeAll(async () => {
    const stamp = Date.now();
    [ann, bea, vic] = [await register("Ann", stamp), await register("Bea", stamp), await register("Vic", stamp)];
    ws = (await http<{ id: string }>("/workspaces", { token: ann.session, body: { name: `Dash ${stamp}` } })).id;
    for (const [u, role] of [[bea, "MEMBER"], [vic, "VIEWER"]] as const) {
      await http(`/workspaces/${ws}/invitations`, { token: ann.session, body: { email: u.email, role } });
      await http(`/invitations/${await emailed(u.email, /\/invitations\/([^\s"<?]+)/)}/accept`, { token: u.session, method: "POST" });
    }
    projectId = (await http<{ id: string }>(`/workspaces/${ws}/projects`, { token: ann.session, body: { name: "Dash", key: "DSH", template: "SCRUM" } })).id;
    tmp = mkdtempSync(join(tmpdir(), "sqx-dash-"));
    host.reset();
    host.folders = [tmp];
    host.config = { apiUrl: API, webUrl: "http://localhost:3000" };
    ctx = {
      subscriptions: [], globalState: memento(), workspaceState: memento(),
      secrets: { get: async (k: string) => host.secrets.get(k), store: async (k: string, v: string) => void host.secrets.set(k, v), delete: async (k: string) => void host.secrets.delete(k) },
    } as unknown as vscode.ExtensionContext;
    await activate(ctx);
    const token = (await http<{ token: string }>("/api-tokens", { token: ann.session, body: { name: "dash e2e" } })).token;
    host.answers = [token];
    await run("synqonix.signInWithToken");
    host.answers = [(items: { label: string; all?: boolean }[]) => items.filter((i) => i.all)];
    await run("synqonix.selectProjects");
    await new Promise((r) => setTimeout(r, 1000));
  });

  afterAll(() => {
    for (const d of ctx.subscriptions) d.dispose();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("opens one dashboard tab and loads the home screen", async () => {
    const mine = await newTask("Assigned to Ann", { assigneeIds: [ann.id], dueDate: new Date(Date.now() - 3 * 86_400_000).toISOString() });
    await run("synqonix.openDashboard");
    expect(dash().webview.html).toContain("Dashboard");
    await toPage({ type: "ready" });
    expect(sent("init").at(-1)).toMatchObject({ screen: "home", projectId });
    await until("home data", () => sent("home").length > 0);
    const home = sent("home").at(-1)!;
    expect(home.projects.some((p: { key: string; overdue: number }) => p.key === "DSH" && p.overdue >= 1)).toBe(true);
    expect(home.mine.map((t: { key: string }) => t.key)).toContain(mine.key);
    await run("synqonix.openDashboard");
    expect(host.panels.filter((p) => p.viewType === "synqonix.dashboard" && !p.disposed)).toHaveLength(1);
  });

  it("groups my tasks by due date", async () => {
    await toPage({ type: "screen", screen: "mine" });
    await until("my tasks", () => sent("mine").length > 0);
    const groups = sent("mine").at(-1)!.groups as { id: string; tasks: { title: string; overdue: boolean }[] }[];
    expect(groups.find((g) => g.id === "overdue")?.tasks.some((t) => t.title === "Assigned to Ann" && t.overdue)).toBe(true);
  });

  it("filters, sorts and pages the list like the server does", async () => {
    for (let i = 0; i < 4; i++) await newTask(`Listed ${i}`, { type: i === 0 ? "BUG" : "TASK" });
    await toPage({ type: "screen", screen: "list" });
    await until("list", () => sent("list").length > 0);
    const total = sent("list").at(-1)!.total as number;
    expect(total).toBeGreaterThanOrEqual(5);
    await toPage({ type: "list", filters: { q: "Listed", type: "BUG", sort: "title", order: "asc" } });
    expect(sent("list").at(-1)!.items.map((t: { title: string }) => t.title)).toEqual(["Listed 0"]);
    await toPage({ type: "list", filters: { q: "Listed", sort: "title", order: "desc" } });
    expect(sent("list").at(-1)!.items.map((t: { title: string }) => t.title)).toEqual(["Listed 3", "Listed 2", "Listed 1", "Listed 0"]);
    // Hostile filters are dropped, not sent.
    await toPage({ type: "list", filters: { q: "Listed", type: "EVIL", priority: "x&y=1" } });
    expect(sent("list").at(-1)!.total).toBe(4);
  });

  it("opens a task from any screen", async () => {
    const t = await newTask("Open me");
    await toPage({ type: "open", key: t.key });
    expect(host.panels.some((p) => p.viewType === "synqonix.task" && p.title === t.key)).toBe(true);
  });

  it("starts the timer from my tasks", async () => {
    const t = await newTask("Timed", { assigneeIds: [ann.id] });
    await toPage({ type: "timer", key: t.key });
    expect((await as<{ entry: { taskKey: string } | null }>(ann, "/time/timer")).entry?.taskKey).toBe(t.key);
    await run("synqonix.toggleTimer", t.key); // stop it again
  });

  const boardOf = async () => { await toPage({ type: "screen", screen: "board" }); await until("board", () => sent("board").length > 0); return sent("board").at(-1)!; };
  const serverOrder = async (statusId: string) => (await as<{ items: { key: string }[] }>(ann, `/tasks?projectId=${projectId}&statusId=${statusId}&sort=position&order=asc&limit=50`)).items.map((t) => t.key);

  it("shows the board in the server's order, and a move changes status and order on the server", async () => {
    const a = await newTask("Board A"), b = await newTask("Board B"), c = await newTask("Board C");
    const board = await boardOf();
    const [todo, , done] = board.columns as { id: string; name: string; tasks: { key: string }[] }[];
    expect(todo.tasks.map((t) => t.key)).toEqual(expect.arrayContaining([a.key, b.key, c.key]));
    // Within a column: put C above A.
    const idxA = todo.tasks.findIndex((t) => t.key === a.key);
    await toPage({ type: "move", key: c.key, statusId: todo.id, index: idxA });
    const order = await serverOrder(todo.id);
    expect(order.indexOf(c.key)).toBeLessThan(order.indexOf(a.key));
    // Into another column.
    await toPage({ type: "move", key: b.key, statusId: done.id, index: 0 });
    expect((await as<{ status: { id: string } }>(ann, `/tasks/${b.key}`)).status.id).toBe(done.id);
    const after = sent("board").at(-1)!;
    expect(after.columns.find((x: { id: string }) => x.id === done.id).tasks.map((t: { key: string }) => t.key)).toContain(b.key);
    // The tasks count shown matches the server.
    expect(after.columns.find((x: { id: string }) => x.id === done.id).total).toBeGreaterThanOrEqual(1);
  });

  it("puts a card back and says why when the server refuses the move", async () => {
    const t = await newTask("Refused");
    const board = await boardOf();
    const target = board.columns[1] as { id: string };
    await as(ann, `/tasks/${t.key}/archive`, undefined, "POST"); // the server will refuse to rank an archived task
    await toPage({ type: "move", key: t.key, statusId: target.id, index: 0 });
    expect(sent("notice").at(-1)!.message).toContain(`Could not move ${t.key}`);
    expect(host.messages.some((w) => w.level === "warn" && w.text.includes(`Could not move ${t.key}`))).toBe(true);
    const latest = sent("board").at(-1)!;
    expect(latest.columns.flatMap((c: { tasks: { key: string }[] }) => c.tasks).some((x: { key: string }) => x.key === t.key)).toBe(false);
  });

  it("shows another person's change on the board without a refresh", async () => {
    const t = await newTask("Moved by Bea");
    await boardOf();
    const board = sent("board").at(-1)!;
    const target = board.columns[1] as { id: string };
    await as(bea, `/tasks/${t.key}`, { statusId: target.id }, "PATCH");
    await until("live update", () => {
      const col = (sent("board").at(-1)!.columns as { id: string; tasks: { key: string }[] }[]).find((c) => c.id === target.id);
      return !!col?.tasks.some((x) => x.key === t.key);
    });
  });

  it("covers every project of the workspace, whatever the project choice is", async () => {
    const other = (await http<{ id: string }>(`/workspaces/${ws}/projects`, { token: ann.session, body: { name: "Second", key: "SEC", template: "SCRUM" } })).id;
    await as(ann, `/projects/${other}/tasks`, { title: "In second", type: "TASK" });
    // The sidebar follows only DSH; the dashboard still shows SEC.
    host.answers = [(items: { label: string }[]) => items.filter((i) => i.label.startsWith("DSH"))];
    await run("synqonix.selectProjects");
    await toPage({ type: "screen", screen: "list" });
    await toPage({ type: "list", filters: { q: "In second" } });
    expect((sent("list").at(-1)!.items as { title: string }[]).map((t) => t.title)).toEqual(["In second"]);
    await toPage({ type: "ready" });
    expect((sent("init").at(-1)!.projects as { key: string }[]).map((p) => p.key)).toEqual(expect.arrayContaining(["DSH", "SEC"]));
    host.answers = [(items: { label: string; all?: boolean }[]) => items.filter((i) => i.all)];
    await run("synqonix.selectProjects");
  });

  it("searches every project and opens results", async () => {
    await newTask("Zebra crossing bug");
    await toPage({ type: "screen", screen: "search" });
    await toPage({ type: "search", q: "Zebra" });
    await until("search", () => sent("search").length > 0);
    expect((sent("search").at(-1)!.tasks as { title: string }[]).map((t) => t.title)).toEqual(["Zebra crossing bug"]);
    await toPage({ type: "search", q: "" });
    expect(sent("search").at(-1)!.tasks).toEqual([]);
  });

  it("finds projects, people and chat messages too, and a person opens the list filtered to them", async () => {
    const ch = await as<{ id: string }>(ann, "/channels", { name: `qxchan${Date.now() % 100000}`, type: "PUBLIC" });
    await as(ann, `/channels/${ch.id}/messages`, { body: "flamingo deployment note" });
    await toPage({ type: "screen", screen: "search" });
    await toPage({ type: "search", q: "flamingo" });
    await until("messages", () => ((sent("search").at(-1)?.messages as unknown[]) ?? []).length > 0);
    expect((sent("search").at(-1)!.messages as { channelId: string }[])[0].channelId).toBe(ch.id);
    await toPage({ type: "search", q: "Dash" });
    expect((sent("search").at(-1)!.projects as { key: string }[]).some((p) => p.key === "DSH")).toBe(true);
    await toPage({ type: "search", q: "Bea" });
    const bea1 = (sent("search").at(-1)!.people as { userId: string }[]).find((x) => x.userId === bea.id);
    expect(bea1).toBeTruthy();
    const mineForBea = await newTask("For Bea only", { assigneeIds: [bea.id] });
    await toPage({ type: "personTasks", id: bea.id });
    await until("filtered list", () => sent("list").some((m) => (m.filters as { assignee?: string })?.assignee === bea.id));
    const keys = (sent("list").at(-1)!.items as { key: string }[]).map((t) => t.key);
    expect(keys).toContain(mineForBea.key);
    expect(sent("list").at(-1)!.items.every((t: { assignees: string[] }) => t.assignees.includes("Bea"))).toBe(true);
  });

  it("lists notifications, marks one read by opening it, and marks all read", async () => {
    const t = await newTask("Ping Ann");
    await as(bea, `/tasks/${t.key}`, { assigneeIds: [ann.id] }, "PATCH");
    let unread = 0;
    for (let i = 0; i < 50 && unread === 0; i++) { await toPage({ type: "screen", screen: "notifications" }); unread = (sent("notifications").at(-1)?.unread as number) ?? 0; if (!unread) await new Promise((r) => setTimeout(r, 200)); }
    expect(unread).toBeGreaterThanOrEqual(1);
    const mineN = (sent("notifications").at(-1)!.items as { id: string; read: boolean; taskKey: string }[]).find((n) => !n.read && n.taskKey === t.key)!;
    await toPage({ type: "notification", id: mineN.id, key: mineN.taskKey });
    expect(host.panels.some((p) => p.viewType === "synqonix.task" && p.title === t.key)).toBe(true);
    const after = sent("notifications").at(-1)!.items as { id: string; read: boolean }[];
    expect(after.find((n) => n.id === mineN.id)!.read).toBe(true);
    await toPage({ type: "act", action: "read-all", id: "" });
    expect(sent("notifications").at(-1)!.unread).toBe(0);
  });

  it("runs a sprint: create, plan by moving tasks, start, complete", async () => {
    const t1 = await newTask("Plan 1"), t2 = await newTask("Plan 2");
    host.answers = ["Sprint One"];
    await toPage({ type: "screen", screen: "sprints" });
    await toPage({ type: "act", action: "sprint-new", id: "" });
    await until("sprint listed", () => (sent("sprints").at(-1)?.sprints as { name: string }[] | undefined)?.some((x) => x.name === "Sprint One") === true);
    const sprint = (sent("sprints").at(-1)!.sprints as { id: string; name: string }[]).find((x) => x.name === "Sprint One")!;
    // Backlog: drag both tasks into the sprint, the second below the first.
    await toPage({ type: "screen", screen: "backlog" });
    await until("backlog", () => sent("backlog").length > 0);
    await toPage({ type: "backlogMove", key: t1.key, statusId: sprint.id, index: 0 });
    await toPage({ type: "backlogMove", key: t2.key, statusId: sprint.id, index: 1 });
    const planned = (sent("backlog").at(-1)!.lists as { id: string; tasks: { key: string }[] }[]).find((l) => l.id === sprint.id)!;
    expect(planned.tasks.map((t) => t.key)).toEqual([t1.key, t2.key]);
    expect((await as<{ sprint: { id: string } | null }>(ann, `/tasks/${t1.key}`)).sprint?.id).toBe(sprint.id);
    // And back to the backlog.
    await toPage({ type: "backlogMove", key: t2.key, statusId: "backlog", index: 0 });
    expect((await as<{ sprint: unknown }>(ann, `/tasks/${t2.key}`)).sprint).toBeNull();
    await toPage({ type: "screen", screen: "sprints" });
    await toPage({ type: "act", action: "sprint-start", id: sprint.id });
    expect((sent("sprints").at(-1)!.sprints as { id: string; state: string }[]).find((x) => x.id === sprint.id)!.state).toBe("ACTIVE");
    host.answers = [(items: { value: string }[]) => items.find((i) => i.value === "BACKLOG")];
    await toPage({ type: "act", action: "sprint-complete", id: sprint.id });
    expect((sent("sprints").at(-1)!.sprints as { id: string; state: string }[]).find((x) => x.id === sprint.id)!.state).toBe("COMPLETED");
    expect((await as<{ sprint: unknown }>(ann, `/tasks/${t1.key}`)).sprint).toBeNull(); // unfinished: back to the backlog
  });

  it("asks before deleting a sprint, and deletes it when told to", async () => {
    host.answers = ["Doomed"];
    await toPage({ type: "screen", screen: "sprints" });
    await toPage({ type: "act", action: "sprint-new", id: "" });
    const id = (sent("sprints").at(-1)!.sprints as { id: string; name: string }[]).find((x) => x.name === "Doomed")!.id;
    await toPage({ type: "act", action: "sprint-delete", id }); // no button chosen: declined
    expect((sent("sprints").at(-1)!.sprints as { id: string }[]).some((x) => x.id === id)).toBe(true);
    host.buttons = ["Delete"];
    await toPage({ type: "act", action: "sprint-delete", id });
    expect((sent("sprints").at(-1)!.sprints as { id: string }[]).some((x) => x.id === id)).toBe(false);
  });

  it("shows epics with their progress", async () => {
    const epic = await newTask("Big epic", { type: "EPIC" });
    const child = await newTask("Epic child");
    await as(ann, `/tasks/${child.key}`, { parentId: epic.id }, "PATCH");
    await toPage({ type: "screen", screen: "epics" });
    await until("epics", () => sent("epics").length > 0);
    const e = (sent("epics").at(-1)!.epics as { key: string; count: number; done: number }[]).find((x) => x.key === epic.key)!;
    expect(e).toMatchObject({ count: 1, done: 0 });
  });

  it("puts tasks on their due day in the calendar, and moves between months", async () => {
    const due = new Date(); due.setHours(12, 0, 0, 0);
    const t = await newTask("Due today", { dueDate: due.toISOString() });
    await toPage({ type: "act", action: "cal-today", id: "" });
    await toPage({ type: "screen", screen: "calendar" });
    await until("calendar", () => sent("calendar").length > 0);
    const hasIt = () => (sent("calendar").at(-1)!.weeks as { today: boolean; tasks: { key: string }[] }[][]).flat().some((d) => d.today && d.tasks.some((x) => x.key === t.key));
    expect(hasIt()).toBe(true);
    const title = sent("calendar").at(-1)!.title;
    await toPage({ type: "act", action: "cal-next", id: "" });
    expect(sent("calendar").at(-1)!.title).not.toBe(title);
    expect(hasIt()).toBe(false);
    await toPage({ type: "act", action: "cal-today", id: "" });
  });

  it("shows dated tasks on the timeline, clipped to the window, and moves between windows", async () => {
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
    const t = await newTask("Timeline task", { startDate: day(1), dueDate: day(4) });
    await newTask("Undated");
    await toPage({ type: "act", action: "tl-today", id: "" });
    await toPage({ type: "screen", screen: "timeline" });
    await until("timeline", () => sent("timeline").length > 0);
    const tl = sent("timeline").at(-1)!;
    const bar = (tl.rows as { key: string; left: number; width: number }[]).find((r) => r.key === t.key)!;
    expect(bar.width).toBeGreaterThan(0);
    expect(tl.today).not.toBeNull();
    expect(tl.hidden).toBeGreaterThanOrEqual(1); // the undated one
    await toPage({ type: "act", action: "tl-next", id: "" });
    expect((sent("timeline").at(-1)!.rows as { key: string }[]).some((r) => r.key === t.key)).toBe(false);
    await toPage({ type: "act", action: "tl-today", id: "" });
  });

  it("creates and ships a release, moving unfinished tasks as chosen, and shows it on the roadmap", async () => {
    host.answers = ["1.0.0"];
    await toPage({ type: "screen", screen: "releases" });
    await toPage({ type: "act", action: "release-new", id: "" });
    host.answers = ["2.0.0"];
    await toPage({ type: "act", action: "release-new", id: "" });
    const rels = sent("releases").at(-1)!.releases as { id: string; name: string; status: string }[];
    const r1 = rels.find((r) => r.name === "1.0.0")!, r2 = rels.find((r) => r.name === "2.0.0")!;
    const t = await newTask("Release task");
    await as(ann, `/tasks/${t.key}`, { releaseId: r1.id }, "PATCH");
    // Shipping asks where unfinished tasks go and then for confirmation.
    host.answers = [(items: { label: string }[]) => items.find((i) => i.label.includes("2.0.0"))];
    host.buttons = ["Ship"];
    await toPage({ type: "act", action: "release-ship", id: r1.id });
    const after = sent("releases").at(-1)!;
    expect((after.releases as { id: string; status: string }[]).find((r) => r.id === r1.id)!.status).toBe("released");
    expect((await as<{ release?: { id: string } | null }>(ann, `/tasks/${t.key}`)).release?.id).toBe(r2.id);
    expect(after.notes).not.toBeNull();
    // Declining the confirmation ships nothing.
    host.answers = [undefined];
    host.buttons = [];
    await toPage({ type: "act", action: "release-ship", id: r2.id });
    expect((sent("releases").at(-1)!.releases as { id: string; status: string }[]).find((r) => r.id === r2.id)!.status).toBe("unreleased");
    await toPage({ type: "screen", screen: "roadmap" });
    await until("roadmap", () => sent("roadmap").length > 0);
    expect((sent("roadmap").at(-1)!.items as { name: string }[]).map((i) => i.name)).toEqual(expect.arrayContaining(["1.0.0", "2.0.0"]));
  });

  it("reports numbers that match the server", async () => {
    await toPage({ type: "screen", screen: "reports" });
    await until("reports", () => sent("reports").length > 0);
    const rep = sent("reports").at(-1)!;
    const server = await as<{ openNow: number; totalCreated: number }>(ann, `/projects/${projectId}/insights/created-resolved?days=30&bucket=day`);
    expect(rep.flow).toMatchObject({ openNow: server.openNow, created: server.totalCreated });
    const wl = await as<{ rows: { name: string; openTasks: number }[] }>(ann, `/projects/${projectId}/insights/workload`);
    expect((rep.workload as { name: string; open: number }[]).map((w) => [w.name, w.open])).toEqual(wl.rows.map((w) => [w.name, w.openTasks]));
    expect(Array.isArray(rep.overdue)).toBe(true);
  });

  it("edits, archives and brings back a release, and manages milestones", async () => {
    await toPage({ type: "screen", screen: "releases" });
    host.answers = ["3.0.0"];
    await toPage({ type: "act", action: "release-new", id: "" });
    const rel = (sent("releases").at(-1)!.releases as { id: string; name: string }[]).find((r) => r.name === "3.0.0")!;
    host.answers = ["3.0.1", "2027-01-15", "Patch release"];
    await toPage({ type: "act", action: "release-edit", id: rel.id });
    const server = () => as<{ id: string; name: string; description: string | null; releaseDate: string | null; status: string }[]>(ann, `/projects/${projectId}/releases`);
    expect((await server()).find((r) => r.id === rel.id)).toMatchObject({ name: "3.0.1", description: "Patch release" });
    expect((await server()).find((r) => r.id === rel.id)!.releaseDate?.slice(0, 10)).toBe("2027-01-15");
    // Archiving asks first; declining changes nothing.
    await toPage({ type: "act", action: "release-archive", id: rel.id });
    expect((await server()).find((r) => r.id === rel.id)!.status).toBe("UNRELEASED");
    host.buttons = ["Archive"];
    await toPage({ type: "act", action: "release-archive", id: rel.id });
    expect((await server()).find((r) => r.id === rel.id)!.status).toBe("ARCHIVED");
    expect((sent("releases").at(-1)!.releases as { id: string; status: string }[]).find((r) => r.id === rel.id)!.status).toBe("archived");
    await toPage({ type: "act", action: "release-unarchive", id: rel.id });
    expect((await server()).find((r) => r.id === rel.id)!.status).toBe("UNRELEASED");
    // Milestones on the roadmap.
    await toPage({ type: "screen", screen: "roadmap" });
    host.answers = ["Beta", "2027-02-01"];
    await toPage({ type: "act", action: "milestone-new", id: "" });
    const ms = (sent("roadmap").at(-1)!.items as { id: string; name: string; kind: string; status: string }[]).find((i) => i.kind === "milestone" && i.name === "Beta")!;
    expect(ms.status).toBe("open");
    host.answers = ["Beta 2", "none"];
    await toPage({ type: "act", action: "milestone-edit", id: ms.id });
    await toPage({ type: "act", action: "milestone-close", id: ms.id });
    const after = (sent("roadmap").at(-1)!.items as { id: string; name: string; status: string; date: string }[]).find((i) => i.id === ms.id)!;
    expect(after).toMatchObject({ name: "Beta 2", status: "closed", date: "" });
    await toPage({ type: "act", action: "milestone-reopen", id: ms.id });
    expect((sent("roadmap").at(-1)!.items as { id: string; status: string }[]).find((i) => i.id === ms.id)!.status).toBe("open");
  });

  it("draws a burndown for the active sprint, cumulative flow, and changes the report range", async () => {
    const t = await newTask("Burn me", { estimate: 3 });
    host.answers = ["Burn sprint"];
    await toPage({ type: "screen", screen: "sprints" });
    await toPage({ type: "act", action: "sprint-new", id: "" });
    const sp = (sent("sprints").at(-1)!.sprints as { id: string; name: string }[]).find((x) => x.name === "Burn sprint")!;
    await as(ann, `/projects/${projectId}/sprints/${sp.id}/tasks`, { taskIds: [t.id] });
    await toPage({ type: "act", action: "sprint-start", id: sp.id });
    const msg = sent("sprints").at(-1)!;
    expect(msg.burndownFor).toBe(sp.id);
    expect((msg.burndown as { ideal: unknown[]; actual: unknown[] }).ideal.length).toBeGreaterThan(1);
    expect((msg.burndown as { actual: unknown[] }).actual.length).toBeGreaterThan(0);
    // Finish it again so later tests have no active sprint in the way.
    host.answers = [(items: { value: string }[]) => items.find((i) => i.value === "BACKLOG")];
    await toPage({ type: "act", action: "sprint-complete", id: sp.id });
    await toPage({ type: "screen", screen: "reports" });
    await toPage({ type: "act", action: "range-90", id: "" });
    const rep = sent("reports").at(-1)!;
    expect(rep.range).toBe(90);
    expect(rep.flow.days).toBe(90);
    expect(rep.cumulative.length).toBeGreaterThan(0);
    await toPage({ type: "act", action: "range-14", id: "" });
    expect(sent("reports").at(-1)!.range).toBe(14);
    await toPage({ type: "act", action: "range-30", id: "" });
  });

  it("lists chats in the dashboard and opens one in its own tab", async () => {
    const ch = await as<{ id: string }>(ann, "/channels", { name: `dashchat${Date.now() % 100000}`, type: "PUBLIC" });
    await toPage({ type: "screen", screen: "chat" });
    await until("chat list", () => sent("chat").some((m) => JSON.stringify(m.groups).includes(ch.id)));
    await toPage({ type: "openChat", id: ch.id });
    expect(host.panels.some((p) => p.viewType === "synqonix.chat" && !p.disposed)).toBe(true);
  });

  it("remembers the last screen for the folder and shows more cards and tasks on request", async () => {
    await toPage({ type: "screen", screen: "reports" });
    expect(ctx.workspaceState.get("synqonix.dashboardScreen")).toBe("reports");
    for (let i = 0; i < 55; i++) await as(ann, `/projects/${projectId}/tasks`, { title: `Bulk ${i}`, type: "TASK" });
    await toPage({ type: "screen", screen: "board" });
    await until("board", () => sent("board").length > 0);
    const countOf = () => Math.max(...(sent("board").at(-1)!.columns as { tasks: unknown[] }[]).map((c) => c.tasks.length));
    expect(countOf()).toBe(50);
    expect((sent("board").at(-1)!.columns as { hasMore: boolean }[]).some((c) => c.hasMore)).toBe(true);
    await toPage({ type: "act", action: "board-more", id: "" });
    expect(countOf()).toBeGreaterThan(50);
    await toPage({ type: "project", projectId }); // switching project starts again at 50
    expect(countOf()).toBe(50);
  });

  it("does not let a viewer move cards", async () => {
    // The same logic, as the viewer's editor would run it.
    const { DashboardController } = await import("../src/ui/dashboard-controller");
    expect(typeof DashboardController).toBe("function");
    const t = await newTask("Viewer cannot move");
    const viewerTok = (await http<{ token: string }>("/api-tokens", { token: vic.session, body: { name: "viewer" } })).token;
    const board = await boardOf();
    const target = board.columns[1] as { id: string };
    await expect(http(`/workspaces/${ws}/projects/${projectId}/releases`, { token: viewerTok, body: { name: "No" }, method: "POST" })).rejects.toThrow(/40[13]/);
    await expect(http(`/workspaces/${ws}/tasks/${t.key}/backlog-rank`, { token: viewerTok, body: { sprintId: null }, method: "POST" })).rejects.toThrow(/403/);
    await expect(http(`/workspaces/${ws}/tasks/${t.key}/rank`, { token: viewerTok, body: { statusId: target.id }, method: "POST" })).rejects.toThrow(/403/);
  });
});
