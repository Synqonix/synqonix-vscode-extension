import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import type { Task } from "../api/types";
import { renderDashboardShell, toRow, type Row } from "./dashboard-view";

const now = Date.UTC(2026, 11, 6, 12);
const row = (key: string, extra: Partial<Row> = {}): Row => ({
  id: `id-${key}`, key, title: `Title ${key}`, type: "TASK", priority: "MEDIUM", status: { name: "To do", color: "#336699", category: "TODO" },
  assignees: [], labels: [], due: "", overdue: false, project: "SYN", subtasks: "", updated: "2026-12-01", ...extra,
});

function open() {
  const html = renderDashboardShell("n", "x");
  const posted: Record<string, unknown>[] = [];
  const dom = new JSDOM(html, { runScripts: "dangerously", pretendToBeVisual: true, beforeParse(w) { (w as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({ postMessage: (m: Record<string, unknown>) => posted.push(m) }); } });
  const w = dom.window, d = w.document;
  const send = (data: Record<string, unknown>) => w.dispatchEvent(new w.MessageEvent("message", { data }));
  const q = <T extends Element>(s: string) => d.querySelector(s) as T;
  const last = (type: string) => posted.filter((m) => m.type === type).at(-1);
  send({ type: "init", screen: "board", projects: [{ id: "p1", key: "SYN", name: "Synqonix" }, { id: "p2", key: "WEB", name: "Web" }], projectId: "p1", views: [{ id: "v1", name: "Mine" }] });
  return { html, w, d, send, q, posted, last };
}

describe("the dashboard shell", () => {
  it("is locked down and announces itself", () => {
    const p = open();
    expect(p.html).toContain("script-src 'nonce-n'");
    expect(p.posted).toContainEqual({ type: "ready" });
    expect(p.q("#tab-board").getAttribute("aria-selected")).toBe("true");
    expect(p.q("#tab-home").getAttribute("aria-selected")).toBe("false");
    expect(p.q<HTMLSelectElement>("#project").hidden).toBe(false); // the board is per project, and there are two
  });
  it("asks for another screen when a tab is clicked", () => {
    const p = open();
    p.q<HTMLElement>("#tab-list").click();
    expect(p.last("screen")).toEqual({ type: "screen", screen: "list" });
    p.q<HTMLElement>("#refresh").click();
    expect(p.last("refresh")).toBeTruthy();
  });
  it("tells the extension when the project is changed, and hides the choice off the board", () => {
    const p = open();
    p.q<HTMLSelectElement>("#project").value = "p2";
    p.q("#project").dispatchEvent(new p.w.Event("change"));
    expect(p.last("project")).toEqual({ type: "project", projectId: "p2" });
    p.send({ type: "screen", screen: "list" });
    expect(p.q<HTMLSelectElement>("#project").hidden).toBe(true);
  });
  it("ignores data for a screen that is no longer showing", () => {
    const p = open();
    p.send({ type: "list", items: [row("SYN-1")], total: 1, nextCursor: null });
    expect(p.d.querySelector("table")).toBeNull();
  });
});

describe("home and my tasks", () => {
  it("shows projects, my tasks and recent tasks, and opens a task on click or Enter", () => {
    const p = open();
    p.send({ type: "screen", screen: "home" });
    p.send({ type: "home", timer: "SYN-9", counts: "3 unread notifications", projects: [{ key: "SYN", name: "Synqonix", open: 3, done: 1, overdue: 2 }], mine: [row("SYN-1")], recent: [row("SYN-2")] });
    expect(p.q("main").textContent).toContain("SYN · Synqonix");
    expect(p.q("main").textContent).toContain("2 overdue");
    expect(p.q("main").textContent).toContain("Timer running on SYN-9");
    p.q<HTMLElement>('.row[data-key="SYN-1"]').click();
    expect(p.last("open")).toEqual({ type: "open", key: "SYN-1" });
    p.q<HTMLElement>('.row[data-key="SYN-2"]').dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(p.posted.filter((m) => m.type === "open")).toHaveLength(2);
  });
  it("groups my tasks and starts a timer without opening the task", () => {
    const p = open();
    p.send({ type: "screen", screen: "mine" });
    p.send({ type: "mine", total: 2, shown: 2, groups: [{ id: "overdue", label: "Overdue", tasks: [row("SYN-1", { overdue: true, due: "overdue 2d" })] }, { id: "none", label: "No due date", tasks: [row("SYN-2")] }] });
    expect(p.d.querySelectorAll("h2")).toHaveLength(2);
    expect(p.q("h2").textContent).toBe("Overdue (1)");
    p.q<HTMLElement>('[data-action="timer"][data-key="SYN-2"]').click();
    expect(p.last("timer")).toEqual({ type: "timer", key: "SYN-2" });
    expect(p.posted.some((m) => m.type === "open")).toBe(false);
  });
  it("says when there is nothing", () => {
    const p = open();
    p.send({ type: "screen", screen: "mine" });
    p.send({ type: "mine", total: 0, shown: 0, groups: [] });
    expect(p.q("main").textContent).toContain("Nothing assigned to you.");
  });
});

describe("the list", () => {
  const items = [row("SYN-1", { title: "<img src=x onerror=alert(1)>" }), row("SYN-2")];
  function listed() {
    const p = open();
    p.send({ type: "screen", screen: "list" });
    p.send({ type: "list", items, total: 5, nextCursor: "c1" });
    return p;
  }
  it("draws rows as text, never as markup", () => {
    const p = listed();
    expect(p.d.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(p.d.querySelector("img")).toBeNull();
    expect(p.q("tbody").textContent).toContain("<img src=x");
    expect(p.q("main").textContent).toContain("Showing 2 of 5");
  });
  it("sorts when a header is clicked and flips on a second click", () => {
    const p = listed();
    p.q<HTMLElement>('th[data-sort="title"]').click();
    expect(p.last("list")).toMatchObject({ filters: { sort: "title", order: "asc" } });
    p.q<HTMLElement>('th[data-sort="title"]').click();
    expect(p.last("list")).toMatchObject({ filters: { sort: "title", order: "desc" } });
  });
  it("sends filters as they change, and keeps the typing when results arrive", () => {
    vi.useFakeTimers();
    const p = listed();
    const box = p.q<HTMLInputElement>('[data-filter="q"]');
    box.focus(); box.value = "log";
    box.dispatchEvent(new p.w.Event("input", { bubbles: true }));
    vi.advanceTimersByTime(400);
    expect(p.last("list")).toMatchObject({ filters: { q: "log" } });
    p.send({ type: "list", items: [row("SYN-9")], total: 1, nextCursor: null });
    expect(p.q<HTMLInputElement>('[data-filter="q"]').value).toBe("log");
    expect(p.q("tbody").textContent).toContain("SYN-9");
    const type = p.q<HTMLSelectElement>('[data-filter="type"]');
    type.value = "BUG"; type.dispatchEvent(new p.w.Event("input", { bubbles: true }));
    vi.advanceTimersByTime(1);
    expect(p.last("list")).toMatchObject({ filters: { q: "log", type: "BUG" } });
    vi.useRealTimers();
  });
  it("loads more and appends", () => {
    const p = listed();
    p.q<HTMLElement>('[data-action="more"]').click();
    expect(p.last("list")).toMatchObject({ cursor: "c1" });
    p.send({ type: "list", append: true, items: [row("SYN-3")], total: 5, nextCursor: null });
    expect(p.d.querySelectorAll("tbody tr")).toHaveLength(3);
    expect(p.d.querySelector('[data-action="more"]')).toBeNull();
  });
  it("offers saved views when there are some", () => {
    expect(listed().d.querySelector('[data-filter="view"]')).not.toBeNull();
  });
});

describe("the board", () => {
  const data = {
    type: "board", canMove: true,
    columns: [
      { id: "todo", name: "To do", total: 2, wipLimit: null, hasMore: false, tasks: [row("SYN-1"), row("SYN-2")] },
      { id: "doing", name: "Doing", total: 3, wipLimit: 2, hasMore: false, tasks: [row("SYN-3")] },
      { id: "done", name: "Done", total: 0, wipLimit: null, hasMore: false, tasks: [] },
    ],
  };
  function boarded(canMove = true) {
    const p = open();
    p.send({ ...data, canMove });
    return p;
  }
  const card = (p: ReturnType<typeof open>, key: string) => p.q<HTMLElement>(`.bcard[data-key="${key}"]`);
  const col = (p: ReturnType<typeof open>, id: string) => p.q<HTMLElement>(`.col[data-status="${id}"]`);
  const dragTo = (p: ReturnType<typeof open>, key: string, to: string, y: number) => {
    card(p, key).dispatchEvent(new p.w.Event("dragstart", { bubbles: true }));
    col(p, to).dispatchEvent(new p.w.Event("dragover", { bubbles: true, cancelable: true }));
    const drop = new p.w.Event("drop", { bubbles: true, cancelable: true }) as Event & { clientY: number };
    Object.defineProperty(drop, "clientY", { value: y });
    col(p, to).dispatchEvent(drop);
  };

  it("draws columns with counts and flags a column over its limit", () => {
    const p = boarded();
    expect([...p.d.querySelectorAll(".col h3")].map((h) => h.textContent)).toEqual(["To do (2)", "Doing (3/2)", "Done (0)"]);
    expect(p.d.querySelector(".col h3.overdue")?.textContent).toContain("Doing");
  });
  it("sends the column and place of a dropped card, measured against the other cards", () => {
    const p = boarded();
    const rect = (top: number) => ({ top, height: 40, bottom: top + 40, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} });
    card(p, "SYN-3").getBoundingClientRect = () => rect(100);
    dragTo(p, "SYN-1", "doing", 10); // above the middle of SYN-3
    expect(p.last("move")).toEqual({ type: "move", key: "SYN-1", statusId: "doing", index: 0 });
    dragTo(p, "SYN-1", "doing", 500); // below it
    expect(p.last("move")).toMatchObject({ index: 1 });
    dragTo(p, "SYN-1", "done", 0);
    expect(p.last("move")).toMatchObject({ statusId: "done", index: 0 });
  });
  it("does not count the dragged card when it moves inside its own column", () => {
    const p = boarded();
    const rect = (top: number) => ({ top, height: 40, bottom: top + 40, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} });
    card(p, "SYN-1").getBoundingClientRect = () => rect(0);
    card(p, "SYN-2").getBoundingClientRect = () => rect(50);
    dragTo(p, "SYN-1", "todo", 500);
    expect(p.last("move")).toMatchObject({ key: "SYN-1", statusId: "todo", index: 1 }); // after SYN-2 (only other card)
  });
  it("moves with the keyboard: Alt+arrows between columns and within a column", () => {
    const p = boarded();
    const press = (key: string, k: string) => card(p, key).dispatchEvent(new p.w.KeyboardEvent("keydown", { key: k, altKey: true, bubbles: true, cancelable: true }));
    press("SYN-1", "ArrowRight");
    expect(p.last("move")).toEqual({ type: "move", key: "SYN-1", statusId: "doing", index: 1 });
    press("SYN-2", "ArrowUp");
    expect(p.last("move")).toEqual({ type: "move", key: "SYN-2", statusId: "todo", index: 0 });
    const count = p.posted.filter((m) => m.type === "move").length;
    press("SYN-1", "ArrowUp"); // already first: nothing to do
    press("SYN-3", "ArrowRight"); // into the empty last column is fine
    expect(p.last("move")).toMatchObject({ key: "SYN-3", statusId: "done", index: 0 });
    expect(p.posted.filter((m) => m.type === "move").length).toBe(count + 1);
  });
  it("cannot be moved by someone who cannot edit", () => {
    const p = boarded(false);
    expect(card(p, "SYN-1").getAttribute("draggable")).toBeNull();
    card(p, "SYN-1").dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true }));
    dragTo(p, "SYN-1", "doing", 0);
    expect(p.posted.some((m) => m.type === "move")).toBe(false);
  });
  it("holds a refresh that arrives during a drag until the drag is over", () => {
    const p = boarded();
    card(p, "SYN-1").dispatchEvent(new p.w.Event("dragstart", { bubbles: true }));
    p.send({ ...data, columns: [{ ...data.columns[0], tasks: [row("SYN-7")] }, data.columns[1], data.columns[2]] });
    expect(card(p, "SYN-1")).not.toBeNull(); // not redrawn under the cursor
    expect(p.d.querySelector('.bcard[data-key="SYN-7"]')).toBeNull();
    card(p, "SYN-1").dispatchEvent(new p.w.Event("dragend", { bubbles: true }));
    expect(p.d.querySelector('.bcard[data-key="SYN-7"]')).not.toBeNull();
  });
  it("opens a card on click and keeps focus on it when the board refreshes", () => {
    const p = boarded();
    card(p, "SYN-2").focus();
    card(p, "SYN-2").click();
    expect(p.last("open")).toEqual({ type: "open", key: "SYN-2" });
    p.send(data);
    expect(p.d.activeElement?.getAttribute("data-key")).toBe("SYN-2");
  });
});

