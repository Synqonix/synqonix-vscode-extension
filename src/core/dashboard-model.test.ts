import { describe, expect, it } from "vitest";
import type { Task } from "../api/types";
import { ago, applyMove, burndownSeries, thin, dropTarget, dueGroup, groupByDue, isNoop, listQuery, nextSort, overLimit, type BoardColumn } from "./dashboard-model";

const now = new Date(2026, 11, 6, 15, 0).getTime(); // Sunday 6 December 2026, local
const at = (d: number, h = 12) => new Date(2026, 11, d, h).toISOString();
const task = (key: string, extra: Partial<Task> = {}): Task => ({
  id: key, key, number: Number(key.split("-")[1]), projectId: "p", projectKey: key.split("-")[0], title: key, type: "TASK",
  status: { id: "s", name: "To do", category: "TODO", color: "#000" }, priority: "MEDIUM", assignees: [], labels: [], sprint: null,
  estimate: null, timeEstimateMinutes: null, timeSpentMinutes: 0, dueDate: null, parentId: null, subtaskCount: 0, subtaskDoneCount: 0, commentCount: 0, updatedAt: "", ...extra,
}) as Task;

describe("grouping by due date", () => {
  it("puts a date in the right group, comparing days not hours", () => {
    expect(dueGroup(null, now)).toBe("none");
    expect(dueGroup("garbage", now)).toBe("none");
    expect(dueGroup(at(5, 23), now)).toBe("overdue");
    expect(dueGroup(at(6, 0), now)).toBe("today"); // earlier today is not overdue
    expect(dueGroup(at(6, 23), now)).toBe("today");
    expect(dueGroup(at(7), now)).toBe("week");
    expect(dueGroup(at(12), now)).toBe("week");
    expect(dueGroup(at(13), now)).toBe("later");
  });
  it("crosses a year end", () => {
    const dec30 = new Date(2026, 11, 30, 10).getTime();
    expect(dueGroup(new Date(2027, 0, 3).toISOString(), dec30)).toBe("week");
    expect(dueGroup(new Date(2027, 0, 10).toISOString(), dec30)).toBe("later");
  });
  it("orders each group: in progress, then priority, then due date, then key; empty groups are left out", () => {
    const groups = groupByDue([
      task("A-3", { dueDate: at(8), priority: "LOW" }),
      task("A-2", { dueDate: at(8), priority: "URGENT" }),
      task("A-1", { dueDate: at(9), priority: "LOW", status: { id: "x", name: "Doing", category: "IN_PROGRESS", color: "" } }),
      task("A-4", { dueDate: at(1) }),
      task("A-5"),
    ], now);
    expect(groups.map((g) => g.id)).toEqual(["overdue", "week", "none"]);
    expect(groups[1].tasks.map((t) => t.key)).toEqual(["A-1", "A-2", "A-3"]);
  });
});

describe("chart series", () => {
  const ideal = [{ date: "2026-12-01", remaining: 10 }, { date: "2026-12-08", remaining: 5 }, { date: "2026-12-15", remaining: 0 }];
  it("puts the ideal line from the first day to the last, and actual points in between", () => {
    const r = burndownSeries(ideal, [{ at: "2026-12-01T09:00:00Z", remaining: 10 }, { at: "2026-12-08T12:00:00Z", remaining: 8 }, { at: "2026-12-20T00:00:00Z", remaining: 2 }]);
    expect(r.ideal.map((p) => [Math.round(p.x * 100), p.y])).toEqual([[0, 10], [47, 5], [93, 0]]);
    expect(r.actual[0].y).toBe(10);
    expect(r.actual[2].x).toBe(1); // after the end: clamped
    expect(r.max).toBe(10);
  });
  it("handles an empty sprint and unordered snapshots", () => {
    expect(burndownSeries([], [])).toEqual({ max: 0, ideal: [], actual: [] });
    const r = burndownSeries(ideal, [{ at: "2026-12-10T00:00:00Z", remaining: 3 }, { at: "2026-12-02T00:00:00Z", remaining: 9 }, { at: "nonsense", remaining: 1 }]);
    expect(r.actual.map((p) => p.y)).toEqual([9, 3]);
  });
  it("thins long series evenly and keeps the last point", () => {
    const pts = Array.from({ length: 100 }, (_, i) => i);
    const t = thin(pts, 10);
    expect(t).toHaveLength(10);
    expect(t.at(-1)).toBe(99);
    expect(thin([1, 2, 3], 10)).toEqual([1, 2, 3]);
  });
});

