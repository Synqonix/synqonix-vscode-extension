import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { buildCreateRequest, isEmptyDraft, renderCreateForm, sanitizeDraft, type FormValues } from "./create-form";

const ok: FormValues = { projectId: "p1", title: "  Fix login  ", type: "BUG", priority: "HIGH", assigneeId: "u2", description: "Steps\n- one" };

describe("building the create request", () => {
  it("trims the title and keeps the choices", () => {
    expect(buildCreateRequest(ok, ["p1"])).toEqual({ ok: true, value: { projectId: "p1", input: { title: "Fix login", type: "BUG", priority: "HIGH", assigneeIds: ["u2"], description: "Steps\n- one" } } });
  });
  it("leaves out an empty assignee and an empty description", () => {
    const r = buildCreateRequest({ ...ok, assigneeId: "", description: "  \n " }, ["p1"]);
    expect(r.ok && r.value.input).toEqual({ title: "Fix login", type: "BUG", priority: "HIGH" });
  });
  it("names the first problem", () => {
    const why = (v: Partial<FormValues>, ids = ["p1"]) => { const r = buildCreateRequest({ ...ok, ...v }, ids); return r.ok ? "ok" : r.reason; };
    expect(why({ title: "   " })).toBe("A title is required.");
    expect(why({ title: "x".repeat(301) })).toMatch(/300/);
    expect(why({ projectId: "nope" })).toBe("Choose a project.");
    expect(why({}, [])).toBe("Choose a project.");
    expect(why({ type: "SUBTASK" })).toBe("Choose a type.");
    expect(why({ priority: "HUGE" })).toBe("Choose a priority.");
    expect(why({ description: "x".repeat(50_001) })).toMatch(/too long/);
  });
});

describe("drafts", () => {
  it("keeps text, and treats an empty or untrusted draft as nothing", () => {
    expect(sanitizeDraft({ projectId: "p1", title: "Half done", description: "", type: "BUG", priority: "HIGH" })).toEqual({ projectId: "p1", title: "Half done", description: "", type: "BUG", priority: "HIGH" });
    expect(sanitizeDraft({ title: "  ", description: "\n" })).toBeUndefined();
    expect(sanitizeDraft(null)).toBeUndefined();
    expect(sanitizeDraft("text")).toBeUndefined();
    expect(sanitizeDraft({ title: 5, description: {} })).toBeUndefined();
    expect(isEmptyDraft({ title: "", description: " " })).toBe(true);
  });
  it("falls back to safe choices and cuts oversized text", () => {
    const d = sanitizeDraft({ title: "x".repeat(900), description: "y".repeat(90_000), type: "HACK", priority: "HUGE", projectId: 7 })!;
    expect(d.title).toHaveLength(300);
    expect(d.description).toHaveLength(50_000);
    expect([d.type, d.priority, d.projectId]).toEqual(["TASK", "MEDIUM", ""]);
  });
});