describe("backlog and sprints", () => {
  const lists = [
    { id: "sp1", name: "Sprint 1", state: "ACTIVE", total: 1, hasMore: false, tasks: [row("SYN-1")] },
    { id: "backlog", name: "Backlog", state: "", total: 2, hasMore: false, tasks: [row("SYN-2"), row("SYN-3")] },
  ];
  it("moves tasks between sprint and backlog with the backlog's own message, by drag and by keyboard", () => {
    const p = open();
    p.send({ type: "screen", screen: "backlog" });
    p.send({ type: "backlog", canMove: true, canEdit: true, lists });
    expect(p.d.querySelectorAll(".col")).toHaveLength(2);
    const c = p.q<HTMLElement>('.bcard[data-key="SYN-1"]');
    c.dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true, cancelable: true }));
    expect(p.posted.some((m) => m.type === "backlogMove" || m.type === "move")).toBe(false); // only one card in its list: nowhere to go
    p.q<HTMLElement>('.bcard[data-key="SYN-2"]').dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true, cancelable: true }));
    expect(p.last("backlogMove")).toEqual({ type: "backlogMove", key: "SYN-2", statusId: "backlog", index: 1 });
    expect(p.posted.some((m) => m.type === "move")).toBe(false);
  });
  it("offers New sprint only to people who can edit", () => {
    const p = open();
    p.send({ type: "screen", screen: "backlog" });
    p.send({ type: "backlog", canMove: false, canEdit: false, lists });
    expect(p.d.querySelector('[data-action="sprint-new"]')).toBeNull();
    expect(p.q(".bcard").getAttribute("draggable")).toBeNull();
  });
  it("shows sprint actions that fit the sprint's state", () => {
    const p = open();
    p.send({ type: "screen", screen: "sprints" });
    p.send({ type: "sprints", canEdit: true, sprints: [
      { id: "a", name: "Active one", state: "ACTIVE", goal: "ship", dates: "2026-12-01 – 2026-12-14", summary: "1 of 3 tasks done" },
      { id: "b", name: "Planned one", state: "PLANNED", goal: "", dates: "", summary: "" },
      { id: "c", name: "Old", state: "COMPLETED", goal: "", dates: "", summary: "" },
    ] });
    const has = (a: string, id: string) => !!p.d.querySelector(`[data-action="${a}"][data-id="${id}"]`);
    expect([has("sprint-start", "b"), has("sprint-complete", "a"), has("sprint-delete", "a"), has("sprint-delete", "b"), has("sprint-start", "a")]).toEqual([true, true, false, true, false]);
    p.q<HTMLElement>('[data-action="sprint-complete"]').click();
    expect(p.last("act")).toEqual({ type: "act", action: "sprint-complete", id: "a" });
  });
});

