/**
 * Runs the task page's own script in a real DOM (jsdom): editing, conflicts, and the promise that an update never
 * discards what someone is typing. Nothing else would catch a mistake in that script before it reached an editor.
 */
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { renderShell, renderTaskParts, type TaskViewModel } from "./task-view";

const comment = { id: "c1", authorId: "u1", body: "my comment", edited: false, createdAt: "2026-03-09T10:00:00Z", editedAt: null };
const model = (over: Record<string, unknown> = {}, extra: Partial<TaskViewModel> = {}): TaskViewModel => ({
  task: {
    key: "SYN-1", type: "BUG", title: "Old title", status: { id: "s1", name: "To Do", category: "TODO", color: "" }, priority: "HIGH", estimate: null, dueDate: null,
    timeSpentMinutes: 0, assignees: [], description: "old description", acceptanceCriteria: null, checklists: [{ id: "k", title: "DoD", items: [{ id: "i", text: "ship", done: false }] }],
    canEdit: true, labels: [], sprint: null, timeEstimateMinutes: null, subtasks: [], subtaskDoneCount: 0, relations: [], attachments: [], parent: null, startDate: null, ...over,
  } as never,
  statuses: [{ id: "s1", name: "To Do" }] as never, comments: [comment] as never, activity: [], github: null, names: new Map([["u1", "Ann"]]), myId: "u1",
  timerRunning: false, now: Date.parse("2026-03-10T00:00:00Z"), webUrl: "http://localhost:3000", ...extra,
});

