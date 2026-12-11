import { describe, expect, it } from "vitest";
import type { TaskDetail } from "../api/types";
import { editableValues, renderShell, renderTaskHtml, renderTaskParts, type TaskViewModel } from "./task-view";

const model = (over: Partial<TaskDetail> = {}, extra: Partial<TaskViewModel> = {}): TaskViewModel => ({
  task: {
    key: "SYN-1", type: "BUG", title: "Fix <b>login</b>", status: { id: "s1", name: "To Do", category: "TODO", color: "" }, priority: "HIGH", estimate: 3, dueDate: null,
    timeSpentMinutes: 90, assignees: [{ userId: "u1", name: "Ann" }], description: "Steps:\n- one\n\n<script>alert(1)</script>", acceptanceCriteria: null, checklists: [], canEdit: true, labels: [], sprint: null, timeEstimateMinutes: null, subtasks: [], subtaskDoneCount: 0, relations: [], attachments: [], parent: null, startDate: null, ...over,
  } as never,
  statuses: [{ id: "s1", name: "To Do" }, { id: "s2", name: "Done" }] as never, comments: [], activity: [], github: null, names: new Map([["u1", "Ann"]]),
  timerRunning: false, now: Date.parse("2026-03-10T00:00:00Z"), webUrl: "http://localhost:3000", ...extra,
});

describe("task page", () => {
  it("escapes everything that came from the server", () => {
    const html = renderTaskHtml(model(), "N0NCE", "vscode-resource:");
    expect(html).toContain("Fix &lt;b&gt;login&lt;/b&gt;");
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    // only our own script block carries the nonce; nothing from task text can become a tag
    expect([...html.matchAll(/<script/g)]).toHaveLength(1);
  });

  it("locks the page down with a nonce-based policy", () => {
    const html = renderTaskHtml(model(), "abc123", "vscode-resource:");
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("script-src 'nonce-abc123'");
    expect(html).not.toMatch(/unsafe-inline|unsafe-eval/);
    expect(html.match(/<script nonce="abc123">/g)).toHaveLength(1);
  });

  it("shows meta, status choices and comments, and hides editing for read-only users", () => {
    const html = renderTaskHtml(model({}, {
      comments: [{ id: "c", authorId: "u1", body: "Looks **good**", edited: true, createdAt: "2026-03-09T10:00:00Z", editedAt: null }] as never,
    }), "n", "x");
    expect(html).toContain("To Do · 3 pt · 1h 30m logged · Ann");
    expect(html).toContain('<option value="s1" selected>To Do</option>');
    expect(html).toContain("Ann · ");
    expect(html).toContain("Looks <strong>good</strong>");
    expect(html).toContain("Start working");
    const ro = renderTaskHtml(model({ canEdit: false }), "n", "x");
    expect(ro).not.toContain("Start working");
    expect(ro).not.toContain('id="comment"');
    expect(ro).toContain("<select id=\"status\" disabled>");
  });

  it("only links https URLs from GitHub data", () => {
    const html = renderTaskHtml(model({}, {
      github: { pullRequests: [{ number: 5, title: "Fix", state: "OPEN", draft: false, url: "javascript:alert(1)", ci: "SUCCESS", reviewState: "APPROVED" }], branches: [{ name: "syn-1-x", url: "https://github.com/a/b/tree/syn-1-x" }], commits: [] } as never,
    }), "n", "x");
    expect(html).not.toContain('href="javascript');
    expect(html).toContain('<a href="https://github.com/a/b/tree/syn-1-x">syn-1-x</a>');
    expect(html).toContain("checks success");
  });

  it("offers to stop a running timer, or to move one running elsewhere", () => {
    expect(renderTaskHtml(model({}, { timerRunning: true }), "n", "x")).toContain("Stop timer");
    expect(renderTaskHtml(model({}, { timerElsewhere: true }), "n", "x")).toContain("Switch timer here");
    expect(renderTaskHtml(model(), "n", "x")).toContain("Start timer");
  });

  it("offers the branch, pull request and time actions to people who can edit", () => {
    const html = renderTaskHtml(model(), "n", "x");
    for (const a of ["createBranch", "openPr", "logTime"]) expect(html).toContain(`data-action="${a}"`);
    expect(renderTaskHtml(model({ canEdit: false }), "n", "x")).not.toContain('data-action="createBranch"');
  });

  it("keeps the comment box out of the parts that are replaced on updates, so typing is never lost", () => {
    const m = model({}, { comments: [{ id: "c", authorId: "u1", body: "hello", edited: false, createdAt: "2026-03-09T10:00:00Z", editedAt: null }] as never });
    const { top, activity, values } = renderTaskParts(m);
    expect(top).toContain("hello");
    expect(top).not.toContain('id="comment"');
    expect(activity).not.toContain('id="comment"');
    const page = renderShell(true, top, activity, values, "n", "x");
    expect([...page.matchAll(/id="comment"/g)]).toHaveLength(1);
    expect(page).toContain('id="top"');
    expect(page).toContain('m.type === "render"');
    // Whole page equals shell plus parts.
    expect(renderTaskHtml(m, "n", "x")).toBe(page);
  });

  it("has no comment box for people who cannot edit", () => {
    expect(renderShell(false, "t", "a", {}, "n", "x")).not.toContain('id="comment"');
  });
});