describe("epics, calendar, search and notifications", () => {
  it("shows epic progress and opens an epic", () => {
    const p = open();
    p.send({ type: "screen", screen: "epics" });
    p.send({ type: "epics", epics: [{ key: "SYN-5", title: "Big", count: 4, done: 1, progress: 25, due: "2026-12-30" }] });
    expect(p.q("main").textContent).toContain("1 of 4 done");
    expect(p.q<HTMLElement>(".bar i").style.width).toBe("25%");
    p.q<HTMLElement>('[data-key="SYN-5"]').click();
    expect(p.last("open")).toEqual({ type: "open", key: "SYN-5" });
  });
  it("draws a month, moves between months and opens a task from a day", () => {
    const p = open();
    p.send({ type: "screen", screen: "calendar" });
    const weeks = [[1, 2, 3, 4, 5, 6, 7].map((n) => ({ day: n, inMonth: true, today: n === 3, tasks: n === 2 ? [{ key: "SYN-8", title: "<b>x</b>" }] : [] }))];
    p.send({ type: "calendar", title: "December 2026", more: "", weeks });
    expect(p.d.querySelectorAll(".cal .d")).toHaveLength(7);
    expect(p.d.querySelector(".cal .d.today")).not.toBeNull();
    expect(p.d.querySelector(".cal b")).toBeNull();
    p.q<HTMLElement>('[data-action="cal-next"]').click();
    expect(p.last("act")).toEqual({ type: "act", action: "cal-next", id: "" });
    p.q<HTMLElement>('button[data-key="SYN-8"]').click();
    expect(p.last("open")).toEqual({ type: "open", key: "SYN-8" });
  });
  it("searches as you type without losing the text, and says when nothing matches", () => {
    vi.useFakeTimers();
    const p = open();
    p.send({ type: "screen", screen: "search" });
    p.send({ type: "search", q: "" });
    const box = p.q<HTMLInputElement>("[data-search]");
    box.value = "login"; box.dispatchEvent(new p.w.Event("input", { bubbles: true }));
    vi.advanceTimersByTime(400);
    expect(p.last("search")).toEqual({ type: "search", q: "login" });
    p.send({ type: "search", q: "login", tasks: [{ key: "SYN-1", title: "Login bug", status: { name: "To do", color: "#fff" }, snippet: "" }] });
    expect(p.q<HTMLInputElement>("[data-search]").value).toBe("login");
    expect(p.q("#results").textContent).toContain("Login bug");
    p.send({ type: "search", q: "zzz" });
    expect(p.q("#results").textContent).toBe("Nothing found.");
    vi.useRealTimers();
  });
  it("groups every kind of result and sends the right message for each", () => {
    const p = open();
    p.send({ type: "screen", screen: "search" });
    p.send({ type: "search", q: "x",
      tasks: [{ key: "SYN-1", title: "T", status: { name: "s", color: "" }, snippet: "" }], comments: [{ taskKey: "SYN-2", snippet: "<b>hi</b>", authorName: "Bea" }],
      projects: [{ id: "p9", key: "WEB", name: "Web" }], channels: [{ id: "c1", name: "general" }], messages: [{ channelId: "c2", channelName: "dev", snippet: "deploy now", authorName: "Ann" }], people: [{ userId: "u7", name: "Cy", email: "cy@x.test" }] });
    expect([...p.d.querySelectorAll("#results h2")].map((h) => h.textContent)).toEqual(["Tasks (1)", "Comments (1)", "Projects (1)", "Chats (1)", "Messages (1)", "People (1)"]);
    expect(p.d.querySelector("#results b")).toBeNull();
    p.q<HTMLElement>('[data-key="SYN-2"]').click(); expect(p.last("open")).toEqual({ type: "open", key: "SYN-2" });
    p.q<HTMLElement>('[data-project="p9"]').click(); expect(p.last("openProject")).toEqual({ type: "openProject", id: "p9" });
    p.q<HTMLElement>('[data-channel="c2"]').click(); expect(p.last("openChat")).toEqual({ type: "openChat", id: "c2" });
    p.q<HTMLElement>('[data-person="u7"]').dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); expect(p.last("personTasks")).toEqual({ type: "personTasks", id: "u7" });
  });
  it("shows a person's filter on the list, and the project chosen in search in the switcher", () => {
    const p = open();
    p.send({ type: "screen", screen: "list" });
    p.send({ type: "list", filters: { assignee: "u7" }, items: [row("SYN-1")], total: 1, nextCursor: null });
    expect(p.q<HTMLSelectElement>('[data-filter="assignee"]').value).toBe("u7");
    p.send({ type: "setProject", projectId: "p2" });
    expect(p.q<HTMLSelectElement>("#project").value).toBe("p2");
  });
  it("lists notifications, marks one read by opening it, and marks all read", () => {
    const p = open();
    p.send({ type: "screen", screen: "notifications" });
    p.send({ type: "notifications", unread: 1, items: [{ id: "n1", title: "Bea assigned you", body: "", read: false, taskKey: "SYN-4", age: "5m" }, { id: "n2", title: "Old", body: "", read: true, taskKey: "", age: "2d" }] });
    expect(p.d.querySelectorAll(".row.unread")).toHaveLength(1);
    p.q<HTMLElement>('[data-notif="n1"]').click();
    expect(p.last("notification")).toEqual({ type: "notification", id: "n1", key: "SYN-4" });
    expect(p.posted.some((m) => m.type === "open")).toBe(false); // the extension opens it after marking it read
    p.q<HTMLElement>('[data-action="read-all"]').click();
    expect(p.last("act")).toEqual({ type: "act", action: "read-all", id: "" });
    p.q<HTMLElement>('[data-notif="n2"]').dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(p.posted.filter((m) => m.type === "notification")).toHaveLength(2);
  });
});

