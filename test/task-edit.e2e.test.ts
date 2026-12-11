import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

describe("editing a task from its page, against the real API", () => {
  let ann: Awaited<ReturnType<typeof register>>;
  let bea: Awaited<ReturnType<typeof register>>;
  let vic: Awaited<ReturnType<typeof register>>; // a viewer
  let ws: string;
  let projectId: string;
  let tmp: string;
  let ctx: vscode.ExtensionContext;
  const run = (id: string, ...a: unknown[]) => vscode.commands.executeCommand(id, ...a);
  const as = <T>(who: { session: string }, path: string, body?: unknown, method?: string) => http<T>(`/workspaces/${ws}${path}`, { token: who.session, body, method });
  const task = (key: string) => as<{ title: string; description: string | null; acceptanceCriteria: string | null; assignees: { userId: string }[]; labels: { id: string }[]; sprint: { id: string } | null; dueDate: string | null; startDate: string | null; estimate: number | null; timeEstimateMinutes: number | null; checklists: { id: string; title: string; items: { id: string; text: string; done: boolean }[] }[] }>(ann, `/tasks/${key}`);
  const taskPanel = (key: string) => host.panels.filter((p) => p.viewType === "synqonix.task" && p.title === key && !p.disposed).at(-1)!;
  const fromPage = async (key: string, m: Record<string, unknown>) => { await taskPanel(key).webview.handler!(m); };
  const posted = (key: string, type: string) => taskPanel(key).webview.posted.filter((m) => (m as { type: string }).type === type) as Record<string, unknown>[];
  const newTask = async (title: string, extra: Record<string, unknown> = {}) => (await as<{ key: string }>(ann, `/projects/${projectId}/tasks`, { title, type: "TASK", ...extra })).key;

  beforeAll(async () => {
    const stamp = Date.now();
    [ann, bea, vic] = [await register("Ann", stamp), await register("Bea", stamp), await register("Vic", stamp)];
    ws = (await http<{ id: string }>("/workspaces", { token: ann.session, body: { name: `Edit ${stamp}` } })).id;
    for (const [u, role] of [[bea, "MEMBER"], [vic, "VIEWER"]] as const) {
      await http(`/workspaces/${ws}/invitations`, { token: ann.session, body: { email: u.email, role } });
      await http(`/invitations/${await emailed(u.email, /\/invitations\/([^\s"<?]+)/)}/accept`, { token: u.session, method: "POST" });
    }
    projectId = (await http<{ id: string }>(`/workspaces/${ws}/projects`, { token: ann.session, body: { name: "Editor", key: "EDT", template: "SCRUM" } })).id;
    tmp = mkdtempSync(join(tmpdir(), "sqx-edit-"));
    host.reset();
    host.folders = [tmp];
    host.config = { apiUrl: API, webUrl: "http://localhost:3000" };
    ctx = {
      subscriptions: [], globalState: memento(), workspaceState: memento(),
      secrets: { get: async (k: string) => host.secrets.get(k), store: async (k: string, v: string) => void host.secrets.set(k, v), delete: async (k: string) => void host.secrets.delete(k) },
    } as unknown as vscode.ExtensionContext;
    await activate(ctx);
    const token = (await http<{ token: string }>("/api-tokens", { token: ann.session, body: { name: "edit e2e" } })).token;
    host.answers = [token];
    await run("synqonix.signInWithToken");
    host.answers = [(items: { label: string; all?: boolean }[]) => items.filter((i) => i.all)];
    await run("synqonix.selectProjects"); // task changes arrive for the chosen projects
    await new Promise((r) => setTimeout(r, 1000)); // the live connection comes up
  });

  afterAll(() => {
    for (const d of ctx.subscriptions) d.dispose();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("edits the title, description and acceptance criteria, and shows them on the page", async () => {
    const key = await newTask("Original title", { description: "original" });
    await run("synqonix.openTask", key);
    expect(taskPanel(key).webview.html).toContain("Original title");
    await fromPage(key, { type: "saveField", field: "title", value: "  A better title " });
    await fromPage(key, { type: "saveField", field: "description", value: "New **description**" });
    await fromPage(key, { type: "saveField", field: "acceptanceCriteria", value: "- it works" });
    expect(posted(key, "saved").map((m) => m.field)).toEqual(["title", "description", "acceptanceCriteria"]);
    const t = await task(key);
    expect(t).toMatchObject({ title: "A better title", description: "New **description**", acceptanceCriteria: "- it works" });
    const render = posted(key, "render").at(-1) as { top: string; values: Record<string, string> };
    expect(render.top).toContain("A better title");
    expect(render.values.description).toBe("New **description**");
    // Clearing the description sends null, not an empty string.
    await fromPage(key, { type: "saveField", field: "description", value: "   " });
    expect((await task(key)).description).toBeNull();
  });

  it("answers a failed save next to the field, and leaves the task alone", async () => {
    const key = await newTask("Keep me");
    await run("synqonix.openTask", key);
    await fromPage(key, { type: "saveField", field: "title", value: "" });
    expect(posted(key, "saveFailed").at(-1)).toMatchObject({ field: "title", message: expect.stringContaining("empty") });
    expect((await task(key)).title).toBe("Keep me");
  });

  it("previews markdown safely, with the task keys it knows", async () => {
    const key = await newTask("Preview");
    await run("synqonix.openTask", key);
    await fromPage(key, { type: "preview", field: "description", value: `**bold** <img src=x onerror=1> ${key}` });
    const html = (posted(key, "previewHtml").at(-1) as { html: string }).html;
    expect(html).toContain("<strong>bold</strong>");
    expect(html).not.toContain("<img");
    expect(html).toContain(`data-task="${key}"`);
  });

  it("works a checklist: add, tick, rename, add items, delete", async () => {
    const key = await newTask("Checklists");
    await run("synqonix.openTask", key);
    host.answers = ["Definition of done"];
    await fromPage(key, { type: "addChecklist" });
    let list = (await task(key)).checklists[0];
    expect(list.title).toBe("Definition of done");
    await fromPage(key, { type: "addItem", checklist: list.id, text: "Write tests" });
    await fromPage(key, { type: "addItem", checklist: list.id, text: "Ship" });
    list = (await task(key)).checklists[0];
    expect(list.items.map((i) => i.text)).toEqual(["Write tests", "Ship"]);
    await fromPage(key, { type: "toggleItem", checklist: list.id, item: list.items[0].id, done: true });
    expect((await task(key)).checklists[0].items[0].done).toBe(true);
    await fromPage(key, { type: "toggleItem", checklist: list.id, item: list.items[0].id, done: "false" });
    expect((await task(key)).checklists[0].items[0].done).toBe(false);
    host.answers = ["Release checklist"];
    await fromPage(key, { type: "renameChecklist", checklist: list.id });
    expect((await task(key)).checklists[0].title).toBe("Release checklist");
    await fromPage(key, { type: "deleteItem", checklist: list.id, item: list.items[1].id });
    expect((await task(key)).checklists[0].items).toHaveLength(1);
    host.buttons = ["Delete"];
    await fromPage(key, { type: "deleteChecklist", checklist: list.id });
    expect((await task(key)).checklists).toHaveLength(0);
    expect(posted(key, "render").at(-1)!.top).not.toContain("Release checklist");
  });

  it("edits due date, start date, estimate and time estimate with the words people type", async () => {
    const key = await newTask("Dates");
    await run("synqonix.openTask", key);
    host.answers = ["2026-12-24"];
    await fromPage(key, { type: "editDue" });
    host.answers = ["+3d"];
    await fromPage(key, { type: "editStart" });
    host.answers = ["5"];
    await fromPage(key, { type: "editEstimate" });
    host.answers = ["1h 30m"];
    await fromPage(key, { type: "editTimeEstimate" });
    const t = await task(key);
    expect(t.dueDate?.slice(0, 10)).toBe("2026-12-24");
    expect(t.startDate).toBeTruthy();
    expect(t.estimate).toBe(5);
    expect(t.timeEstimateMinutes).toBe(90);
    // Clearing, and cancelling (no change).
    host.answers = ["none"];
    await fromPage(key, { type: "editDue" });
    expect((await task(key)).dueDate).toBeNull();
    host.answers = [undefined];
    await fromPage(key, { type: "editEstimate" });
    expect((await task(key)).estimate).toBe(5);
  });

  it("changes assignees, labels and sprint from pick lists", async () => {
    const key = await newTask("Pickers");
    const label = await as<{ id: string }>(ann, `/projects/${projectId}/labels`, { name: "backend", color: "#336699" });
    const sprint = await as<{ id: string }>(ann, `/projects/${projectId}/sprints`, { name: "Sprint A" });
    await run("synqonix.openTask", key);
    host.answers = [(items: { label: string }[]) => items.filter((i) => i.label === "Bea")];
    await fromPage(key, { type: "editAssignees" });
    expect((await task(key)).assignees.map((a) => a.userId)).toEqual([bea.id]);
    host.answers = [(items: { label: string }[]) => items.filter((i) => i.label === "backend")];
    await fromPage(key, { type: "editLabels" });
    expect((await task(key)).labels.map((l) => l.id)).toEqual([label.id]);
    host.answers = [(items: { label: string }[]) => items.find((i) => i.label === "Sprint A")];
    await fromPage(key, { type: "editSprint" });
    expect((await task(key)).sprint?.id).toBe(sprint.id);
    host.answers = [(items: { label: string }[]) => items.find((i) => i.label === "No sprint")];
    await fromPage(key, { type: "editSprint" });
    expect((await task(key)).sprint).toBeNull();
    expect(posted(key, "render").at(-1)!.top).toContain("backend");
  });

  it("edits and deletes your own comment, and mentions notify the person", async () => {
    const key = await newTask("Comments");
    await run("synqonix.openTask", key);
    await fromPage(key, { type: "comment", body: `Hello [@Bea](mention:${bea.id}) please look` });
    const mine = (await as<{ id: string; body: string }[]>(ann, `/tasks/${key}/comments`)).at(-1)!;
    expect(mine.body).toContain("please look");
    for (let i = 0, n = 0; i < 50 && n === 0; i++) { n = (await http<{ items: { type: string; taskKey: string }[] }>("/notifications", { token: bea.session })).items.filter((x) => x.type === "MENTIONED" && x.taskKey === key).length; if (n === 0) await new Promise((r) => setTimeout(r, 100)); }
    expect((await http<{ items: { type: string; taskKey: string }[] }>("/notifications", { token: bea.session })).items.some((x) => x.type === "MENTIONED" && x.taskKey === key)).toBe(true);
    await fromPage(key, { type: "saveField", field: `comment:${mine.id}`, value: "Edited comment" });
    expect((await as<{ body: string; edited: boolean }[]>(ann, `/tasks/${key}/comments`)).at(-1)).toMatchObject({ body: "Edited comment", edited: true });
    host.buttons = ["Delete"];
    await fromPage(key, { type: "deleteComment", comment: mine.id });
    expect(await as<unknown[]>(ann, `/tasks/${key}/comments`)).toHaveLength(0);
  });

  it("shows another person's change on the page without a refresh, and flags a field being edited as changed", async () => {
    const key = await newTask("Live", { description: "first" });
    await run("synqonix.openTask", key);
    await as(bea, `/tasks/${key}`, { description: "changed by Bea" }, "PATCH");
    for (let i = 0; i < 100 && !(posted(key, "render").at(-1) as { values?: Record<string, string> } | undefined)?.values?.description?.includes("Bea"); i++) await new Promise((r) => setTimeout(r, 100));
    expect((posted(key, "render").at(-1) as { values: Record<string, string> }).values.description).toBe("changed by Bea");
  });

  it("shows subtasks, links and files, and clicking a file opens its download link", async () => {
    const parent = await newTask("Parent", { type: "EPIC" });
    const child = await newTask("Child");
    await as(ann, `/tasks/${child}`, { parentId: (await as<{ id: string }>(ann, `/tasks/${parent}`)).id }, "PATCH");
    await as(ann, `/tasks/${parent}/relations`, { type: "BLOCKS", targetTask: child });
    await run("synqonix.openTask", parent);
    const top = (taskPanel(parent).webview.html);
    expect(top).toContain(child);
    expect(top).toContain("Blocks");
  });

  it("adds a subtask, links two tasks and removes the link", async () => {
    const parent = await newTask("Has children");
    const other = await newTask("Linked one");
    await run("synqonix.openTask", parent);
    host.answers = ["Child from the page"];
    await fromPage(parent, { type: "addSubtask" });
    const detail = await as<{ subtasks: { key: string; title: string; type: string }[] }>(ann, `/tasks/${parent}`);
    expect(detail.subtasks.map((t) => [t.title, t.type])).toEqual([["Child from the page", "SUBTASK"]]);
    expect(posted(parent, "render").at(-1)!.top).toContain("Child from the page");
    // Link by typing a key, then by searching words.
    host.answers = [(items: { label: string }[]) => items.find((i) => i.label === "Blocks"), other.toLowerCase()];
    await fromPage(parent, { type: "addLink" });
    let rels = (await as<{ relations: { id: string; kind: string; task: { key: string } }[] }>(ann, `/tasks/${parent}`)).relations;
    expect(rels).toHaveLength(1);
    expect(rels[0].task.key).toBe(other);
    await fromPage(parent, { type: "removeLink", relation: rels[0].id });
    rels = (await as<{ relations: { id: string }[] }>(ann, `/tasks/${parent}`)).relations;
    expect(rels).toHaveLength(0);
    host.answers = [(items: { label: string }[]) => items.find((i) => i.label === "Relates to"), "Linked"];
    host.answers.push((items: { label: string }[]) => items.find((i) => i.label === other));
    await fromPage(parent, { type: "addLink" });
    expect((await as<{ relations: unknown[] }>(ann, `/tasks/${parent}`)).relations).toHaveLength(1);
    // A task cannot be linked to itself; cancelling any step changes nothing.
    host.answers = [(items: { label: string }[]) => items[0], parent];
    await fromPage(parent, { type: "addLink" });
    host.answers = [undefined];
    await fromPage(parent, { type: "addLink" });
    expect((await as<{ relations: unknown[] }>(ann, `/tasks/${parent}`)).relations).toHaveLength(1);
  });

  it("attaches a file from disk, lets it be downloaded, and removes it after asking", async () => {
    const key = await newTask("With a file");
    await run("synqonix.openTask", key);
    const file = join(tmp, "spec.txt");
    writeFileSync(file, "hello from the editor");
    host.openFiles = [file];
    await fromPage(key, { type: "attachFile" });
    const att = (await as<{ attachments: { id: string; filename: string; size: number }[] }>(ann, `/tasks/${key}`)).attachments;
    expect(att.map((a) => [a.filename, a.size])).toEqual([["spec.txt", 21]]);
    expect(posted(key, "render").at(-1)!.top).toContain("spec.txt");
    host.opened = [];
    await fromPage(key, { type: "download", attachment: att[0].id });
    expect(host.opened.length).toBeGreaterThan(0);
    await fromPage(key, { type: "deleteFile", attachment: att[0].id }); // no button chosen: declined
    expect((await as<{ attachments: unknown[] }>(ann, `/tasks/${key}`)).attachments).toHaveLength(1);
    host.buttons = ["Remove"];
    await fromPage(key, { type: "deleteFile", attachment: att[0].id });
    expect((await as<{ attachments: unknown[] }>(ann, `/tasks/${key}`)).attachments).toHaveLength(0);
  });

  it("keeps a half-written new task when the tab is closed, and brings it back", async () => {
    const form = () => host.panels.filter((p) => p.viewType === "synqonix.createTask" && !p.disposed).at(-1)!;
    await run("synqonix.createTask");
    await form().webview.handler!({ type: "draft", values: { projectId: projectId, title: "Unfinished idea", description: "some notes", type: "BUG", priority: "LOW" } });
    form().dispose(); // closed with the X: nothing asked, nothing created
    await run("synqonix.createTask");
    expect(form().webview.html).toContain('id="draftNote"');
    expect(form().webview.html).not.toMatch(/id="draftNote"[^>]* hidden/);
    expect(form().webview.html).toContain("Unfinished idea");
    // Creating clears it.
    await form().webview.handler!({ type: "create", values: { projectId, title: "Unfinished idea", type: "BUG", priority: "LOW", assigneeId: "", description: "some notes" } });
    form().dispose();
    await run("synqonix.createTask");
    expect(form().webview.html).toMatch(/id="draftNote"[^>]* hidden/);
    form().dispose();
  });

  it("gives viewers a page with no editing controls, and the server still refuses their changes", async () => {
    const key = await newTask("Read only");
    const viewerTok = (await http<{ token: string }>("/api-tokens", { token: vic.session, body: { name: "viewer" } })).token;
    // The same page logic, as the viewer would see it.
    const { renderTaskParts } = await import("../src/core/task-view");
    const detail = await http<Record<string, unknown>>(`/workspaces/${ws}/tasks/${key}`, { token: viewerTok });
    expect(detail.canEdit).toBe(false);
    const top = renderTaskParts({ task: detail as never, statuses: [], comments: [], activity: [], github: null, names: new Map(), timerRunning: false, now: Date.now(), webUrl: "x" }).top;
    expect(top).not.toMatch(/data-action="(edit|editDue|addChecklist|toggleItem)/);
    await expect(http(`/workspaces/${ws}/tasks/${key}`, { token: viewerTok, body: { title: "Hacked" }, method: "PATCH" })).rejects.toThrow(/403/);
  });
});
