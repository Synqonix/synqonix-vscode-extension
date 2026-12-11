import { dueLabel, formatMinutes, type Task } from "./format";
import { renderMarkdownLite } from "./markdown";
import { MENTION_SCRIPT } from "./mention-script";
import { dateValue } from "./task-edit";
import type { Activity, Comment, Status, TaskDetail, TaskGithub } from "../api/types";

export interface TaskViewModel {
  task: TaskDetail;
  statuses: Status[];
  comments: Comment[];
  activity: Activity[];
  github: TaskGithub | null;
  names: Map<string, string>;
  /** The timer is running on this task. */
  timerRunning: boolean;
  /** The timer is running, but on another task. */
  timerElsewhere?: boolean;
  /** The signed-in person: only they can edit or delete their own comments. */
  myId?: string;
  now: number;
  webUrl: string;
}

const esc = (s: string | number | null | undefined) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const PRIORITIES: Task["priority"][] = ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"];

function activityText(a: Activity, names: Map<string, string>): string {
  const who = a.actorId ? names.get(a.actorId) ?? "Someone" : a.type === "automation" ? "Automation" : "GitHub";
  const show = (v: unknown) => (v === null || v === undefined || v === "" ? "none" : String(v));
  if (a.type === "created") return `${who} created this task`;
  if (a.type === "updated") return `${who} changed ${a.field ?? "a field"} from ${show(a.from)} to ${show(a.to)}`;
  if (a.type === "github_linked") return `${who} linked ${show(a.to)}`;
  if (a.type === "automation") return `${who} ran “${show(a.to)}”`;
  return `${who} ${a.type.replace(/_/g, " ")}`;
}

const RELATION_LABELS: Record<string, string> = { blocks: "Blocks", blocked_by: "Blocked by", relates_to: "Relates to", duplicates: "Duplicates", duplicated_by: "Duplicated by" };

/**
 * The text that can be edited in the page, by field. The page keeps what is being typed and compares these values
 * with each update, so it can tell when someone else changed a field while you were editing it.
 */
export function editableValues(m: TaskViewModel): Record<string, string> {
  const v: Record<string, string> = {
    title: m.task.title,
    description: m.task.description ?? "",
    acceptanceCriteria: m.task.acceptanceCriteria ?? "",
  };
  for (const c of m.comments) v[`comment:${c.id}`] = c.body;
  return v;
}

/**
 * The task page shown in the editor. All text is escaped; markdown goes through the restricted
 * renderer; scripts and styles carry a per-render nonce under a strict content security policy.
 */
export function renderTaskHtml(m: TaskViewModel, nonce: string, cspSource: string): string {
  const { top, activity, values } = renderTaskParts(m);
  return renderShell(m.task.canEdit, top, activity, values, nonce, cspSource);
}

/**
 * The parts of the page that change when the task does: everything above the comment box, and the
 * activity below it. They are replaced in place when something changes; the comment box, and any
 * field being edited, are kept by the page's script.
 */