describe("timeline, roadmap, releases and reports", () => {
  it("draws timeline bars where the data says, with a today line, and hostile titles stay text", () => {
    const p = open();
    p.send({ type: "screen", screen: "timeline" });
    p.send({ type: "timeline", zoom: "week", title: "Dec 7 – Jan 3", today: 7.1, hidden: 2, marks: [{ label: "Dec 2026", at: 0 }], rows: [
      { key: "SYN-1", title: "<img src=x>", left: 10, width: 20, clippedStart: false, clippedEnd: true, milestone: false },
      { key: "SYN-2", title: "Due", left: 50, width: 1, clippedStart: false, clippedEnd: false, milestone: true },
    ] });
    expect(p.d.querySelectorAll(".tl .line")).toHaveLength(2);
    expect(p.d.querySelector("img")).toBeNull();
    expect(p.q<HTMLElement>(".tl .b").style.left).toBe("10%");
    expect(p.q<HTMLElement>(".tl .b").style.width).toBe("20%");
    expect(p.d.querySelector(".tl .today")).not.toBeNull();
    expect(p.d.querySelector(".tl .b.ms")).not.toBeNull();
    expect(p.q("main").textContent).toContain("2 task(s) have no dates");
    p.q<HTMLElement>('[data-action="tl-month"]').click();
    expect(p.last("act")).toEqual({ type: "act", action: "tl-month", id: "" });
    p.q<HTMLElement>('.name[data-key="SYN-2"]').click();
    expect(p.last("open")).toEqual({ type: "open", key: "SYN-2" });
  });
  it("shows the roadmap with progress and an empty state", () => {
    const p = open();
    p.send({ type: "screen", screen: "roadmap" });
    p.send({ type: "roadmap", items: [{ kind: "release", id: "r", name: "1.0", status: "unreleased", date: "2026-12-20", total: 4, done: 3 }] });
    expect(p.q("main").textContent).toContain("3 of 4 done");
    expect(p.q<HTMLElement>(".bar i").style.width).toBe("75%");
    p.send({ type: "roadmap", items: [] });
    expect(p.q("main").textContent).toBe("No releases or milestones.");
  });
  it("offers Ship only on unreleased releases, and only to editors; shows notes", () => {
    const p = open();
    p.send({ type: "screen", screen: "releases" });
    const releases = [{ id: "a", name: "1.0", status: "unreleased", date: "", total: 2, done: 1 }, { id: "b", name: "0.9", status: "released", date: "2026-11-01", total: 3, done: 3 }];
    p.send({ type: "releases", canEdit: true, releases, notes: { name: "0.9", unfinished: 1, sections: [{ title: "Features", tasks: [{ key: "SYN-3", title: "Thing" }] }] } });
    expect(p.d.querySelector('[data-action="release-ship"][data-id="a"]')).not.toBeNull();
    expect(p.d.querySelector('[data-action="release-ship"][data-id="b"]')).toBeNull();
    expect(p.q("main").textContent).toContain("Release notes: 0.9");
    expect(p.q("main").textContent).toContain("1 task(s) not done yet.");
    p.q<HTMLElement>('[data-action="release-notes"][data-id="a"]').click();
    expect(p.last("act")).toEqual({ type: "act", action: "release-notes", id: "a" });
    p.send({ type: "releases", canEdit: false, releases, notes: null });
    expect(p.d.querySelector('[data-action="release-ship"]')).toBeNull();
    expect(p.d.querySelector('[data-action="release-new"]')).toBeNull();
  });
  it("draws report bars in proportion and lists overdue tasks", () => {
    const p = open();
    p.send({ type: "screen", screen: "reports" });
    p.send({ type: "reports", velocity: { unit: "points", average: 10, recent: 12, sprints: [{ name: "S1", committed: 20, completed: 10 }] },
      flow: { days: 30, created: 5, resolved: 3, openNow: 9, points: [{ date: "2026-12-01", created: 2, resolved: 0 }, { date: "2026-12-02", created: 0, resolved: 0 }] },
      workload: [{ name: "Ann", open: 4, overdue: 1, done: 2 }], overdue: [{ key: "SYN-9", title: "Late", days: 3, assignees: ["Ann"] }] });
    const widths = [...p.d.querySelectorAll<HTMLElement>(".hb .t i")].map((i) => i.style.width);
    expect(widths.slice(0, 2)).toEqual(["100%", "50%"]);
    expect(p.q("main").textContent).toContain("Average 10 points, recent 12.");
    expect(p.q("main").textContent).toContain("5 created, 3 resolved, 9 open now.");
    expect(p.q("main").textContent).not.toContain("2026-12-02"); // quiet days are left out
    p.q<HTMLElement>('.row[data-key="SYN-9"]').click();
    expect(p.last("open")).toEqual({ type: "open", key: "SYN-9" });
  });
});