function open(m = model()) {
  const parts = renderTaskParts(m);
  const html = renderShell(true, parts.top, parts.activity, parts.values, "n", "x");
  const posted: Record<string, unknown>[] = [];
  const dom = new JSDOM(html, {
    runScripts: "dangerously", pretendToBeVisual: true,
    beforeParse(w) {
      (w as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({ postMessage: (x: Record<string, unknown>) => posted.push(x) });
      (w as unknown as { CSS: unknown }).CSS = { escape: (s: string) => s.replace(/[^\w-]/g, (c) => `\\${c}`) };
    },
  });
  const w = dom.window;
  const doc = w.document;
  const $ = <T extends Element = HTMLElement>(sel: string) => doc.querySelector<T>(sel);
  /** What the extension does after a change: send the new rendering. */
  const update = (next: TaskViewModel, extra: Record<string, unknown> = {}) => {
    const p = renderTaskParts(next);
    w.dispatchEvent(new w.MessageEvent("message", { data: { type: "render", ...p, ...extra } }));
  };
  const send = (data: Record<string, unknown>) => w.dispatchEvent(new w.MessageEvent("message", { data }));
  const click = (el: Element | null) => el!.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  const type = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => { el.value = v; el.dispatchEvent(new w.Event("input", { bubbles: true })); };
  return { w, doc, $, posted, update, send, click, type };
}

describe("editing a field in the task page", () => {
  it("opens an editor with the current text, saves what was typed, and closes once the save is confirmed", () => {
    const p = open();
    p.click(p.$('[data-action="edit"][data-field="description"]'));
    const box = p.$<HTMLTextAreaElement>('[data-editor="description"]')!;
    expect(box.value).toBe("old description");
    p.type(box, "new description");
    p.click(p.$('[data-box="description"] [data-role="save"]'));
    expect(p.posted).toContainEqual({ type: "saveField", field: "description", value: "new description" });
    expect(box.disabled).toBe(true); // being saved
    p.send({ type: "saved", field: "description" });
    p.update(model({ description: "new description" }));
    expect(p.$('[data-editor="description"]')).toBeNull();
    expect(p.$('[data-box="description"]')!.textContent).toContain("new description");
  });

  it("keeps the typed text, the editor and the cursor when the task changes meanwhile", () => {
    const p = open();
    p.click(p.$('[data-action="edit"][data-field="description"]'));
    let box = p.$<HTMLTextAreaElement>('[data-editor="description"]')!;
    p.type(box, "half written thou");
    box.focus(); box.setSelectionRange(4, 9);
    p.update(model({ description: "old description", title: "Renamed by someone else" })); // an unrelated field changed
    box = p.$<HTMLTextAreaElement>('[data-editor="description"]')!;
    expect(box.value).toBe("half written thou");
    expect(p.doc.activeElement).toBe(box);
    expect([box.selectionStart, box.selectionEnd]).toEqual([4, 9]);
    expect(p.$('[data-box="title"]')!.textContent).toContain("Renamed by someone else"); // the rest did update
    expect(p.$<HTMLElement>('[data-box="description"] [data-role="conflict"]')!.hidden).toBe(true);
  });

  it("names the person who changed the field when it is known, and falls back to someone else", () => {
    const p = open();
    p.click(p.$('[data-action="edit"][data-field="description"]'));
    p.type(p.$<HTMLTextAreaElement>('[data-editor="description"]')!, "mine");
    p.update(model({ description: "theirs" }), { changedBy: { description: "Bea" } });
    expect(p.$('[data-box="description"] [data-role="who"]')!.textContent).toBe("Changed by Bea while you were editing. ");
    p.update(model({ description: "theirs again" }), { changedBy: { title: "Cy" } }); // another field's author is not used
    expect(p.$('[data-box="description"] [data-role="who"]')!.textContent).toBe("Changed by someone else while you were editing. ");
    p.update(model({ description: "theirs three" }), { changedBy: { description: "<b>Eve</b>" } });
    expect(p.$('[data-box="description"] [data-role="who"] b')).toBeNull(); // names are text, never markup
  });

  it("warns when someone else changed the same field, and lets you keep yours or take theirs", () => {
    const p = open();
    p.click(p.$('[data-action="edit"][data-field="description"]'));
    p.type(p.$<HTMLTextAreaElement>('[data-editor="description"]')!, "mine");
    p.update(model({ description: "theirs" }));
    const warn = () => p.$<HTMLElement>('[data-box="description"] [data-role="conflict"]')!;
    expect(warn().hidden).toBe(false);
    expect(p.$<HTMLTextAreaElement>('[data-editor="description"]')!.value).toBe("mine"); // never replaced
    const buttons = [...warn().querySelectorAll("button")];
    p.click(buttons.find((b) => b.textContent === "Keep mine")!);
    expect(warn().hidden).toBe(true);
    expect(p.$<HTMLTextAreaElement>('[data-editor="description"]')!.value).toBe("mine");
    // Someone changes it again: warned again; this time take theirs.
    p.update(model({ description: "theirs again" }));
    expect(warn().hidden).toBe(false);
    p.click([...warn().querySelectorAll("button")].find((b) => b.textContent === "Use theirs")!);
    expect(p.$<HTMLTextAreaElement>('[data-editor="description"]')!.value).toBe("theirs again");
    expect(warn().hidden).toBe(true);
  });

  it("does not warn when someone saved exactly what you typed", () => {
    const p = open();
    p.click(p.$('[data-action="edit"][data-field="description"]'));
    p.type(p.$<HTMLTextAreaElement>('[data-editor="description"]')!, "same");
    p.update(model({ description: "same" }));
    expect(p.$<HTMLElement>('[data-box="description"] [data-role="conflict"]')!.hidden).toBe(true);
  });

  it("cancels back to what is shown, and Escape cancels too", () => {
    const p = open();
    p.click(p.$('[data-action="edit"][data-field="title"]'));
    const input = p.$<HTMLInputElement>('[data-editor="title"]')!;
    p.type(input, "Changed");
    input.dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(p.$('[data-editor="title"]')).toBeNull();
    expect(p.$('[data-box="title"]')!.textContent).toBe("Old title");
    expect(p.posted.some((m) => m.type === "saveField")).toBe(false);
  });

  it("saves the title with Enter, and refuses an empty title", () => {
    const p = open();
    p.click(p.$('[data-action="edit"][data-field="title"]'));
    const input = p.$<HTMLInputElement>('[data-editor="title"]')!;
    p.type(input, "   ");
    input.dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(p.posted.some((m) => m.type === "saveField")).toBe(false);
    expect(p.$('[data-box="title"] [data-role="error"]')!.textContent).toContain("cannot be empty");
    p.type(input, "Better title");
    input.dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(p.posted).toContainEqual({ type: "saveField", field: "title", value: "Better title" });
  });

  it("shows why a save failed and lets you try again without losing the text", () => {
    const p = open();
    p.click(p.$('[data-action="edit"][data-field="description"]'));
    p.type(p.$<HTMLTextAreaElement>('[data-editor="description"]')!, "important text");
    p.click(p.$('[data-box="description"] [data-role="save"]'));
    p.send({ type: "saveFailed", field: "description", message: "You cannot edit this task" });
    const box = p.$<HTMLTextAreaElement>('[data-editor="description"]')!;
    expect(box.disabled).toBe(false);
    expect(box.value).toBe("important text");
    expect(p.$('[data-box="description"] [data-role="error"]')!.textContent).toBe("You cannot edit this task");
  });

  it("edits your own comment in place", () => {
    const p = open();
    p.click(p.$('[data-action="edit"][data-field="comment:c1"]'));
    const box = p.$<HTMLTextAreaElement>('[data-editor="comment:c1"]')!;
    expect(box.value).toBe("my comment");
    p.type(box, "my edited comment");
    p.click(p.$('[data-box="comment:c1"] [data-role="save"]'));
    expect(p.posted).toContainEqual({ type: "saveField", field: "comment:c1", value: "my edited comment" });
  });

  it("asks for a preview of what is typed, and shows the rendering the extension sends", () => {
    const p = open();
    p.click(p.$('[data-action="edit"][data-field="description"]'));
    p.type(p.$<HTMLTextAreaElement>('[data-editor="description"]')!, "**bold**");
    p.click([...p.doc.querySelectorAll('[data-box="description"] button')].find((b) => b.textContent === "Preview")!);
    expect(p.posted).toContainEqual({ type: "preview", field: "description", value: "**bold**" });
    p.send({ type: "previewHtml", field: "description", html: "<strong>bold</strong>" });
    expect(p.$('[data-box="description"] [data-role="preview"]')!.innerHTML).toBe("<strong>bold</strong>");
  });
});

describe("the rest of the page while typing", () => {
  it("keeps a half-typed comment and a half-typed checklist item through updates", () => {
    const p = open();
    const comment = p.$<HTMLTextAreaElement>("#comment")!;
    comment.value = "typing a comment";
    const item = p.$<HTMLInputElement>("[data-add-item]")!;
    item.value = "new ite"; item.focus(); item.setSelectionRange(3, 3);
    p.update(model({ title: "Changed elsewhere" }));
    expect(p.$<HTMLTextAreaElement>("#comment")!.value).toBe("typing a comment");
    const again = p.$<HTMLInputElement>("[data-add-item]")!;
    expect(again.value).toBe("new ite");
    expect(p.doc.activeElement).toBe(again);
    expect(again.selectionStart).toBe(3);
  });

  it("adds a checklist item on Enter and clears the box", () => {
    const p = open();
    const item = p.$<HTMLInputElement>("[data-add-item]")!;
    item.value = " write tests ";
    item.dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(p.posted).toContainEqual({ type: "addItem", checklist: "k", text: "write tests" });
    expect(item.value).toBe("");
  });

  it("ticks an item and reports whether it is now done", () => {
    const p = open();
    const box = p.$<HTMLInputElement>('[data-action="toggleItem"]')!;
    p.click(box); // a click on a checkbox ticks it
    expect(p.posted).toContainEqual({ type: "toggleItem", checklist: "k", item: "i", done: true });
  });

  it("sends a comment with the button or Ctrl+Enter, then clears the box", () => {
    const p = open();
    const box = p.$<HTMLTextAreaElement>("#comment")!;
    box.value = "first";
    p.click(p.$('[data-action="comment"]'));
    expect(p.posted).toContainEqual({ type: "comment", body: "first" });
    expect(box.value).toBe("");
    box.value = "second";
    box.dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    expect(p.posted).toContainEqual({ type: "comment", body: "second" });
    p.click(p.$('[data-action="comment"]'));
    expect(p.posted.filter((m) => m.type === "comment")).toHaveLength(2); // an empty box sends nothing
  });

  it("suggests people while @ is typed in the comment box", () => {
    const p = open();
    p.send({ type: "members", members: [{ userId: "u2", name: "Bea" }, { userId: "u3", name: "Cy" }] });
    const box = p.$<HTMLTextAreaElement>("#comment")!;
    box.value = "hi @be"; box.setSelectionRange(6, 6);
    box.dispatchEvent(new p.w.Event("input", { bubbles: true }));
    expect(p.$("#suggest")!.textContent).toBe("Bea");
    box.dispatchEvent(new p.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(box.value).toBe("hi [@Bea](mention:u2) ");
  });

  it("opens task keys and reports other actions", () => {
    const p = open(model({ subtasks: [{ key: "SYN-2", title: "Sub", status: { name: "Done" } }], subtaskDoneCount: 0 }));
    p.click(p.$('[data-task="SYN-2"]'));
    expect(p.posted).toContainEqual({ type: "openTask", key: "SYN-2" });
    p.click(p.$('[data-action="editDue"]'));
    expect(p.posted).toContainEqual({ type: "editDue" });
    p.click(p.$('[data-action="deleteComment"]'));
    expect(p.posted).toContainEqual({ type: "deleteComment", comment: "c1" });
  });
});