describe("how long ago", () => {
  it("is short and rounds down", () => {
    const at = (s: number) => new Date(now - s * 1000).toISOString();
    expect([at(5), at(90), at(7300), at(2 * 86_400 + 5), at(30 * 86_400)].map((x) => ago(x, now))).toEqual(["now", "1m", "2h", "2d", "Nov 6"]);
    expect(ago("nope", now)).toBe("");
    expect(ago(new Date(now + 5000).toISOString(), now)).toBe("now"); // clock skew
  });
});

describe("list query", () => {
  it("keeps good filters and drops everything else", () => {
    expect(listQuery({ q: "  login ", statusCategory: "DONE", assignee: "me", type: "BUG", priority: "HIGH" })).toEqual({
      q: "login", statusCategory: "DONE", assignee: "me", type: "BUG", priority: "HIGH", sort: "updatedAt", order: "desc",
    });
    expect(listQuery({ type: "HACK", priority: "x", assignee: "a b&c=d", statusCategory: "" as never, sort: "evil" as never, view: "../x" })).toEqual({ sort: "updatedAt", order: "desc" });
    expect(listQuery({ q: "x".repeat(500) }).q).toHaveLength(200);
  });
  it("chooses a sensible default direction", () => {
    expect(listQuery({ sort: "title" })).toMatchObject({ sort: "title", order: "asc" });
    expect(listQuery({ sort: "dueDate", order: "desc" })).toMatchObject({ order: "desc" });
  });
  it("flips direction on the same column and resets on another", () => {
    expect(nextSort({ sort: "title", order: "asc" }, "title")).toEqual({ sort: "title", order: "desc" });
    expect(nextSort({ sort: "title", order: "desc" }, "updatedAt")).toEqual({ sort: "updatedAt", order: "desc" });
    expect(nextSort({ sort: "updatedAt", order: "desc" }, "dueDate")).toEqual({ sort: "dueDate", order: "asc" });
  });
});

describe("board moves", () => {
  const cols: BoardColumn[] = [
    { statusId: "todo", tasks: [{ id: "1", key: "A-1" }, { id: "2", key: "A-2" }, { id: "3", key: "A-3" }] },
    { statusId: "doing", tasks: [{ id: "4", key: "A-4" }] },
    { statusId: "done", tasks: [] },
  ];
  it("places a drop next to a neighbour, or by status alone in an empty column", () => {
    expect(dropTarget(cols, "1", "done", 0)).toEqual({ statusId: "done" });
    expect(dropTarget(cols, "1", "doing", 0)).toEqual({ statusId: "doing", beforeId: "4" });
    expect(dropTarget(cols, "1", "doing", 1)).toEqual({ statusId: "doing", afterId: "4" });
    expect(dropTarget(cols, "1", "doing", 99)).toEqual({ statusId: "doing", afterId: "4" });
    expect(dropTarget(cols, "1", "doing", -3)).toEqual({ statusId: "doing", beforeId: "4" });
    expect(dropTarget(cols, "1", "nope", 0)).toBeUndefined();
  });
  it("ignores the dragged card when counting positions in its own column", () => {
    // Dragging A-1 to "after A-2": the column without A-1 is [2,3]; index 1 is before 3.
    expect(dropTarget(cols, "1", "todo", 1)).toEqual({ statusId: "todo", beforeId: "3" });
    expect(dropTarget(cols, "3", "todo", 5)).toEqual({ statusId: "todo", afterId: "2" });
  });
  it("shows the result at once", () => {
    const next = applyMove(cols.map((c) => ({ statusId: c.statusId, tasks: c.tasks })), "1", { statusId: "doing", beforeId: "4" });
    expect(next.map((c) => c.tasks.map((t) => t.id))).toEqual([["2", "3"], ["1", "4"], []]);
    const empty = applyMove(next, "4", { statusId: "done" });
    expect(empty.map((c) => c.tasks.map((t) => t.id))).toEqual([["2", "3"], ["1"], ["4"]]);
    expect(applyMove(cols, "missing", { statusId: "done" })).toBe(cols);
  });
  it("knows when a drop changes nothing", () => {
    expect(isNoop(cols, "2", { statusId: "todo", beforeId: "3" })).toBe(true);
    expect(isNoop(cols, "2", { statusId: "todo", afterId: "1" })).toBe(true);
    expect(isNoop(cols, "2", { statusId: "todo", afterId: "3" })).toBe(false);
    expect(isNoop(cols, "2", { statusId: "doing" })).toBe(false);
  });
  it("counts cards over a work-in-progress limit", () => {
    expect(overLimit(5, 3)).toBe(2);
    expect(overLimit(3, 3)).toBe(0);
    expect(overLimit(9, null)).toBe(0);
    expect(overLimit(9, 0)).toBe(0);
  });
});