describe("tabs, offline note and more rows", () => {
  it("groups the tabs, and every screen has one", () => {
    const p = open();
    expect([...p.d.querySelectorAll(".grp")].map((g) => g.textContent)).toEqual(["Work", "Plan", "Insight"]);
    expect([...p.d.querySelectorAll("[role=tab]")].map((t) => (t as HTMLElement).dataset.screen)).toEqual(["home", "mine", "list", "board", "backlog", "sprints", "epics", "calendar", "timeline", "roadmap", "releases", "reports", "chat", "search", "notifications"]);
  });
  it("tells when the data is a saved copy, and clears the note when fresh data arrives", () => {
    const p = open();
    p.send({ type: "screen", screen: "mine" });
    p.send({ type: "mine", total: 0, shown: 0, groups: [], staleSince: Date.UTC(2026, 11, 6, 10, 42) });
    expect(p.q<HTMLElement>("#offline").hidden).toBe(false);
    expect(p.q("#offline").textContent).toContain("Offline: showing data from");
    p.send({ type: "mine", total: 0, shown: 0, groups: [] });
    expect(p.q<HTMLElement>("#offline").hidden).toBe(true);
  });
  it("offers Show more on a long board column until the limit, and Load more tasks on the timeline", () => {
    const p = open();
    const col = { id: "todo", name: "To do", total: 120, wipLimit: null, hasMore: true, tasks: [row("SYN-1")] };
    p.send({ type: "board", canMove: true, canMore: true, columns: [col] });
    p.q<HTMLElement>('[data-action="board-more"]').click();
    expect(p.last("act")).toEqual({ type: "act", action: "board-more", id: "" });
    p.send({ type: "board", canMove: true, canMore: false, columns: [col] });
    expect(p.d.querySelector('[data-action="board-more"]')).toBeNull();
    expect(p.q("main").textContent).toContain("Narrow it down in the list screen.");
    p.send({ type: "screen", screen: "timeline" });
    p.send({ type: "timeline", zoom: "week", title: "t", today: null, hidden: 0, more: true, marks: [], rows: [] });
    p.q<HTMLElement>('[data-action="tl-more"]').click();
    expect(p.last("act")).toEqual({ type: "act", action: "tl-more", id: "" });
  });
  it("lists chats by group with unread counts and opens one", () => {
    const p = open();
    p.send({ type: "screen", screen: "chat" });
    p.send({ type: "chat", groups: [{ title: "Channels", chats: [{ id: "c1", title: "# general", unread: 3, mentions: 1 }] }, { title: "Direct messages", chats: [{ id: "c2", title: "Bea", unread: 0, mentions: 0 }] }] });
    expect([...p.d.querySelectorAll("h2")].map((h) => h.textContent)).toEqual(["Channels", "Direct messages"]);
    expect(p.q("main").textContent).toContain("3 unread");
    p.q<HTMLElement>('[data-channel="c1"]').click();
    expect(p.last("openChat")).toEqual({ type: "openChat", id: "c1" });
    p.send({ type: "chat", groups: [] });
    expect(p.q("main").textContent).toBe("No chats yet.");
  });
});

