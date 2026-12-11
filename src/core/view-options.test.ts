import { describe, expect, it } from "vitest";
import type { Task } from "./format";
import { applyView, matchesFilter, parseViewOptions } from "./view-options";

const t = (n: number, over: Partial<Task> = {}): Task =>
  ({ id: `i${n}`, key: `SYN-${n}`, number: n, projectKey: "SYN", title: `Task ${n}`, priority: "NONE", dueDate: null, updatedAt: `2026-01-0${n}`, status: { id: "s", name: "To Do", category: "TODO", color: "" }, type: "TASK", ...over }) as Task;

describe("task list view options", () => {
  it("reads saved values and falls back to defaults", () => {
    expect(parseViewOptions({ sort: "due", filter: "login" })).toEqual({ sort: "due", filter: "login" });
    for (const bad of [undefined, null, "x", { sort: "nope", filter: 3 }]) expect(parseViewOptions(bad)).toEqual({ sort: "default", filter: "" });
  });

  it("filters by every word, in key, title, status and priority", () => {
    const a = t(1, { title: "Fix login redirect", priority: "HIGH" });
    expect(matchesFilter(a, "")).toBe(true);
    expect(matchesFilter(a, "LOGIN fix")).toBe(true);
    expect(matchesFilter(a, "syn-1")).toBe(true);
    expect(matchesFilter(a, "high")).toBe(true);
    expect(matchesFilter(a, "login payment")).toBe(false);
  });

  it("sorts by the chosen order", () => {
    const list = [t(1, { priority: "LOW", dueDate: "2026-03-01" }), t(2, { priority: "URGENT" }), t(3, { priority: "HIGH", dueDate: "2026-02-01" })];
    const keys = (sort: "default" | "priority" | "due" | "updated" | "key") => applyView(list, { sort, filter: "" }).map((x) => x.key);
    expect(keys("priority")).toEqual(["SYN-2", "SYN-3", "SYN-1"]);
    expect(keys("due")).toEqual(["SYN-3", "SYN-1", "SYN-2"]);
    expect(keys("updated")).toEqual(["SYN-3", "SYN-2", "SYN-1"]);
    expect(keys("key")).toEqual(["SYN-1", "SYN-2", "SYN-3"]);
    expect(keys("default")).toEqual(["SYN-2", "SYN-3", "SYN-1"]);
  });

  it("does not change the list it is given", () => {
    const list = [t(2), t(1)];
    applyView(list, { sort: "key", filter: "" });
    expect(list.map((x) => x.key)).toEqual(["SYN-2", "SYN-1"]);
  });
});