describe("editing in the task page", () => {
  const comment = (over = {}) => ({ id: "c1", authorId: "u1", body: "mine", edited: false, createdAt: "2026-03-09T10:00:00Z", editedAt: null, ...over });

  it("lists the text that can be edited, by field, so the page can tell when someone else changed it", () => {
    const v = editableValues(model({ description: "d", acceptanceCriteria: "a" }, { comments: [comment(), comment({ id: "c2", authorId: "u2", body: "theirs" })] as never }));
    expect(v).toEqual({ title: "Fix <b>login</b>", description: "d", acceptanceCriteria: "a", "comment:c1": "mine", "comment:c2": "theirs" });
  });

  it("shows edit controls to people who can edit, and none to those who cannot", () => {
    const edit = renderTaskParts(model({ checklists: [{ id: "k", title: "DoD", items: [{ id: "i", text: "ship", done: false }] }] as never })).top;
    for (const a of ["editAssignees", "editLabels", "editSprint", "editTeam", "editDue", "editStart", "editEstimate", "editTimeEstimate", "addChecklist", "toggleItem", "deleteItem", "renameChecklist"]) expect(edit).toContain(`data-action="${a}"`);
    expect(edit).toContain('data-box="title"');
    expect(edit).toContain('data-add-item="k"');
    const ro = renderTaskParts(model({ canEdit: false, checklists: [{ id: "k", title: "DoD", items: [{ id: "i", text: "ship", done: true }] }] as never }), ).top;
    expect(ro).not.toMatch(/data-action="(edit|editDue|addChecklist|toggleItem|deleteItem)/);
    expect(ro).not.toContain("data-add-item");
    expect(ro).toContain("☑ ship");
  });

  it("lets people edit and delete only their own comments", () => {
    const m = model({}, { myId: "u1", comments: [comment(), comment({ id: "c2", authorId: "u2" })] as never });
    const top = renderTaskParts(m).top;
    expect(top).toContain('data-box="comment:c1"');
    expect(top).toContain('data-action="edit" data-field="comment:c1"');
    expect(top).toContain('data-comment="c1"');
    expect(top).not.toContain('data-action="edit" data-field="comment:c2"');
    expect(top).not.toContain('data-comment="c2"');
    expect(renderTaskParts(model({ canEdit: false }, { myId: "u1", comments: [comment()] as never })).top).not.toContain('data-comment="c1"');
  });

  it("shows checklist progress, ticked items and struck-through done items", () => {
    const top = renderTaskParts(model({ checklists: [{ id: "k", title: "DoD", items: [{ id: "a", text: "one", done: true }, { id: "b", text: "two", done: false }] }] as never })).top;
    expect(top).toContain("1/2");
    expect(top).toMatch(/class="item done"[^>]*><label><input type="checkbox"[^>]*checked/);
    expect(top).toMatch(/class="item"[^>]*><label><input type="checkbox"(?![^>]*checked)/);
  });

  it("shows subtasks, links, files, labels, sprint and dates", () => {
    const top = renderTaskParts(model({
      subtasks: [{ key: "SYN-2", title: "Sub", status: { name: "Done" } }], subtaskDoneCount: 1,
      relations: [{ id: "r", kind: "blocked_by", task: { key: "SYN-9", title: "Other", status: { name: "To Do" } } }],
      attachments: [{ id: "f", filename: "log.txt", size: 2048 }],
      labels: [{ id: "l", name: "backend", color: "#ff0000" }], sprint: { id: "sp", name: "Sprint 4", state: "ACTIVE" },
      dueDate: "2026-12-24T00:00:00.000Z", startDate: "2026-12-01T00:00:00.000Z", timeEstimateMinutes: 150, parent: { key: "SYN-0", title: "Epic" },
    } as never)).top;
    expect(top).toContain("Subtasks (1/1)");
    expect(top).toContain("Blocked by");
    expect(top).toContain('data-task="SYN-9"');
    expect(top).toContain("log.txt");
    expect(top).toContain("2 KB");
    expect(top).toContain("backend");
    expect(top).toContain("Sprint 4");
    expect(top).toContain("2026-12-24");
    expect(top).toContain("2026-12-01");
    expect(top).toContain("2h 30m");
    expect(top).toContain('data-task="SYN-0"');
  });

  it("escapes names, labels, sprints, files and relation titles", () => {
    const top = renderTaskParts(model({
      labels: [{ id: "l", name: "<img src=x onerror=1>", color: '"><script>' }], sprint: { id: "s", name: "<svg onload=1>", state: "ACTIVE" },
      attachments: [{ id: "f", filename: '"><script>x</script>', size: 1 }],
      relations: [{ id: "r", kind: "<b>", task: { key: "SYN-9", title: "<script>1</script>", status: { name: "<i>" } } }],
    } as never)).top;
    expect(top).not.toMatch(/<script|<img|<svg|<b>|<i>/);
  });

  it("carries the edit values into the page safely (they cannot close the script block)", () => {
    const page = renderShell(true, "t", "a", { title: "</script><script>alert(1)</script>" }, "n", "x");
    expect([...page.matchAll(/<script/g)]).toHaveLength(1);
    expect(page).toContain("\\u003c/script>");
  });
});

describe("the script inside the task page", () => {
  const values = { title: "Old title", description: "old", "comment:c1": "hi" };
  const page = renderShell(true, '<div data-field="title"><h1>Old title</h1></div>', "", values, "n", "x");
  const script = /<script nonce="n">([\s\S]*)<\/script>/.exec(page)![1];

  it("is valid JavaScript", () => {
    expect(() => new Function("acquireVsCodeApi", "document", "window", "CSS", script)).not.toThrow();
  });
});

describe("subtasks, links and files", () => {
  const rel = { id: "r1", kind: "blocks", task: { id: "t2", key: "SYN-2", title: "<i>Other</i>", type: "TASK", status: { id: "s", name: "To Do", category: "TODO", color: "" } } };
  const att = { id: "a1", filename: "<b>spec</b>.pdf", mimeType: "application/pdf", size: 2048, uploaderId: null, createdAt: "" };
  it("offers adding and removing to people who can edit, even when the lists are empty", () => {
    const top = renderTaskParts(model()).top;
    for (const a of ["addSubtask", "addLink", "attachFile"]) expect(top).toContain(`data-action="${a}"`);
    const filled = renderTaskParts(model({ relations: [rel], attachments: [att] } as never)).top;
    expect(filled).toContain('data-action="removeLink" data-relation="r1"');
    expect(filled).toContain('data-action="deleteFile" data-attachment="a1"');
    expect(filled).not.toContain("<i>Other</i>");
    expect(filled).not.toContain("<b>spec</b>");
  });
  it("shows them read-only to everyone else, and hides empty sections", () => {
    const ro = renderTaskParts(model({ canEdit: false })).top;
    expect(ro).not.toMatch(/data-action="(addSubtask|addLink|attachFile)"/);
    expect(ro).not.toContain("Linked tasks");
    const roFilled = renderTaskParts(model({ canEdit: false, relations: [rel], attachments: [att] } as never)).top;
    expect(roFilled).toContain("Linked tasks");
    expect(roFilled).not.toMatch(/data-action="(removeLink|deleteFile)"/);
    expect(roFilled).toContain('data-action="download"');
  });
  it("does not offer subtasks on a subtask or an epic", () => {
    expect(renderTaskParts(model({ type: "SUBTASK" })).top).not.toContain('data-action="addSubtask"');
    expect(renderTaskParts(model({ type: "EPIC" })).top).not.toContain('data-action="addSubtask"');
  });
});
