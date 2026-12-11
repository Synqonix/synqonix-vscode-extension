import { describe, expect, it } from "vitest";
import { covers, describeSelection, parseSelection, projectIdsOf, pruneSelection, scopeSearch, selectionCacheKey, selectionFrom, type ProjectRef } from "./selection";

const syn: ProjectRef = { id: "p1", key: "SYN", name: "Synqonix" };
const web: ProjectRef = { id: "p2", key: "WEB", name: "Website" };

describe("project selection", () => {
  it("reads saved values and ignores anything odd", () => {
    expect(parseSelection({ mode: "all" })).toEqual({ mode: "all" });
    expect(parseSelection({ mode: "some", projects: [syn, { id: 1 }, null] })).toEqual({ mode: "some", projects: [syn] });
    for (const bad of [undefined, null, 3, "all", {}, { mode: "some" }, { mode: "some", projects: [] }, { mode: "x" }]) expect(parseSelection(bad)).toBeUndefined();
  });

  it("keeps at most 20 projects, and no ticks means no selection", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ id: `p${i}`, key: `K${i}`, name: `n${i}` }));
    expect(selectionFrom(false, many)).toMatchObject({ projects: expect.arrayContaining([]) });
    expect((selectionFrom(false, many) as { projects: unknown[] }).projects).toHaveLength(20);
    expect(selectionFrom(false, [])).toBeUndefined();
    expect(selectionFrom(true, [])).toEqual({ mode: "all" });
  });

  it("filters by id only when some projects are chosen", () => {
    expect(projectIdsOf({ mode: "all" })).toBeUndefined();
    expect(projectIdsOf({ mode: "some", projects: [syn, web] })).toEqual(["p1", "p2"]);
  });

  it("describes the choice", () => {
    expect(describeSelection(undefined)).toBe("No project selected");
    expect(describeSelection({ mode: "all" })).toBe("All projects");
    expect(describeSelection({ mode: "some", projects: [syn, web] })).toBe("SYN, WEB");
    expect(describeSelection({ mode: "some", projects: [syn, web, syn, web] })).toBe("4 projects");
  });

  it("gives the same cache key whatever the order, and a different one per choice", () => {
    expect(selectionCacheKey({ mode: "some", projects: [web, syn] })).toBe(selectionCacheKey({ mode: "some", projects: [syn, web] }));
    expect(new Set([selectionCacheKey(undefined), selectionCacheKey({ mode: "all" }), selectionCacheKey({ mode: "some", projects: [syn] })]).size).toBe(3);
  });

  it("says what belongs to the selection; things without a project always do", () => {
    expect(covers({ mode: "some", projects: [syn] }, "p1")).toBe(true);
    expect(covers({ mode: "some", projects: [syn] }, "p2")).toBe(false);
    expect(covers({ mode: "all" }, "anything")).toBe(true);
    expect(covers(undefined, "p1")).toBe(false);
    expect(covers(undefined, null)).toBe(true);
    expect(covers({ mode: "some", projects: [syn] }, undefined)).toBe(true);
  });

  it("drops projects that are gone, and refreshes their names", () => {
    expect(pruneSelection({ mode: "some", projects: [syn, web] }, [{ ...web, name: "Site" }])).toEqual({ mode: "some", projects: [{ ...web, name: "Site" }] });
    expect(pruneSelection({ mode: "some", projects: [syn] }, [web])).toBeUndefined();
    expect(pruneSelection({ mode: "all" }, [])).toEqual({ mode: "all" });
    expect(pruneSelection(undefined, [syn])).toBeUndefined();
  });

  it("scopes a search to the chosen projects unless the user already named some", () => {
    expect(scopeSearch("login bug", { mode: "some", projects: [syn, web] })).toBe("project:SYN project:WEB login bug");
    expect(scopeSearch("assignee:me", { mode: "some", projects: [syn] })).toBe("project:SYN assignee:me");
    expect(scopeSearch("login", { mode: "all" })).toBe("login");
    expect(scopeSearch("login project:ops", { mode: "some", projects: [syn] })).toBe("login project:ops");
    expect(scopeSearch("login", undefined)).toBe("login");
  });
});
