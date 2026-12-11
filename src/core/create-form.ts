/**
 * The "new task" form, as a page in an editor tab. The page is drawn once; the extension only sends it messages
 * (people for the chosen project, a preview, the result), so nothing typed is ever lost.
 */
import type { Priority } from "./service";

export const TASK_TYPES = ["TASK", "STORY", "BUG", "EPIC"] as const;
export const PRIORITIES: Priority[] = ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"];

export interface FormProject { id: string; key: string; name: string }

export interface FormInitial {
  title?: string;
  description?: string;
  type?: (typeof TASK_TYPES)[number];
  priority?: Priority;
  projectId?: string;
}

/** What the page sends when Create is pressed. */
export interface FormValues {
  projectId: string;
  title: string;
  type: string;
  priority: string;
  /** A person's id, "" for nobody. */
  assigneeId: string;
  description: string;
}

export interface CreateRequest {
  projectId: string;
  input: { title: string; type: (typeof TASK_TYPES)[number]; priority: Priority; assigneeIds?: string[]; description?: string };
}

/** Checks the form and turns it into what the API takes. Returns the first problem in words. */
export function buildCreateRequest(v: FormValues, projectIds: string[]): { ok: true; value: CreateRequest } | { ok: false; reason: string } {
  const title = v.title.trim();
  if (!projectIds.includes(v.projectId)) return { ok: false, reason: "Choose a project." };
  if (!title) return { ok: false, reason: "A title is required." };
  if (title.length > 300) return { ok: false, reason: "The title is longer than 300 characters." };
  if (!(TASK_TYPES as readonly string[]).includes(v.type)) return { ok: false, reason: "Choose a type." };
  if (!PRIORITIES.includes(v.priority as Priority)) return { ok: false, reason: "Choose a priority." };
  if (v.description.length > 50_000) return { ok: false, reason: "The description is too long." };
  return {
    ok: true,
    value: {
      projectId: v.projectId,
      input: {
        title, type: v.type as (typeof TASK_TYPES)[number], priority: v.priority as Priority,
        ...(v.assigneeId ? { assigneeIds: [v.assigneeId] } : {}),
        ...(v.description.trim() ? { description: v.description } : {}),
      },
    },
  };
}

/** What is kept when the form is closed with text in it. */
export interface Draft { projectId: string; title: string; description: string; type: string; priority: string }

/** True when there is nothing worth keeping. */
export const isEmptyDraft = (d: Pick<Draft, "title" | "description">) => !d.title.trim() && !d.description.trim();

/** Reads a stored or page-supplied draft back safely: wrong types or oversized text are dropped, nothing is trusted. */
export function sanitizeDraft(raw: unknown): Draft | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  const d: Draft = {
    projectId: text(r.projectId, 100), title: text(r.title, 300), description: text(r.description, 50_000),
    type: (TASK_TYPES as readonly string[]).includes(text(r.type, 20)) ? text(r.type, 20) : "TASK",
    priority: PRIORITIES.includes(text(r.priority, 20) as Priority) ? text(r.priority, 20) : "MEDIUM",
  };
  return isEmptyDraft(d) ? undefined : d;
}