describe("the create form page", () => {
  const projects = [{ id: "p1", key: "SYN", name: "Synqonix" }, { id: "p2", key: "WEB", name: "Web <b>" }];
  function open(initial = {}, list = projects) {
    const html = renderCreateForm({ projects: list, initial, nonce: "n", cspSource: "x" });
    const posted: Record<string, unknown>[] = [];
    const dom = new JSDOM(html, { runScripts: "dangerously", beforeParse(w) { (w as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({ postMessage: (m: Record<string, unknown>) => posted.push(m) }); } });
    const w = dom.window, d = w.document;
    const $ = <T extends HTMLElement>(id: string) => d.getElementById(id) as T;
    const send = (data: Record<string, unknown>) => w.dispatchEvent(new w.MessageEvent("message", { data }));
    return { html, w, d, $, posted, send };
  }

  it("is locked down, escapes project names, and only shows the project choice when there is one to make", () => {
    const f = open();
    expect(f.html).toContain("script-src 'nonce-n'");
    expect(f.html).not.toMatch(/<b>/);
    expect(f.$("projectRow").hidden).toBe(false);
    expect(open({}, [projects[0]]).$("projectRow").hidden).toBe(true);
  });

  it("asks for the people of the project, and picks you as the assignee by default", () => {
    const f = open();
    expect(f.posted).toContainEqual({ type: "people", projectId: "p1" });
    f.send({ type: "people", projectId: "p1", meId: "u1", people: [{ userId: "u2", name: "Bea" }, { userId: "u1", name: "Ann" }] });
    expect(f.$<HTMLSelectElement>("assignee").value).toBe("u1");
    expect([...f.$<HTMLSelectElement>("assignee").options].map((o) => o.textContent)).toEqual(["Unassigned", "Bea", "Ann (you)"]);
    // Choosing someone else survives a refresh of the list.
    f.$<HTMLSelectElement>("assignee").value = "u2";
    f.send({ type: "people", projectId: "p1", meId: "u1", people: [{ userId: "u2", name: "Bea" }, { userId: "u1", name: "Ann" }] });
    expect(f.$<HTMLSelectElement>("assignee").value).toBe("u2");
  });

  it("ignores people for a project that is no longer chosen", () => {
    const f = open();
    f.$<HTMLSelectElement>("project").value = "p2";
    f.send({ type: "people", projectId: "p1", meId: "u1", people: [{ userId: "u9", name: "Old" }] });
    expect(f.$<HTMLSelectElement>("assignee").options.length).toBe(1);
  });

  it("refuses to send without a title, sends the values once, and reports whether anything is unsaved", () => {
    const f = open({ type: "BUG", priority: "LOW" });
    f.$("create").click();
    expect(f.$("err").textContent).toBe("A title is required.");
    expect(f.posted.some((m) => m.type === "create")).toBe(false);
    f.$<HTMLInputElement>("title").value = "Hello";
    f.$("title").dispatchEvent(new f.w.Event("input"));
    expect(f.posted).toContainEqual({ type: "dirty", dirty: true });
    f.$("create").click();
    f.$("create").click(); // a second click while sending does nothing
    const creates = f.posted.filter((m) => m.type === "create");
    expect(creates).toHaveLength(1);
    expect(creates[0].values).toMatchObject({ projectId: "p1", title: "Hello", type: "BUG", priority: "LOW" });
  });

  it("shows what to do next once created, and lets you go on to another", () => {
    const f = open();
    f.$<HTMLInputElement>("title").value = "x";
    f.$("create").click();
    f.send({ type: "created", key: "SYN-5" });
    expect(f.$("done").hidden).toBe(false);
    expect(f.$("doneTitle").textContent).toBe("Created SYN-5");
    (f.d.querySelector('[data-after="start"]') as HTMLElement).click();
    expect(f.posted).toContainEqual({ type: "after", action: "start", key: "SYN-5" });
    f.send({ type: "reset" });
    expect(f.$("form").hidden).toBe(false);
    expect(f.$<HTMLInputElement>("title").value).toBe("");
  });

  it("shows a failure and lets you try again with the text kept", () => {
    const f = open();
    f.$<HTMLInputElement>("title").value = "Keep me";
    f.$("create").click();
    f.send({ type: "failed", message: "Project is archived" });
    expect(f.$("err").textContent).toBe("Project is archived");
    expect((f.$("create") as HTMLButtonElement).disabled).toBe(false);
    expect(f.$<HTMLInputElement>("title").value).toBe("Keep me");
  });

  it("is prefilled from outside (code or a chat message), including the project", () => {
    const f = open();
    f.send({ type: "prefill", title: "Retry on 502", description: "From a.ts:3", projectId: "p2" });
    expect(f.$<HTMLInputElement>("title").value).toBe("Retry on 502");
    expect(f.$<HTMLTextAreaElement>("description").value).toBe("From a.ts:3");
    expect(f.$<HTMLSelectElement>("project").value).toBe("p2");
    expect(f.posted).toContainEqual({ type: "people", projectId: "p2" });
  });

  it("treats prefilled text as unsaved, and an empty form as nothing to lose", () => {
    const filled = open({ title: "From code", description: "snippet" });
    expect(filled.$<HTMLInputElement>("title").value).toBe("From code");
    expect(filled.posted).toContainEqual({ type: "dirty", dirty: true });
    filled.$("cancel").click();
    expect(filled.posted).toContainEqual({ type: "cancel", dirty: true });
    const empty = open();
    empty.$("cancel").click();
    expect(empty.posted).toContainEqual({ type: "cancel", dirty: false });
  });

  it("reports what is typed as a draft (after a pause, once), and Start empty clears it", () => {
    vi.useFakeTimers();
    const f = open({ title: "Old draft" }, projects);
    f.$<HTMLInputElement>("title").value = "Old draft, more";
    f.$("title").dispatchEvent(new f.w.Event("input"));
    f.$("title").dispatchEvent(new f.w.Event("input"));
    expect(f.posted.filter((m) => m.type === "draft")).toHaveLength(0);
    vi.advanceTimersByTime(500);
    expect(f.posted.filter((m) => m.type === "draft")).toEqual([{ type: "draft", values: expect.objectContaining({ title: "Old draft, more" }) }]);
    f.$<HTMLSelectElement>("priority").value = "LOW";
    f.$("priority").dispatchEvent(new f.w.Event("change"));
    vi.advanceTimersByTime(500);
    expect(f.posted.filter((m) => m.type === "draft").at(-1)).toMatchObject({ values: { priority: "LOW" } });
    vi.useRealTimers();
  });
  it("shows the restored note only when asked, and Start empty clears fields and the draft", () => {
    const plain = open();
    expect(plain.$("draftNote").hidden).toBe(true);
    const html = renderCreateForm({ projects, initial: { title: "Back again" }, nonce: "n", cspSource: "x", restored: true });
    const posted: Record<string, unknown>[] = [];
    const dom = new JSDOM(html, { runScripts: "dangerously", beforeParse(w) { (w as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({ postMessage: (m: Record<string, unknown>) => posted.push(m) }); } });
    const d = dom.window.document;
    expect((d.getElementById("draftNote") as HTMLElement).hidden).toBe(false);
    (d.getElementById("startOver") as HTMLElement).click();
    expect((d.getElementById("title") as HTMLInputElement).value).toBe("");
    expect((d.getElementById("draftNote") as HTMLElement).hidden).toBe(true);
    expect(posted.at(-1)).toMatchObject({ type: "draft", values: { title: "", description: "" } });
  });

  it("cannot be broken out of by what is prefilled", () => {
    const f = open({ title: "</script><script>alert(1)</script>" });
    expect([...f.html.matchAll(/<script/g)]).toHaveLength(1);
    expect(f.$<HTMLInputElement>("title").value).toBe("</script><script>alert(1)</script>");
  });
});