describe("charts and release editing", () => {
  it("draws the burndown only on the active sprint", () => {
    const p = open();
    p.send({ type: "screen", screen: "sprints" });
    const sprints = [{ id: "a", name: "Active", state: "ACTIVE", goal: "", dates: "", summary: "" }, { id: "b", name: "Planned", state: "PLANNED", goal: "", dates: "", summary: "" }];
    p.send({ type: "sprints", canEdit: true, burndownFor: "a", sprints, burndown: { max: 10, ideal: [{ x: 0, y: 10 }, { x: 1, y: 0 }], actual: [{ x: 0, y: 10 }, { x: 0.5, y: 7 }] } });
    expect(p.d.querySelectorAll("svg.chart")).toHaveLength(1);
    expect(p.q("svg polyline.ideal").getAttribute("points")).toBe("6.0,6.0 594.0,114.0");
    expect(p.q("svg polyline.actual").getAttribute("points")?.split(" ")).toHaveLength(2);
    expect(p.q("svg").getAttribute("role")).toBe("img");
    p.send({ type: "sprints", canEdit: true, burndownFor: "", burndown: null, sprints });
    expect(p.d.querySelector("svg")).toBeNull();
  });
  it("draws cumulative flow as stacked columns and switches the range", () => {
    const p = open();
    p.send({ type: "screen", screen: "reports" });
    p.send({ type: "reports", range: 30, velocity: { unit: "points", average: 0, recent: 0, sprints: [] },
      cumulative: [{ date: "d1", todo: 5, inProgress: 3, done: 2 }, { date: "d2", todo: 3, inProgress: 3, done: 4 }],
      flow: { days: 30, created: 0, resolved: 0, openNow: 0, points: [] }, workload: [], overdue: [] });
    expect(p.d.querySelectorAll("svg rect")).toHaveLength(6);
    expect(p.q('button[aria-pressed="true"]').textContent).toBe("30 days");
    p.q<HTMLElement>('[data-action="range-90"]').click();
    expect(p.last("act")).toEqual({ type: "act", action: "range-90", id: "" });
  });
  it("shows Edit and Archive on unreleased releases, Unarchive on archived ones, nothing on shipped ones", () => {
    const p = open();
    p.send({ type: "screen", screen: "releases" });
    p.send({ type: "releases", canEdit: true, notes: null, releases: [
      { id: "u", name: "1.0", status: "unreleased", date: "", total: 0, done: 0 }, { id: "a", name: "0.8", status: "archived", date: "", total: 0, done: 0 }, { id: "r", name: "0.9", status: "released", date: "", total: 0, done: 0 }] });
    const has = (a: string, id: string) => !!p.d.querySelector(`[data-action="${a}"][data-id="${id}"]`);
    expect([has("release-edit", "u"), has("release-archive", "u"), has("release-unarchive", "a"), has("release-archive", "a"), has("release-edit", "r"), has("release-archive", "r"), has("release-ship", "a")]).toEqual([true, true, true, false, false, false, false]);
  });
  it("offers milestones to edit, close and reopen, only to editors", () => {
    const p = open();
    p.send({ type: "screen", screen: "roadmap" });
    const items = [{ kind: "milestone", id: "m1", name: "Beta", status: "open", date: "", total: 2, done: 1 }, { kind: "milestone", id: "m2", name: "Alpha", status: "closed", date: "", total: 1, done: 1 }, { kind: "release", id: "r", name: "1.0", status: "unreleased", date: "", total: 0, done: 0 }];
    p.send({ type: "roadmap", canEdit: true, items });
    const has = (a: string, id: string) => !!p.d.querySelector(`[data-action="${a}"][data-id="${id}"]`);
    expect([has("milestone-close", "m1"), has("milestone-reopen", "m2"), has("milestone-edit", "m1"), has("milestone-edit", "r")]).toEqual([true, true, true, false]);
    expect(p.d.querySelector('[data-action="milestone-new"]')).not.toBeNull();
    p.send({ type: "roadmap", canEdit: false, items });
    expect(p.d.querySelector('[data-action="milestone-new"],[data-action="milestone-edit"]')).toBeNull();
  });
});

