import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as vscode from "vscode";
import type { Channel, ChatMessage } from "../src/api/types";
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

const until = async <T>(what: string, fn: () => T | undefined | false, ms = 10_000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
};

describe("chat against the real API", () => {
  let ann: Awaited<ReturnType<typeof register>>;
  let bea: Awaited<ReturnType<typeof register>>;
  let ws: string;
  let projectId: string;
  let channel: Channel; // the project's own channel
  let tmp: string;
  let ctx: vscode.ExtensionContext;
  const run = (id: string, ...a: unknown[]) => vscode.commands.executeCommand(id, ...a);
  const asBea = <T>(path: string, body?: unknown, method?: string) => http<T>(`/workspaces/${ws}${path}`, { token: bea.session, body, method });
  const asAnn = <T>(path: string) => http<T>(`/workspaces/${ws}${path}`, { token: ann.session });
  const panelFor = (title: RegExp) => host.panels.find((p) => p.viewType === "synqonix.chat" && title.test(p.title));
  const chatPanel = () => host.panels.filter((p) => p.viewType === "synqonix.chat" && !p.disposed).at(-1)!;
  const rendered = (p = chatPanel()) => p.webview.posted.filter((m) => (m as { type?: string }).type === "render").map((m) => m as { list: string; thread?: string | null; head: string });
  const lastList = (p = chatPanel()) => rendered(p).at(-1)?.list ?? p.webview.html;
  const fromPage = async (m: Record<string, unknown>, p = chatPanel()) => { await p.webview.handler!(m); };
  const messagesOf = (channelId: string, as = bea) => http<{ messages: ChatMessage[] }>(`/workspaces/${ws}/channels/${channelId}/messages?limit=100&threads=true`, { token: as.session }).then((r) => r.messages);

  beforeAll(async () => {
    const stamp = Date.now();
    [ann, bea] = [await register("Ann", stamp), await register("Bea", stamp)];
    ws = (await http<{ id: string }>("/workspaces", { token: ann.session, body: { name: `Chat ${stamp}` } })).id;
    await http(`/workspaces/${ws}/invitations`, { token: ann.session, body: { email: bea.email, role: "MEMBER" } });
    await http(`/invitations/${await emailed(bea.email, /\/invitations\/([^\s"<?]+)/)}/accept`, { token: bea.session, method: "POST" });
    projectId = (await http<{ id: string }>(`/workspaces/${ws}/projects`, { token: ann.session, body: { name: "Editor", key: "EDT", template: "SCRUM" } })).id;
    channel = (await http<Channel[]>(`/workspaces/${ws}/channels`, { token: ann.session })).find((c) => c.projectId === projectId)!;

    tmp = mkdtempSync(join(tmpdir(), "sqx-chat-"));
    host.reset();
    host.folders = [tmp];
    host.config = { apiUrl: API, webUrl: "http://localhost:3000" };
    ctx = {
      subscriptions: [], globalState: memento(), workspaceState: memento(),
      secrets: { get: async (k: string) => host.secrets.get(k), store: async (k: string, v: string) => void host.secrets.set(k, v), delete: async (k: string) => void host.secrets.delete(k) },
    } as unknown as vscode.ExtensionContext;
    await activate(ctx);
    const token = (await http<{ token: string }>("/api-tokens", { token: ann.session, body: { name: "chat e2e" } })).token;
    host.answers = [token];
    await run("synqonix.signInWithToken");
    await new Promise((r) => setTimeout(r, 1000)); // the live connection comes up
  });

  afterAll(() => {
    for (const d of ctx.subscriptions) d.dispose();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("shows a message that arrives while the chat is open, and marks it read when it can be seen", async () => {
    await asBea(`/channels/${channel.id}/messages`, { body: "Hello from Bea" });
    await run("synqonix.openChat", channel.id);
    const p = chatPanel();
    expect(p.webview.html).toContain("Hello from Bea");
    expect(p.webview.html).toContain('id="box"'); // can post
    await asBea(`/channels/${channel.id}/messages`, { body: "A second one, live" });
    await until("the live message", () => lastList().includes("A second one, live"));
    await fromPage({ type: "view", visible: true, focused: true, atBottom: true });
    for (let i = 0; i < 100 && (await asAnn<Channel>(`/channels/${channel.id}`)).unreadCount > 0; i++) await new Promise((r) => setTimeout(r, 100));
    expect((await asAnn<Channel>(`/channels/${channel.id}`)).unreadCount).toBe(0);
  });

  it("sends from the page, and the other person sees it", async () => {
    await fromPage({ type: "send", body: "Hi Bea, **bold** and SYN-1" });
    const seen = await messagesOf(channel.id);
    expect(seen.map((m) => m.body)).toContain("Hi Bea, **bold** and SYN-1");
    expect(lastList()).toContain("<strong>bold</strong>");
  });

  it("edits, reacts to and deletes messages", async () => {
    const mine = (await messagesOf(channel.id)).find((m) => m.body.startsWith("Hi Bea"))!;
    host.answers = ["Hi Bea, edited"];
    await fromPage({ type: "edit", id: mine.id });
    await until("edit", () => lastList().includes("(edited)"));
    await fromPage({ type: "react", id: mine.id, emoji: "👍", on: true });
    await until("the reaction", () => lastList().includes("👍 1"));
    await fromPage({ type: "react", id: mine.id, emoji: "👍", on: false });
    await until("reaction removed", () => !lastList().includes("👍 1"));
    host.buttons = ["Delete"];
    await fromPage({ type: "delete", id: mine.id });
    await until("delete", () => lastList().includes("This message was deleted."));
    expect((await messagesOf(channel.id)).find((m) => m.id === mine.id)?.deleted).toBe(true);
  });

  it("shows replies in a thread, and posts replies into it", async () => {
    const parent = (await messagesOf(channel.id)).find((m) => m.body === "Hello from Bea")!;
    await asBea(`/channels/${channel.id}/messages`, { body: "A reply from Bea", parentId: parent.id });
    await until("the reply count", () => lastList().includes("1 reply"));
    await fromPage({ type: "thread", id: parent.id });
    const thread = await until("the thread", () => rendered().filter((r) => typeof r.thread === "string").at(-1)?.thread);
    expect(thread).toContain("A reply from Bea");
    await fromPage({ type: "send", body: "Thanks Bea", parentId: parent.id });
    expect((await messagesOf(channel.id)).find((m) => m.body === "Thanks Bea")?.parentId).toBe(parent.id);
  });

  it("catches up with everything and shows no message twice", async () => {
    await asBea(`/channels/${channel.id}/messages`, { body: "Caught up message" });
    await run("synqonix.catchUpChats");
    await until("the message", () => lastList().includes("Caught up message"));
    expect([...lastList().matchAll(/Caught up message/g)]).toHaveLength(1);
  });

  it("uploads a file from disk and the other person can download it", async () => {
    const file = join(tmp, "notes.txt");
    writeFileSync(file, "some notes");
    host.openFiles = [file];
    await fromPage({ type: "attach" });
    const attached = (chatPanel().webview.posted as { type: string; id: string; name: string }[]).find((m) => m.type === "attached")!;
    expect(attached.name).toBe("notes.txt");
    await fromPage({ type: "send", body: "", attachmentIds: [attached.id] });
    const sent = (await messagesOf(channel.id)).find((m) => m.attachments.some((a) => a.filename === "notes.txt"))!;
    expect(sent.attachments[0].size).toBe(10);
    host.opened = [];
    await fromPage({ type: "download", id: sent.id, att: sent.attachments[0].id });
    expect(host.opened.at(-1)).toMatch(/^https?:\/\//);
  });

  it("opens the new task form with the message, and links the task to the message once it is created", async () => {
    host.answers = [(items: { label: string; all?: boolean }[]) => items.filter((i) => i.label.startsWith("EDT"))];
    await run("synqonix.selectProjects");
    const m = (await messagesOf(channel.id)).find((x) => x.body === "A second one, live")!;
    await fromPage({ type: "createTask", id: m.id });
    const formPanel = host.panels.filter((p) => p.viewType === "synqonix.createTask" && !p.disposed).at(-1)!;
    expect(formPanel.webview.html).toContain("A second one, live"); // prefilled with the message
    expect((await messagesOf(channel.id)).find((x) => x.id === m.id)!.tasks).toHaveLength(0); // nothing yet
    await formPanel.webview.handler!({ type: "create", values: { projectId, title: "From a chat message", type: "TASK", priority: "MEDIUM", assigneeId: "", description: m.body } });
    const after = (await messagesOf(channel.id)).find((x) => x.id === m.id)!;
    expect(after.tasks[0]?.key).toMatch(/^EDT-/);
    await until("the card on the page", () => /data-task="EDT-\d+"/.test(lastList()));
    formPanel.dispose();
  });

  it("pops up a direct message, but not for hidden chats, and lists direct messages in the sidebar", async () => {
    const dm = await asBea<Channel>("/channels/direct", { userIds: [ann.id] });
    await new Promise((r) => setTimeout(r, 1000)); // Ann's connection joins the new chat
    host.messages = [];
    await asBea(`/channels/${dm.id}/messages`, { body: "Psst, got a minute?" });
    await until("the pop-up", () => host.messages.find((m) => m.text.includes("Bea: Psst, got a minute?")));
    // Hide it: the next message makes no pop-up.
    const { ChannelItem } = await import("../src/ui/chat-tree");
    await run("synqonix.hideChat", new ChannelItem(dm, "Bea", false));
    host.messages = [];
    await asBea(`/channels/${dm.id}/messages`, { body: "Hello? Still there?" });
    await new Promise((r) => setTimeout(r, 1000));
    expect(host.messages.some((m) => m.text.includes("Still there"))).toBe(false);
    // Browse channels offers to show it again.
    host.answers = [(items: { label: string; show?: boolean }[]) => items.find((i) => i.show)];
    await run("synqonix.browseChannels");
    await until("the chat to open", () => panelFor(/Bea/));
  });

  it("starts a direct message and creates a channel from the editor", async () => {
    host.answers = [(items: { label: string }[]) => items.filter((i) => i.label === "Bea")];
    await run("synqonix.newDirectMessage");
    host.answers = ["Releases", (items: { label: string }[]) => items.find((i) => i.label === "Public")];
    await run("synqonix.newChannel");
    const all = await asAnn<Channel[]>("/channels");
    expect(all.some((c) => c.name === "Releases" && c.isMember)).toBe(true);
    expect(all.some((c) => c.type === "DIRECT")).toBe(true);
  });
});