export function renderTaskParts(m: TaskViewModel): { top: string; activity: string; values: Record<string, string> } {
  const t = m.task;
  const edit = t.canEdit;
  const done = t.status.category === "DONE";
  const due = dueLabel(t.dueDate, m.now, done);
  const people = (id: string | null) => (id ? m.names.get(id) ?? "Someone" : "Unknown");
  const gh = m.github;
  const link = (url: string, label: string) => (/^https:\/\//.test(url) ? `<a href="${esc(url)}">${esc(label)}</a>` : esc(label));
  const known = new Set<string>([t.key, ...(t.subtasks ?? []).map((s) => s.key), ...(t.relations ?? []).map((r) => r.task.key), ...(t.parent ? [t.parent.key] : [])]);
  const md = (text: string | null) => renderMarkdownLite(text, { taskKeys: known });
  const pencil = (field: string) => (edit ? ` <button class="mini" data-action="edit" data-field="${esc(field)}" aria-label="Edit ${esc(field)}">Edit</button>` : "");
  const row = (label: string, value: string, action?: string) =>
    `<div class="drow"><span class="meta">${esc(label)}</span><span>${value}</span>${edit && action ? `<button class="mini" data-action="${action}" aria-label="Change ${esc(label.toLowerCase())}">Change</button>` : "<span></span>"}</div>`;
  const chip = (text: string, color?: string) => `<span class="chip"${color && /^#[0-9a-f]{3,8}$/i.test(color) ? ` style="border-color:${color}"` : ""}>${esc(text)}</span>`;

  const details = `<section class="details">
${row("Assignees", t.assignees.length ? esc(t.assignees.map((a) => a.name).join(", ")) : '<span class="meta">Unassigned</span>', "editAssignees")}
${row("Team", t.team ? esc(t.team.name) : '<span class="meta">None</span>', "editTeam")}
${row("Labels", t.labels.length ? t.labels.map((l) => chip(l.name, l.color)).join(" ") : '<span class="meta">None</span>', "editLabels")}
${row("Sprint", t.sprint ? esc(t.sprint.name) : '<span class="meta">None</span>', "editSprint")}
${row("Due", t.dueDate ? esc(dateValue(t.dueDate)) : '<span class="meta">None</span>', "editDue")}
${row("Start", t.startDate ? esc(dateValue(t.startDate)) : '<span class="meta">None</span>', "editStart")}
${row("Estimate", t.estimate !== null ? `${esc(t.estimate)} pt` : '<span class="meta">None</span>', "editEstimate")}
${row("Time estimate", t.timeEstimateMinutes ? esc(formatMinutes(t.timeEstimateMinutes)) : '<span class="meta">None</span>', "editTimeEstimate")}
${t.parent ? row("Parent", `<a href="#" data-task="${esc(t.parent.key)}">${esc(t.parent.key)}</a> ${esc(t.parent.title)}`) : ""}
</section>`;

  const subtasks = t.subtasks?.length || edit
    ? `<section><h2>Subtasks${t.subtasks?.length ? ` (${t.subtaskDoneCount}/${t.subtasks.length})` : ""}${edit && t.type !== "SUBTASK" && t.type !== "EPIC" ? ' <button class="mini" data-action="addSubtask">Add subtask</button>' : ""}</h2><ul class="plain">${(t.subtasks ?? []).map((s) => `<li><a href="#" data-task="${esc(s.key)}">${esc(s.key)}</a> ${esc(s.title)} <span class="meta">${esc(s.status.name)}</span></li>`).join("")}</ul></section>`
    : "";
  const relations = t.relations?.length || edit
    ? `<section><h2>Linked tasks${edit ? ' <button class="mini" data-action="addLink">Add link</button>' : ""}</h2><ul class="plain">${(t.relations ?? []).map((r) => `<li><span class="meta">${esc(RELATION_LABELS[r.kind] ?? r.kind.replace(/_/g, " "))}</span> <a href="#" data-task="${esc(r.task.key)}">${esc(r.task.key)}</a> ${esc(r.task.title)} <span class="meta">${esc(r.task.status.name)}</span>${edit ? ` <button class="mini" data-action="removeLink" data-relation="${esc(r.id)}">Remove</button>` : ""}</li>`).join("")}</ul></section>`
    : "";
  const files = t.attachments?.length || edit
    ? `<section><h2>Files${edit ? ' <button class="mini" data-action="attachFile">Attach file</button>' : ""}</h2><ul class="plain">${(t.attachments ?? []).map((a) => `<li><a href="#" data-action="download" data-attachment="${esc(a.id)}">📎 ${esc(a.filename)}</a> <span class="meta">${a.size < 1024 ? `${a.size} B` : a.size < 1048576 ? `${Math.round(a.size / 1024)} KB` : `${(a.size / 1048576).toFixed(1)} MB`}</span>${edit ? ` <button class="mini" data-action="deleteFile" data-attachment="${esc(a.id)}">Remove</button>` : ""}</li>`).join("")}</ul></section>`
    : "";

  const checklists = `${t.checklists.length || edit ? `<section><h2>Checklists${edit ? ' <button class="mini" data-action="addChecklist">Add checklist</button>' : ""}</h2>${t.checklists.map((c) => {
    const doneCount = c.items.filter((i) => i.done).length;
    return `<div class="checklist"><strong>${esc(c.title)}</strong> <span class="meta">${doneCount}/${c.items.length}</span>${edit ? ` <button class="mini" data-action="renameChecklist" data-checklist="${esc(c.id)}">Rename</button><button class="mini" data-action="deleteChecklist" data-checklist="${esc(c.id)}">Delete</button>` : ""}
<ul class="plain">${c.items.map((i) => `<li class="item${i.done ? " done" : ""}">${edit
      ? `<label><input type="checkbox" data-action="toggleItem" data-checklist="${esc(c.id)}" data-item="${esc(i.id)}"${i.done ? " checked" : ""}> <span>${esc(i.text)}</span></label> <button class="mini" data-action="deleteItem" data-checklist="${esc(c.id)}" data-item="${esc(i.id)}" aria-label="Delete item">✕</button>`
      : `${i.done ? "☑" : "☐"} ${esc(i.text)}`}</li>`).join("")}</ul>
${edit ? `<input class="additem" data-draft="item:${esc(c.id)}" data-add-item="${esc(c.id)}" placeholder="Add an item (Enter)" aria-label="Add an item to ${esc(c.title)}" maxlength="300">` : ""}</div>`;
  }).join("")}</section>` : ""}`;

  const githubSection = gh && (gh.pullRequests.length || gh.branches.length || gh.commits.length) ? `<section><h2>GitHub</h2><ul class="plain">
${gh.pullRequests.map((p) => `<li>${esc(p.state.toLowerCase())}${p.draft ? " (draft)" : ""} · ${link(p.url, `#${p.number} ${p.title}`)}${p.ci ? ` · checks ${esc(p.ci.toLowerCase())}` : ""}${p.reviewState ? ` · ${esc(p.reviewState.toLowerCase().replace("_", " "))}` : ""}</li>`).join("")}
${gh.branches.map((b) => `<li>branch ${link(b.url, b.name)}</li>`).join("")}
${gh.commits.slice(0, 5).map((c) => `<li>commit ${link(c.url, c.sha.slice(0, 7))} ${esc(c.message)}</li>`).join("")}</ul></section>` : "";

  const comments = m.comments.map((c) => {
    const mine = !!m.myId && c.authorId === m.myId;
    return `<div class="comment"><div class="meta">${esc(people(c.authorId))} · ${esc(new Date(c.createdAt).toLocaleString())}${c.edited ? " · edited" : ""}${mine && edit ? ` <button class="mini" data-action="edit" data-field="comment:${esc(c.id)}">Edit</button><button class="mini" data-action="deleteComment" data-comment="${esc(c.id)}">Delete</button>` : ""}</div><div data-box="comment:${esc(c.id)}">${md(c.body)}</div></div>`;
  }).join("") || '<p class="meta">No comments yet.</p>';

  const top = `<div class="key">${esc(t.key)} · ${esc(t.type.toLowerCase())}</div>
<div data-box="title" class="titlebox"><h1>${esc(t.title)}</h1></div>${pencil("title")}
<div class="meta">${esc(t.status.name)}${t.estimate !== null ? ` · ${esc(t.estimate)} pt` : ""}${due ? ` · <span class="${due.startsWith("overdue") ? "late" : ""}">${esc(due)}</span>` : ""}${t.timeSpentMinutes ? ` · ${esc(formatMinutes(t.timeSpentMinutes))} logged` : ""}${t.assignees.length ? ` · ${esc(t.assignees.map((a) => a.name).join(", "))}` : " · unassigned"}</div>
<div class="bar">
  <label>Status <select id="status" ${edit ? "" : "disabled"}>${m.statuses.map((s) => `<option value="${esc(s.id)}"${s.id === t.status.id ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
  <label>Priority <select id="priority" ${edit ? "" : "disabled"}>${PRIORITIES.map((p) => `<option value="${p}"${p === t.priority ? " selected" : ""}>${p.charAt(0)}${p.slice(1).toLowerCase()}</option>`).join("")}</select></label>
  ${edit ? `<button class="primary" data-action="start">Start working</button><button data-action="assignMe">Assign to me</button><button data-action="timer">${m.timerRunning ? "Stop timer" : m.timerElsewhere ? "Switch timer here" : "Start timer"}</button><button data-action="logTime">Log time</button><button data-action="createBranch">Create branch</button><button data-action="openPr">Open pull request</button>` : ""}
  <button data-action="open">Open in browser</button><button data-action="refresh">Refresh</button>
</div>
${details}
${t.description || edit ? `<section><h2>Description${pencil("description")}</h2><div data-box="description">${t.description ? md(t.description) : '<p class="meta">No description.</p>'}</div></section>` : ""}
${t.acceptanceCriteria || edit ? `<section><h2>Acceptance criteria${pencil("acceptanceCriteria")}</h2><div data-box="acceptanceCriteria">${t.acceptanceCriteria ? md(t.acceptanceCriteria) : '<p class="meta">None.</p>'}</div></section>` : ""}
${subtasks}${relations}${files}${checklists}${githubSection}
<section><h2>Comments (${m.comments.length})</h2>
${comments}</section>`;
  const activity = `${m.activity.length ? `<section><h2>Activity</h2><ul class="plain meta">${m.activity.slice(0, 10).map((a) => `<li>${esc(activityText(a, m.names))} · ${esc(new Date(a.createdAt).toLocaleDateString())}</li>`).join("")}</ul></section>` : ""}`;
  return { top, activity, values: editableValues(m) };
}

/** The page around the parts: styles, the (never re-rendered) comment box, and the script that applies updates and runs edits. */
export function renderShell(canEdit: boolean, top: string, activity: string, values: Record<string, string>, nonce: string, cspSource: string): string {
  // `<` is escaped so the data can never close the script block.
  const data = JSON.stringify(values).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src ${cspSource} https:;">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style nonce="${nonce}">
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:16px 20px;line-height:1.5}
h1{font-size:1.4em;margin:.2em 0;display:inline-block}.titlebox{display:inline-block}.key{color:var(--vscode-descriptionForeground);font-family:var(--vscode-editor-font-family)}
.bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:12px 0}
select,button,textarea,input[type=text],input:not([type]){font:inherit;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,transparent);padding:3px 8px}
button{cursor:pointer;background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground)}button.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
button.mini{font-size:.8em;padding:0 6px;margin-left:6px;background:none;color:var(--vscode-textLink-foreground);border:0}
.meta{color:var(--vscode-descriptionForeground);font-size:.9em}.late{color:var(--vscode-errorForeground)}
section{margin-top:22px}h2{font-size:1.05em;border-bottom:1px solid var(--vscode-panel-border);padding-bottom:4px}
.details .drow{display:grid;grid-template-columns:120px 1fr auto;gap:8px;padding:2px 0;align-items:center}
.chip{border:1px solid var(--vscode-panel-border);border-radius:10px;padding:0 8px;font-size:.85em}
pre{background:var(--vscode-textCodeBlock-background);padding:8px;overflow:auto}code{font-family:var(--vscode-editor-font-family)}
blockquote{border-left:3px solid var(--vscode-panel-border);margin:4px 0;padding-left:10px;color:var(--vscode-descriptionForeground)}
.mention{color:var(--vscode-textLink-foreground)}.comment{margin:10px 0;padding:8px 10px;border:1px solid var(--vscode-panel-border);border-radius:4px}
textarea{width:100%;min-height:70px;box-sizing:border-box}ul.plain{list-style:none;padding:0}ul.plain li{margin:3px 0}
.item.done span{text-decoration:line-through;color:var(--vscode-descriptionForeground)}.additem{width:60%;margin:4px 0 8px}
.editor{margin:6px 0}.editor .row{display:flex;gap:8px;margin-top:4px}.editor input{width:100%;box-sizing:border-box}
.conflict{background:var(--vscode-inputValidation-warningBackground);border:1px solid var(--vscode-inputValidation-warningBorder);padding:4px 8px;margin-bottom:4px}
.preview{border:1px dashed var(--vscode-panel-border);padding:4px 8px;margin-top:4px}.err{color:var(--vscode-errorForeground)}
#composer{position:relative}#suggest{display:none;position:absolute;bottom:100%;left:0;background:var(--vscode-editorWidget-background);border:1px solid var(--vscode-panel-border);z-index:5;max-height:200px;overflow-y:auto}
#suggest div{padding:3px 10px;cursor:pointer}#suggest div.on{background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground)}
</style></head><body>
<div id="top">${top}</div>
${canEdit ? `<section id="composer"><div id="suggest"></div><textarea id="comment" placeholder="Write a comment (markdown, @ to mention, Ctrl+Enter to send)" aria-label="Comment"></textarea><div class="bar"><button class="primary" data-action="comment">Comment</button><button data-action="previewComment">Preview</button></div><div id="commentPreview" class="preview" hidden></div></section>` : ""}
<div id="activity">${activity}</div>
<script nonce="${nonce}">
${MENTION_SCRIPT}
const vscode = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
const post = (m) => vscode.postMessage(m);
let values = ${data};
let changers = {};
let lastTop = $("top").innerHTML;
let members = [];
/** Fields being edited: what was shown when editing began (base), what is typed (value), and a conflict flag. */
const editing = {};
const SINGLE = new Set(["title"]);
const field = (f) => document.querySelector('[data-box="' + CSS.escape(f) + '"]');

function startEdit(f) {
  if (editing[f]) return;
  editing[f] = { base: values[f] ?? "", value: values[f] ?? "", conflict: null, saving: false, error: "", preview: null };
  mount();
  const ta = document.querySelector('[data-editor="' + CSS.escape(f) + '"]'); if (ta) ta.focus();
}
function endEdit(f) { delete editing[f]; $("top").innerHTML = lastTop; restoreDrafts(null); mount(); }

/** Puts an editor in every field being edited. An editor that is already there is kept (focus, cursor and all). */
function mount() {
  for (const f of Object.keys(editing)) {
    const box = field(f);
    if (!box) continue;
    const e = editing[f];
    const theirs = values[f] ?? "";
    e.conflict = theirs !== e.base && theirs !== e.value ? theirs : null;
    let wrap = box.querySelector(":scope > .editor");
    if (!wrap) {
      box.textContent = "";
      wrap = document.createElement("div"); wrap.className = "editor";
      const warn = document.createElement("div"); warn.className = "conflict"; warn.hidden = true; warn.dataset.role = "conflict";
      const msg = document.createElement("span"); msg.dataset.role = "who"; msg.textContent = "Changed by someone else while you were editing. ";
      const keep = document.createElement("button"); keep.textContent = "Keep mine"; keep.addEventListener("click", () => { e.base = values[f] ?? ""; e.conflict = null; mount(); });
      const use = document.createElement("button"); use.textContent = "Use theirs"; use.addEventListener("click", () => { e.value = values[f] ?? ""; e.base = e.value; const t = wrap.querySelector("[data-editor]"); t.value = e.value; e.conflict = null; mount(); });
      warn.append(msg, keep, use);
      const input = SINGLE.has(f) ? document.createElement("input") : document.createElement("textarea");
      input.dataset.editor = f; input.value = e.value; input.setAttribute("aria-label", "Edit " + f.replace(/^comment:.*/, "comment"));
      if (f === "title") input.maxLength = 300;
      input.addEventListener("input", () => { e.value = input.value; });
      input.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") { ev.preventDefault(); endEdit(f); }
        else if (ev.key === "Enter" && (SINGLE.has(f) || ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); save(f); }
      });
      const row = document.createElement("div"); row.className = "row";
      const sv = document.createElement("button"); sv.className = "primary"; sv.textContent = "Save"; sv.dataset.role = "save"; sv.addEventListener("click", () => save(f));
      const cn = document.createElement("button"); cn.textContent = "Cancel"; cn.addEventListener("click", () => endEdit(f));
      row.append(sv, cn);
      if (!SINGLE.has(f)) { const pv = document.createElement("button"); pv.textContent = "Preview"; pv.addEventListener("click", () => post({ type: "preview", field: f, value: e.value })); row.append(pv); }
      const err = document.createElement("div"); err.className = "err"; err.dataset.role = "error";
      const prev = document.createElement("div"); prev.className = "preview"; prev.hidden = true; prev.dataset.role = "preview";
      wrap.append(warn, input, row, err, prev);
      box.append(wrap);
    }
    wrap.querySelector('[data-role="conflict"]').hidden = !e.conflict;
    const who = changers[f] || (f.indexOf("comment:") === 0 ? changers.comments : "");
    wrap.querySelector('[data-role="who"]').textContent = "Changed by " + (who || "someone else") + " while you were editing. ";
    const input = wrap.querySelector("[data-editor]");
    input.disabled = e.saving; wrap.querySelector('[data-role="save"]').disabled = e.saving;
    wrap.querySelector('[data-role="error"]').textContent = e.error || "";
  }
}
function save(f) {
  const e = editing[f]; if (!e || e.saving) return;
  if (f === "title" && !e.value.trim()) { e.error = "The title cannot be empty."; mount(); return; }
  e.saving = true; e.error = ""; mount();
  post({ type: "saveField", field: f, value: e.value });
}

/** Text typed into inputs that are re-created by an update (such as "add an item") is carried over. */
function collectDrafts() {
  const out = {}; const a = document.activeElement;
  document.querySelectorAll("[data-draft]").forEach((i) => { out[i.dataset.draft] = { v: i.value, focus: i === a, s: i.selectionStart }; });
  return out;
}
function restoreDrafts(d) {
  if (!d) return;
  document.querySelectorAll("[data-draft]").forEach((i) => { const x = d[i.dataset.draft]; if (!x) return; i.value = x.v; if (x.focus) { i.focus(); try { i.setSelectionRange(x.s, x.s); } catch (_) {} } });
}

document.addEventListener("change", (e) => {
  if (e.target.id === "status") post({ type: "transition", statusId: e.target.value });
  if (e.target.id === "priority") post({ type: "priority", value: e.target.value });
});
document.addEventListener("keydown", (e) => {
  const i = e.target.closest && e.target.closest("[data-add-item]");
  if (i && e.key === "Enter" && !e.isComposing) { e.preventDefault(); if (i.value.trim()) { post({ type: "addItem", checklist: i.dataset.addItem, text: i.value.trim() }); i.value = ""; } }
});
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-task]");
  if (t) { e.preventDefault(); post({ type: "openTask", key: t.dataset.task }); return; }
  const b = e.target.closest("[data-action]");
  if (!b) {
    const l = e.target.closest("a[href]");
    if (l && /^https?:/i.test(l.getAttribute("href"))) { e.preventDefault(); post({ type: "link", href: l.getAttribute("href") }); }
    return;
  }
  const type = b.dataset.action;
  if (type === "edit") { startEdit(b.dataset.field); return; }
  if (type === "download") e.preventDefault();
  if (type === "comment") { const box = $("comment"); if (box.value.trim()) { post({ type, body: box.value }); box.value = ""; $("commentPreview").hidden = true; } return; }
  if (type === "previewComment") { post({ type: "preview", field: "comment", value: $("comment").value }); return; }
  const m = { type };
  for (const k of Object.keys(b.dataset)) if (k !== "action") m[k] = b.dataset[k];
  if (type === "toggleItem") m.done = b.checked;
  post(m);
});
const box = $("comment");
if (box) {
  const mentions = attachMentions(box, $("suggest"), () => members);
  box.addEventListener("keydown", (e) => {
    if (mentions.key(e)) return;
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); document.querySelector('[data-action="comment"]').click(); }
  });
}
// Updates replace the parts, then put back what is being edited and typed: nothing the person typed is lost.
window.addEventListener("message", (e) => {
  const m = e.data || {};
  if (m.type === "render") {
    const drafts = collectDrafts(); const a = document.activeElement; const focusField = a && a.dataset ? a.dataset.editor : undefined;
    const sel = focusField ? [a.selectionStart, a.selectionEnd] : null;
    values = m.values || values; lastTop = m.top; changers = m.changedBy || {};
    // Editors are rebuilt from the typed text, so the old ones go with the old content.
    $("top").innerHTML = m.top; $("activity").innerHTML = m.activity;
    mount(); restoreDrafts(drafts);
    if (focusField) { const n = document.querySelector('[data-editor="' + CSS.escape(focusField) + '"]'); if (n) { n.focus(); try { n.setSelectionRange(sel[0], sel[1]); } catch (_) {} } }
  } else if (m.type === "saved") { delete editing[m.field]; }
  else if (m.type === "saveFailed") { const x = editing[m.field]; if (x) { x.saving = false; x.error = m.message || "Could not save."; mount(); } }
  else if (m.type === "previewHtml") {
    if (m.field === "comment") { $("commentPreview").innerHTML = m.html || "<span class='meta'>Nothing to preview.</span>"; $("commentPreview").hidden = false; }
    else { const w = field(m.field); const p = w && w.querySelector('[data-role="preview"]'); if (p) { p.innerHTML = m.html || ""; p.hidden = false; } }
  } else if (m.type === "members") { members = m.members || []; }
});
</script>
</body></html>`;
}