describe("hostile data and errors", () => {
  it("never turns server text into markup, in any screen, and ignores bad colors", () => {
    const p = open();
    const evil = "<script>alert(1)</script>";
    p.send({ type: "screen", screen: "home" });
    p.send({ type: "home", timer: evil, counts: evil, projects: [{ key: evil, name: evil, open: 1, done: 1, overdue: 0 }], mine: [row("SYN-1", { title: evil, status: { name: evil, color: "red;background:url(x)", category: "TODO" } })], recent: [] });
    expect(p.d.querySelectorAll("script")).toHaveLength(1);
    expect(p.q("main").textContent).toContain(evil);
    expect(p.d.querySelector<HTMLElement>(".pill")?.style.borderColor).toBe("");
  });
  it("shows an error message", () => {
    const p = open();
    p.send({ type: "error", message: "Could not load" });
    expect(p.q("main").textContent).toBe("Could not load");
    expect(p.q("main p").getAttribute("role")).toBe("alert");
  });
});

describe("rows from tasks", () => {
  it("turns a task into plain data", () => {
    const t = { id: "1", key: "SYN-1", number: 1, projectId: "p", projectKey: "SYN", title: "T", type: "BUG", status: { id: "s", name: "Doing", category: "IN_PROGRESS", color: "#fff" }, priority: "HIGH", assignees: [{ userId: "u", name: "Ann" }], labels: [{ id: "l", name: "api", color: "#000" }], sprint: null, estimate: null, timeEstimateMinutes: null, timeSpentMinutes: 0, dueDate: new Date(now - 3 * 86_400_000).toISOString(), parentId: null, subtaskCount: 4, subtaskDoneCount: 1, commentCount: 0, updatedAt: "2026-12-05T10:00:00Z" } as Task;
    expect(toRow(t, now)).toMatchObject({ key: "SYN-1", assignees: ["Ann"], overdue: true, due: "overdue 3d", subtasks: "1/4", updated: "2026-12-05", project: "SYN" });
    expect(toRow({ ...t, status: { ...t.status, category: "DONE" } }, now)).toMatchObject({ overdue: false, due: "" });
  });
});