const esc = (s: string | number | null | undefined) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export function renderCreateForm(opts: { projects: FormProject[]; initial: FormInitial; nonce: string; cspSource: string; restored?: boolean }): string {
  const { nonce, cspSource, projects, initial, restored } = opts;
  const project = initial.projectId && projects.some((p) => p.id === initial.projectId) ? initial.projectId : projects[0]?.id ?? "";
  const data = JSON.stringify({ projectId: project, title: initial.title ?? "", description: initial.description ?? "", type: initial.type ?? "TASK", priority: initial.priority ?? "MEDIUM" }).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style nonce="${nonce}">
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);padding:16px 24px;max-width:760px;line-height:1.5}
h1{font-size:1.3em}label{display:block;margin:12px 0 2px;font-weight:600}.row{display:flex;gap:16px;flex-wrap:wrap}.row>div{flex:1;min-width:150px}
input,select,textarea,button{font:inherit;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,transparent);padding:4px 8px;box-sizing:border-box}
input[type=text],textarea,select{width:100%}textarea{min-height:140px}
button{cursor:pointer;color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground)}button.primary{color:var(--vscode-button-foreground);background:var(--vscode-button-background)}
.bar{display:flex;gap:8px;margin-top:16px}.err{color:var(--vscode-errorForeground);margin-top:8px;min-height:1.2em}.meta{color:var(--vscode-descriptionForeground)}
.preview{border:1px dashed var(--vscode-panel-border);padding:4px 8px;margin-top:4px}pre{background:var(--vscode-textCodeBlock-background);padding:8px;overflow:auto}
</style></head><body>
<div id="form">
<h1>New task</h1>
<div id="draftNote" class="meta"${restored ? "" : " hidden"}>Restored your unsaved draft. <button id="startOver" type="button">Start empty</button></div>
<div id="projectRow"${projects.length > 1 ? "" : " hidden"}><label for="project">Project</label>
<select id="project">${projects.map((p) => `<option value="${esc(p.id)}"${p.id === project ? " selected" : ""}>${esc(p.key)} · ${esc(p.name)}</option>`).join("")}</select></div>
<label for="title">Title</label><input type="text" id="title" maxlength="300" autofocus aria-required="true">
<div class="row">
<div><label for="type">Type</label><select id="type">${TASK_TYPES.map((t) => `<option value="${t}">${t.charAt(0)}${t.slice(1).toLowerCase()}</option>`).join("")}</select></div>
<div><label for="priority">Priority</label><select id="priority">${PRIORITIES.map((p) => `<option value="${p}">${p.charAt(0)}${p.slice(1).toLowerCase()}</option>`).join("")}</select></div>
<div><label for="assignee">Assignee</label><select id="assignee"><option value="">Unassigned</option></select></div>
</div>
<label for="description">Description</label><textarea id="description" placeholder="Markdown is supported"></textarea>
<div class="bar"><button id="previewBtn" type="button">Preview</button></div>
<div id="preview" class="preview" hidden></div>
<div class="err" id="err" role="alert"></div>
<div class="bar"><button class="primary" id="create" type="button">Create task</button><button id="cancel" type="button">Cancel</button></div>
</div>
<div id="done" hidden>
<h1 id="doneTitle"></h1>
<div class="bar"><button class="primary" data-after="start" type="button">Start working</button><button data-after="open" type="button">Open task</button><button data-after="another" type="button">Create another</button></div>
</div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
const post = (m) => vscode.postMessage(m);
const init = ${data};
let created = null, busy = false, people = [], meId = "";
$("title").value = init.title; $("description").value = init.description; $("type").value = init.type; $("priority").value = init.priority;
const values = () => ({ projectId: $("project").value, title: $("title").value, type: $("type").value, priority: $("priority").value, assigneeId: $("assignee").value, description: $("description").value });
const dirty = () => !created && ($("title").value.trim() !== "" || $("description").value.trim() !== "");
function reportDirty() { post({ type: "dirty", dirty: dirty() }); }
let draftTimer;
// What was typed is kept by the extension, so closing the tab does not lose it.
function saveDraft() { clearTimeout(draftTimer); draftTimer = setTimeout(() => { if (!created) post({ type: "draft", values: values() }); }, 400); }
["title", "description"].forEach((id) => $(id).addEventListener("input", () => { reportDirty(); saveDraft(); }));
["type", "priority", "project"].forEach((id) => $(id).addEventListener("change", saveDraft));
$("startOver").addEventListener("click", () => { $("title").value = ""; $("description").value = ""; $("draftNote").hidden = true; reportDirty(); post({ type: "draft", values: values() }); $("title").focus(); });
$("project").addEventListener("change", () => post({ type: "people", projectId: $("project").value }));
function fillPeople() {
  const keep = $("assignee").value || meId;
  const sel = $("assignee"); sel.textContent = "";
  const none = document.createElement("option"); none.value = ""; none.textContent = "Unassigned"; sel.append(none);
  for (const p of people) { const o = document.createElement("option"); o.value = p.userId; o.textContent = p.userId === meId ? p.name + " (you)" : p.name; sel.append(o); }
  sel.value = people.some((p) => p.userId === keep) ? keep : (people.some((p) => p.userId === meId) ? meId : "");
}
function create() {
  if (busy) return;
  if (!$("title").value.trim()) { $("err").textContent = "A title is required."; $("title").focus(); return; }
  busy = true; $("create").disabled = true; $("err").textContent = "";
  post({ type: "create", values: values() });
}
$("create").addEventListener("click", create);
$("cancel").addEventListener("click", () => post({ type: "cancel", dirty: dirty() }));
$("previewBtn").addEventListener("click", () => post({ type: "preview", value: $("description").value }));
document.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); create(); } });
document.addEventListener("click", (e) => { const b = e.target.closest("[data-after]"); if (b && created) post({ type: "after", action: b.dataset.after, key: created }); });
window.addEventListener("message", (e) => {
  const m = e.data || {};
  if (m.type === "people") { if (m.projectId === $("project").value) { people = m.people || []; meId = m.meId || ""; fillPeople(); } }
  else if (m.type === "previewHtml") { $("preview").innerHTML = m.html || ""; $("preview").hidden = false; }
  else if (m.type === "failed") { busy = false; $("create").disabled = false; $("err").textContent = m.message || "Could not create the task."; }
  else if (m.type === "created") { created = m.key; busy = false; $("form").hidden = true; $("done").hidden = false; $("doneTitle").textContent = "Created " + m.key; post({ type: "dirty", dirty: false }); }
  else if (m.type === "prefill") {
    if (m.title !== undefined) $("title").value = m.title;
    if (m.description !== undefined) $("description").value = m.description;
    if (m.projectId && [...$("project").options].some((o) => o.value === m.projectId)) { $("project").value = m.projectId; post({ type: "people", projectId: m.projectId }); }
    created = null; busy = false; $("create").disabled = false; $("done").hidden = true; $("form").hidden = false; $("err").textContent = ""; $("preview").hidden = true;
    $("title").focus(); reportDirty();
  } else if (m.type === "reset") {
    $("title").value = ""; $("description").value = ""; created = null; busy = false; $("create").disabled = false; $("preview").hidden = true;
    $("done").hidden = true; $("form").hidden = false; $("title").focus(); reportDirty();
  }
});
post({ type: "people", projectId: $("project").value });
reportDirty();
</script>
</body></html>`;
}
