/**
 * The dashboard page (home, my tasks, list, board). The page is drawn once; the extension then sends it data
 * as messages and the page's script draws each screen with DOM calls (never innerHTML), so nothing from the
 * server can become markup, and filters, scroll and focus survive every update.
 */
import type { Task } from "../api/types";
import { dueLabel } from "./format";

/** What the page needs to know about a task: plain data, no markup. */
export interface Row {
  id: string; key: string; title: string; type: string; priority: string;
  status: { name: string; color: string; category: string };
  assignees: string[]; labels: { name: string; color: string }[];
  due: string; overdue: boolean; project: string; subtasks: string; updated: string;
}

export function toRow(t: Task, now: number): Row {
  const done = t.status.category === "DONE";
  return {
    id: t.id, key: t.key, title: t.title, type: t.type, priority: t.priority,
    status: { name: t.status.name, color: t.status.color, category: t.status.category },
    assignees: t.assignees.map((a) => a.name), labels: t.labels.map((l) => ({ name: l.name, color: l.color })),
    due: t.dueDate ? dueLabel(t.dueDate, now, done) : "", overdue: !done && !!t.dueDate && Date.parse(t.dueDate) < now,
    project: t.projectKey, subtasks: t.subtaskCount ? `${t.subtaskDoneCount}/${t.subtaskCount}` : "", updated: (t.updatedAt ?? "").slice(0, 10),
  };
}

/** The tab bar, in groups. */
export const SCREEN_GROUPS: { label: string; screens: readonly Screen[] }[] = [
  { label: "Work", screens: ["home", "mine", "list", "board"] },
  { label: "Plan", screens: ["backlog", "sprints", "epics", "calendar", "timeline", "roadmap", "releases"] },
  { label: "Insight", screens: ["reports", "chat", "search", "notifications"] },
];

export const SCREENS = ["home", "mine", "list", "board", "backlog", "sprints", "epics", "calendar", "timeline", "roadmap", "releases", "reports", "chat", "search", "notifications"] as const;
export type Screen = (typeof SCREENS)[number];
const TITLES: Record<Screen, string> = { home: "Home", mine: "My tasks", list: "List", board: "Board", backlog: "Backlog", sprints: "Sprints", epics: "Epics", calendar: "Calendar", timeline: "Timeline", roadmap: "Roadmap", releases: "Releases", reports: "Reports", chat: "Chat", search: "Search", notifications: "Notifications" };

export function renderDashboardShell(nonce: string, cspSource: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style nonce="${nonce}">
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);margin:0;line-height:1.45}
header{display:flex;gap:4px;align-items:center;padding:8px 16px;border-bottom:1px solid var(--vscode-panel-border);position:sticky;top:0;background:var(--vscode-editor-background);z-index:2;flex-wrap:wrap}
header .sp{flex:1}.grp{font-size:.8em;text-transform:uppercase;margin:0 2px 0 6px}.sep{width:1px;height:18px;background:var(--vscode-panel-border);margin:0 6px}
[role=tab]{background:none;border:0;border-bottom:2px solid transparent;color:var(--vscode-foreground);padding:6px 12px;cursor:pointer;font:inherit}
[role=tab][aria-selected=true]{border-bottom-color:var(--vscode-focusBorder);font-weight:600}
button,select,input{font:inherit;color:var(--vscode-input-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,var(--vscode-panel-border));padding:3px 8px}
button{cursor:pointer;color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground)}
main{padding:12px 16px}h2{font-size:1.05em;margin:16px 0 6px}.muted{color:var(--vscode-descriptionForeground)}.err{color:var(--vscode-errorForeground)}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px}.card{border:1px solid var(--vscode-panel-border);padding:8px 10px}.card b{display:block}
.row{display:flex;gap:10px;align-items:baseline;padding:4px 6px;border-bottom:1px solid var(--vscode-panel-border);cursor:pointer}.row:hover,.row:focus{background:var(--vscode-list-hoverBackground);outline:none}
.key{font-family:var(--vscode-editor-font-family);white-space:nowrap}.title{flex:1}.pill{border-radius:8px;padding:0 6px;font-size:.85em;border:1px solid var(--vscode-panel-border);white-space:nowrap}.overdue{color:var(--vscode-errorForeground)}
.filters{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px}table{border-collapse:collapse;width:100%}th{text-align:left;cursor:pointer;white-space:nowrap}
.board{display:flex;gap:10px;align-items:flex-start;overflow-x:auto}.col{min-width:230px;flex:1;border:1px solid var(--vscode-panel-border);padding:6px}.col.over{outline:2px dashed var(--vscode-focusBorder)}
.col h3{font-size:.95em;margin:2px 4px 6px}.bcard{border:1px solid var(--vscode-panel-border);background:var(--vscode-editor-background);padding:6px 8px;margin-bottom:6px;cursor:grab}.bcard:focus{outline:1px solid var(--vscode-focusBorder)}.bcard.drag{opacity:.4}
.bar{height:6px;background:var(--vscode-panel-border);margin-top:4px}.bar i{display:block;height:6px;background:var(--vscode-progressBar-background)}
.live{position:absolute;left:-9999px}
.board.vertical{flex-direction:column;align-items:stretch}.board.vertical .col{min-width:0}
.cal{display:grid;grid-template-columns:repeat(7,1fr);gap:2px}.cal .d{min-height:84px;border:1px solid var(--vscode-panel-border);padding:2px 4px;overflow:hidden}.cal .d.out{opacity:.5}.cal .d.today{outline:2px solid var(--vscode-focusBorder)}.cal .h{font-weight:600;text-align:center}.cal button{display:block;width:100%;text-align:left;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.unread{font-weight:600}#offline{padding:4px 16px}
svg.chart{width:100%;max-width:640px;height:140px;border:1px solid var(--vscode-panel-border)}svg .ideal{stroke:var(--vscode-descriptionForeground);fill:none;stroke-dasharray:4 3}svg .actual{stroke:var(--vscode-progressBar-background);fill:none;stroke-width:2}svg .f-todo{fill:var(--vscode-editorWidget-border,#888)}svg .f-doing{fill:var(--vscode-progressBar-background)}svg .f-done{fill:var(--vscode-charts-green,green)}
.tl{position:relative}.tl .line{display:flex;align-items:center;gap:8px;margin:2px 0}.tl .name{width:240px;flex:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}.tl .track{position:relative;flex:1;height:18px;background:var(--vscode-editorWidget-background)}.tl .b{position:absolute;top:2px;height:14px;background:var(--vscode-progressBar-background);min-width:4px}.tl .b.ms{background:var(--vscode-charts-orange,orange);transform:rotate(45deg);width:10px!important}.tl .today{position:absolute;top:0;bottom:0;width:2px;background:var(--vscode-errorForeground)}.tl .marks{position:relative;height:18px;margin-left:248px}.tl .marks span{position:absolute;font-size:.85em}
.hb{display:flex;gap:8px;align-items:center;margin:2px 0}.hb .l{width:150px;flex:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.hb .t{flex:1;height:12px;background:var(--vscode-editorWidget-background)}.hb .t i{display:block;height:12px;background:var(--vscode-progressBar-background)}.hb .t i.b2{background:var(--vscode-charts-green,green)}
</style></head><body>
<header role="tablist" aria-label="Dashboard">
${SCREEN_GROUPS.map((g) => `<span class="grp muted" aria-hidden="true">${g.label}</span>${g.screens.map((s) => `<button role="tab" data-screen="${s}" aria-selected="false" id="tab-${s}">${TITLES[s]}</button>`).join("")}`).join('<span class="sep"></span>')}
<span class="sp"></span><label class="muted" for="project" id="projectLabel" hidden>Project</label><select id="project" hidden></select>
<button id="refresh" type="button" title="Refresh">Refresh</button>
</header>
<div id="offline" class="err" role="status" hidden></div>
<main id="main" tabindex="-1"><p class="muted">Loading…</p></main>
<div id="live" class="live" role="status" aria-live="polite"></div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
const post = (m) => vscode.postMessage(m);
const state = { screen: null, projects: [], projectId: "", views: [], filters: { q: "", statusCategory: "", assignee: "", type: "", priority: "", view: "", sort: "updatedAt", order: "desc" }, list: null, board: null, drag: null, canMove: true };
function el(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") e.className = v; else if (k === "text") e.textContent = v; else if (k.startsWith("data-") || k.startsWith("aria-") || k === "role" || k === "tabindex" || k === "title" || k === "type" || k === "for" || k === "placeholder" || k === "href") e.setAttribute(k, String(v)); else e[k] = v;
  }
  for (const c of kids.flat()) if (c !== undefined && c !== null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}
const say = (t) => { $("live").textContent = t; };
const color = (c) => (/^#[0-9a-fA-F]{3,8}$/.test(c || "") ? c : "");
const pill = (t, c) => { const p = el("span", { class: "pill", text: t }); if (color(c)) p.style.borderColor = color(c); return p; };
// widths are set through the style object: inline style attributes are not allowed by the page's policy
const NS = "http://www.w3.org/2000/svg";
const svg = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, String(v)); return e; };
// a burndown: dashed ideal line and solid actual line, x and y already scaled 0..1 and 0..max
function burndownChart(b) {
  const W = 600, H = 120, pad = 6, line = (pts, cls) => { const l = svg("polyline", { class: cls, points: pts.map((p) => (pad + p.x * (W - 2 * pad)).toFixed(1) + "," + (H - pad - (p.y / b.max) * (H - 2 * pad)).toFixed(1)).join(" ") }); return l; };
  const c = svg("svg", { class: "chart", viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": "Burndown: ideal and actual remaining work" });
  c.append(line(b.ideal, "ideal"), line(b.actual, "actual"));
  return c;
}
// stacked columns, one per day: to do, in progress, done
function flowChart(points) {
  const W = 600, H = 120, pad = 6, n = points.length, bw = (W - 2 * pad) / Math.max(n, 1), max = Math.max(1, ...points.map((p) => p.todo + p.inProgress + p.done));
  const c = svg("svg", { class: "chart", viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": "Cumulative flow: to do, in progress and done over time" });
  points.forEach((p, i) => { let y = H - pad; for (const [k, cls] of [["done", "f-done"], ["inProgress", "f-doing"], ["todo", "f-todo"]]) { const h = (p[k] / max) * (H - 2 * pad); y -= h; c.append(svg("rect", { class: cls, x: (pad + i * bw).toFixed(1), y: y.toFixed(1), width: Math.max(bw - 1, 1).toFixed(1), height: h.toFixed(1) })); } });
  return c;
}
const bar = (pct) => { const i = el("i"); i.style.width = pct + "%"; return i; };
function taskRow(t, extra) {
  const r = el("div", { class: "row", tabindex: "0", role: "button", "data-key": t.key },
    el("span", { class: "key", text: t.key }), el("span", { class: "title", text: t.title }),
    pill(t.status.name, t.status.color), t.priority !== "NONE" && t.priority !== "MEDIUM" ? pill(t.priority.toLowerCase()) : null,
    t.due ? el("span", { class: t.overdue ? "overdue" : "muted", text: t.due }) : null,
    t.assignees.length ? el("span", { class: "muted", text: t.assignees.join(", ") }) : null, extra || null);
  return r;
}
const PROJECT_SCREENS = ["board", "backlog", "sprints", "epics", "timeline", "roadmap", "releases", "reports"];
function show(screen) {
  state.screen = screen;
  for (const b of document.querySelectorAll("[role=tab]")) b.setAttribute("aria-selected", String(b.dataset.screen === screen));
  $("project").hidden = $("projectLabel").hidden = !PROJECT_SCREENS.includes(screen) || state.projects.length < 2;
}
function setMain(...kids) { const m = $("main"); m.textContent = ""; m.append(...kids.flat(Infinity).filter(Boolean)); }

// ---- screens
function home(d) {
  const kids = [];
  if (d.timer) kids.push(el("p", {}, "Timer running on ", el("b", { text: d.timer })));
  kids.push(el("p", { class: "muted", text: d.counts }));
  kids.push(el("h2", { text: "Projects" }));
  kids.push(el("div", { class: "cards" }, d.projects.map((p) => {
    const total = p.open + p.done;
    return el("div", { class: "card" }, el("b", { text: p.key + " · " + p.name }),
      el("span", { class: "muted", text: p.open + " open" + (p.overdue ? ", " : "") }), p.overdue ? el("span", { class: "overdue", text: p.overdue + " overdue" }) : null,
      el("div", { class: "bar" }, bar(total ? Math.round((p.done / total) * 100) : 0)));
  })));
  kids.push(el("h2", { text: "Assigned to me" }));
  kids.push(d.mine.length ? d.mine.map((t) => taskRow(t)) : el("p", { class: "muted", text: "Nothing assigned to you." }));
  kids.push(el("h2", { text: "Recently updated" }));
  kids.push(d.recent.length ? d.recent.map((t) => taskRow(t)) : el("p", { class: "muted", text: "No recent tasks." }));
  setMain(kids);
}
function mine(d) {
  if (!d.groups.length) return setMain(el("p", { class: "muted", text: "Nothing assigned to you." }));
  setMain(d.groups.map((g) => [el("h2", { class: g.id === "overdue" ? "overdue" : "", text: g.label + " (" + g.tasks.length + ")" }), g.tasks.map((t) => taskRow(t, el("button", { type: "button", "data-action": "timer", "data-key": t.key, text: "Timer" })))]), d.total > d.shown ? el("p", { class: "muted", text: "Showing " + d.shown + " of " + d.total + "." }) : null);
}
function filterBar() {
  const f = state.filters;
  const sel = (key, label, options) => el("select", { "aria-label": label, "data-filter": key }, options.map(([v, t]) => Object.assign(el("option", { text: t }), { value: v, selected: f[key] === v })));
  return el("div", { class: "filters" },
    Object.assign(el("input", { type: "text", placeholder: "Search title or key", "aria-label": "Search", "data-filter": "q" }), { value: f.q }),
    sel("statusCategory", "Status", [["", "Any status"], ["TODO", "To do"], ["IN_PROGRESS", "In progress"], ["DONE", "Done"]]),
    sel("assignee", "Assignee", [["", "Anyone"], ["me", "Me"], ["none", "Unassigned"], ...(f.assignee && !["me", "none"].includes(f.assignee) ? [[f.assignee, "Selected person"]] : [])]),
    sel("type", "Type", [["", "Any type"], ["TASK", "Task"], ["STORY", "Story"], ["BUG", "Bug"], ["EPIC", "Epic"]]),
    sel("priority", "Priority", [["", "Any priority"], ["URGENT", "Urgent"], ["HIGH", "High"], ["MEDIUM", "Medium"], ["LOW", "Low"]]),
    state.views.length ? sel("view", "Saved view", [["", "No saved view"], ...state.views.map((v) => [v.id, v.name])]) : null);
}
function listTable() {
  const l = state.list;
  const head = (key, text) => el("th", { "data-sort": key, tabindex: "0", "aria-sort": state.filters.sort === key ? (state.filters.order === "asc" ? "ascending" : "descending") : "none", text: text + (state.filters.sort === key ? (state.filters.order === "asc" ? " ▲" : " ▼") : "") });
  const table = el("table", {}, el("thead", {}, el("tr", {}, head("number", "Key"), head("title", "Title"), el("th", { text: "Status" }), head("priority", "Priority"), head("dueDate", "Due"), el("th", { text: "Assignee" }), head("updatedAt", "Updated"))),
    el("tbody", {}, l.items.map((t) => el("tr", { class: "row", tabindex: "0", "data-key": t.key }, el("td", { class: "key", text: t.key }), el("td", { text: t.title }), el("td", {}, pill(t.status.name, t.status.color)), el("td", { text: t.priority.toLowerCase() }), el("td", { class: t.overdue ? "overdue" : "", text: t.due }), el("td", { text: t.assignees.join(", ") }), el("td", { class: "muted", text: t.updated })))));
  return [table, l.items.length === 0 ? el("p", { class: "muted", text: "No tasks match." }) : null,
    el("p", { class: "muted" }, "Showing " + l.items.length + " of " + l.total + ". ", l.nextCursor ? el("button", { type: "button", "data-action": "more", text: "Load more" }) : null)];
}
function list(d) {
  if (d.filters && !d.append) { Object.assign(state.filters, d.filters); $("main").textContent = ""; }
  if (d.append && state.list) state.list = { items: [...state.list.items, ...d.items], total: d.total, nextCursor: d.nextCursor }; else state.list = d;
  const keep = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.filter : null;
  const wrap = $("main").querySelector("#listBody");
  if (!wrap || !$("main").querySelector(".filters")) { setMain(filterBar(), el("div", { id: "listBody" }, listTable())); }
  else { wrap.textContent = ""; wrap.append(...listTable()); }
  if (keep) { const e = $("main").querySelector('[data-filter="' + keep + '"]'); if (e) e.focus(); }
}
function board(d) {
  state.board = d; state.canMove = d.canMove !== false;
  if (!d.columns.length) return setMain(el("p", { class: "muted", text: "This project has no columns." }));
  setMain(el("div", { class: "board", role: "group", "aria-label": "Board" }, d.columns.map((c) => {
    const over = c.wipLimit && c.total > c.wipLimit;
    return el("div", { class: "col", "data-status": c.id, role: "group", "aria-label": c.name },
      el("h3", { class: over ? "overdue" : "", text: c.name + " (" + c.total + (c.wipLimit ? "/" + c.wipLimit : "") + ")" }),
      c.tasks.map((t) => el("div", { class: "bcard", tabindex: "0", draggable: state.canMove ? "true" : null, "data-key": t.key, "data-id": t.id },
        el("div", {}, el("span", { class: "key", text: t.key + " " }), t.priority === "URGENT" || t.priority === "HIGH" ? pill(t.priority.toLowerCase()) : null), el("div", { text: t.title }),
        el("div", { class: "muted", text: [t.assignees.join(", "), t.due].filter(Boolean).join(" · ") }))),
      c.hasMore ? el("p", { class: "muted" }, "Showing " + c.tasks.length + " of " + c.total + ". ", d.canMore ? el("button", { type: "button", "data-action": "board-more", text: "Show more" }) : "Narrow it down in the list screen.") : null);
  })));
}
function backlog(d) {
  state.canMove = d.canMove !== false;
  setMain(el("p", {}, d.canEdit ? el("button", { type: "button", "data-action": "sprint-new", text: "New sprint" }) : null), el("div", { class: "board vertical", role: "group", "aria-label": "Backlog" }, d.lists.map((l) =>
    el("div", { class: "col", "data-status": l.id, role: "group", "aria-label": l.name },
      el("h3", { text: l.name + " (" + l.total + ")" + (l.state ? " · " + l.state.toLowerCase() : "") }),
      l.tasks.length ? null : el("p", { class: "muted", text: "Drop tasks here" }),
      l.tasks.map((t) => el("div", { class: "bcard", tabindex: "0", draggable: state.canMove ? "true" : null, "data-key": t.key, "data-id": t.id },
        el("span", { class: "key", text: t.key + " " }), el("span", { text: t.title }), t.assignees.length ? el("span", { class: "muted", text: " · " + t.assignees.join(", ") }) : null)),
      l.hasMore ? el("p", { class: "muted", text: "Showing " + l.tasks.length + " of " + l.total }) : null))));
}
function sprints(d) {
  setMain(el("p", {}, d.canEdit ? el("button", { type: "button", "data-action": "sprint-new", text: "New sprint" }) : null),
    d.sprints.length ? d.sprints.map((x) => el("div", { class: "card" }, el("b", { text: x.name }), " ", pill(x.state.toLowerCase()),
      el("div", { class: "muted", text: [x.dates, x.goal].filter(Boolean).join(" · ") }), el("div", { class: "muted", text: x.summary }),
      d.burndown && d.burndownFor === x.id ? el("div", {}, el("div", { class: "muted", text: "Burndown (remaining work, dashed = ideal)" }), burndownChart(d.burndown)) : null,
      d.canEdit ? el("div", {}, x.state === "PLANNED" ? el("button", { type: "button", "data-action": "sprint-start", "data-id": x.id, text: "Start" }) : null,
        x.state === "ACTIVE" ? el("button", { type: "button", "data-action": "sprint-complete", "data-id": x.id, text: "Complete" }) : null,
        x.state !== "ACTIVE" ? el("button", { type: "button", "data-action": "sprint-delete", "data-id": x.id, text: "Delete" }) : null) : null)) : el("p", { class: "muted", text: "No sprints yet." }));
}
function epics(d) {
  if (!d.epics.length) return setMain(el("p", { class: "muted", text: "No epics in this project." }));
  setMain(el("div", { class: "cards" }, d.epics.map((e) => el("div", { class: "card row", tabindex: "0", role: "button", "data-key": e.key },
    el("div", {}, el("b", { text: e.key + " " + e.title }), el("div", { class: "muted", text: e.done + " of " + e.count + " done" + (e.due ? " · " + e.due : "") }), el("div", { class: "bar" }, bar(e.progress)))))));
}
function calendar(d) {
  const head = el("p", {}, el("button", { type: "button", "data-action": "cal-prev", text: "◀" }), " ", el("b", { text: d.title }), " ", el("button", { type: "button", "data-action": "cal-next", text: "▶" }), " ", el("button", { type: "button", "data-action": "cal-today", text: "Today" }));
  const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((n) => el("div", { class: "h", text: n }));
  const cells = d.weeks.flat().map((c) => el("div", { class: "d" + (c.inMonth ? "" : " out") + (c.today ? " today" : "") }, el("span", { class: "muted", text: String(c.day) }),
    c.tasks.map((t) => el("button", { type: "button", "data-key": t.key, title: t.title, text: t.key + " " + t.title }))));
  setMain(head, el("div", { class: "cal", role: "grid", "aria-label": d.title }, names, cells), d.more ? el("p", { class: "muted", text: d.more }) : null);
}
function search(d) {
  if (!$("main").querySelector("[data-search]")) setMain(Object.assign(el("input", { type: "text", placeholder: "Search everything (assignee:me status:open …)", "aria-label": "Search", "data-search": "1" }), { value: d.q || "" }), el("div", { id: "results" }));
  const out = $("results"); out.textContent = "";
  if (!d.q) { out.append(el("p", { class: "muted", text: "Type to search tasks, comments, projects, chats, messages and people." })); return; }
  const group = (title, items, make) => items && items.length ? [el("h2", { text: title + " (" + items.length + ")" }), items.map(make)] : [];
  const line = (attrs, ...kids) => el("div", Object.assign({ class: "row", tabindex: "0", role: "button" }, attrs), ...kids);
  const all = [
    group("Tasks", d.tasks, (t) => line({ "data-key": t.key }, el("span", { class: "key", text: t.key }), el("span", { class: "title", text: t.title }), pill(t.status.name, t.status.color), t.snippet ? el("span", { class: "muted", text: t.snippet }) : null)),
    group("Comments", d.comments, (c) => line({ "data-key": c.taskKey }, el("span", { class: "key", text: c.taskKey }), el("span", { class: "title", text: c.snippet }), el("span", { class: "muted", text: c.authorName || "" }))),
    group("Projects", d.projects, (p) => line({ "data-project": p.id }, el("span", { class: "key", text: p.key }), el("span", { class: "title", text: p.name }))),
    group("Chats", d.channels, (c) => line({ "data-channel": c.id }, el("span", { class: "title", text: c.name || "Direct message" }))),
    group("Messages", d.messages, (m) => line({ "data-channel": m.channelId }, el("span", { class: "key", text: m.channelName }), el("span", { class: "title", text: m.snippet }), el("span", { class: "muted", text: m.authorName || "" }))),
    group("People", d.people, (p) => line({ "data-person": p.userId }, el("span", { class: "title", text: p.name }), el("span", { class: "muted", text: p.email }))),
  ].flat(Infinity);
  out.append(...(all.length ? all : [el("p", { class: "muted", text: "Nothing found." })]));
}
function chat(d) {
  if (!d.groups.length) return setMain(el("p", { class: "muted", text: "No chats yet." }));
  setMain(d.groups.map((g) => [el("h2", { text: g.title }), g.chats.map((c) => el("div", { class: "row" + (c.unread ? " unread" : ""), tabindex: "0", role: "button", "data-channel": c.id },
    el("span", { class: "title", text: c.title }), c.mentions ? pill("@" + c.mentions) : null, c.unread ? el("span", { class: "muted", text: c.unread + " unread" }) : null))]));
}
function notifications(d) {
  setMain(el("p", {}, el("b", { text: d.unread + " unread" }), " ", d.unread ? el("button", { type: "button", "data-action": "read-all", text: "Mark all read" }) : null),
    d.items.length ? d.items.map((n) => el("div", { class: "row" + (n.read ? "" : " unread"), tabindex: "0", role: "button", "data-notif": n.id, "data-key": n.taskKey || null },
      el("span", { class: "title", text: n.title }), n.body ? el("span", { class: "muted", text: n.body }) : null, el("span", { class: "muted", text: n.age }))) : el("p", { class: "muted", text: "No notifications." }));
}
function timeline(d) {
  const ctl = el("p", {}, el("button", { type: "button", "data-action": "tl-prev", text: "◀" }), " ", el("button", { type: "button", "data-action": "tl-today", text: "Today" }), " ", el("button", { type: "button", "data-action": "tl-next", text: "▶" }), " ",
    el("button", { type: "button", "data-action": "tl-week", "aria-pressed": String(d.zoom === "week"), text: "Weeks" }), el("button", { type: "button", "data-action": "tl-month", "aria-pressed": String(d.zoom === "month"), text: "Months" }), " ", el("span", { class: "muted", text: d.title }));
  const marks = el("div", { class: "marks" }, d.marks.map((m) => { const x = el("span", { text: m.label }); x.style.left = m.at + "%"; return x; }));
  const line = (t) => {
    const b = el("div", { class: "b" + (t.milestone ? " ms" : ""), title: t.title });
    b.style.left = t.left + "%"; b.style.width = t.width + "%";
    if (t.clippedStart) b.style.borderLeft = "3px double"; if (t.clippedEnd) b.style.borderRight = "3px double";
    const track = el("div", { class: "track" }, b);
    if (d.today !== null && d.today !== undefined) { const td = el("div", { class: "today" }); td.style.left = d.today + "%"; track.append(td); }
    return el("div", { class: "line" }, el("span", { class: "name row", tabindex: "0", role: "button", "data-key": t.key, text: t.key + " " + t.title }), track);
  };
  setMain(ctl, marks, el("div", { class: "tl" }, d.rows.length ? d.rows.map(line) : el("p", { class: "muted", text: "No tasks with dates in this window." })), d.hidden || d.more ? el("p", { class: "muted" }, d.hidden + " task(s) have no dates or fall outside this window. ", d.more ? el("button", { type: "button", "data-action": "tl-more", text: "Load more tasks" }) : "") : null);
}
function roadmap(d) {
  const top = el("p", {}, d.canEdit ? el("button", { type: "button", "data-action": "milestone-new", text: "New milestone" }) : null);
  if (!d.items.length) return setMain(top, el("p", { class: "muted", text: "No releases or milestones." }));
  setMain(top, d.items.map((i) => el("div", { class: "card" }, el("b", { text: i.name }), " ", pill(i.kind), " ", pill(i.status), el("span", { class: "muted", text: " " + (i.date || "no date") + " · " + i.done + " of " + i.total + " done" }), el("div", { class: "bar" }, bar(i.total ? Math.round((i.done / i.total) * 100) : 0)),
    d.canEdit && i.kind === "milestone" ? el("div", {}, el("button", { type: "button", "data-action": "milestone-edit", "data-id": i.id, text: "Edit" }), el("button", { type: "button", "data-action": i.status === "closed" ? "milestone-reopen" : "milestone-close", "data-id": i.id, text: i.status === "closed" ? "Reopen" : "Close" })) : null)));
}
function releases(d) {
  const out = [el("p", {}, d.canEdit ? el("button", { type: "button", "data-action": "release-new", text: "New release" }) : null)];
  out.push(d.releases.length ? d.releases.map((x) => el("div", { class: "card" }, el("b", { text: x.name }), " ", pill(x.status), el("span", { class: "muted", text: " " + (x.date || "no date") + " · " + x.done + " of " + x.total + " done" }),
    el("div", {}, el("button", { type: "button", "data-action": "release-notes", "data-id": x.id, text: "Release notes" }), d.canEdit && x.status === "unreleased" ? el("button", { type: "button", "data-action": "release-ship", "data-id": x.id, text: "Ship" }) : null,
      d.canEdit && x.status !== "released" ? el("button", { type: "button", "data-action": "release-edit", "data-id": x.id, text: "Edit" }) : null,
      d.canEdit && x.status === "unreleased" ? el("button", { type: "button", "data-action": "release-archive", "data-id": x.id, text: "Archive" }) : null,
      d.canEdit && x.status === "archived" ? el("button", { type: "button", "data-action": "release-unarchive", "data-id": x.id, text: "Unarchive" }) : null))) : el("p", { class: "muted", text: "No releases yet." }));
  if (d.notes) out.push(el("h2", { text: "Release notes: " + d.notes.name }), d.notes.sections.length ? d.notes.sections.map((sec) => [el("h3", { text: sec.title }), sec.tasks.map((t) => el("div", { class: "row", tabindex: "0", role: "button", "data-key": t.key }, el("span", { class: "key", text: t.key }), el("span", { class: "title", text: t.title })))]) : el("p", { class: "muted", text: "Nothing finished on this release yet." }), d.notes.unfinished ? el("p", { class: "muted", text: d.notes.unfinished + " task(s) not done yet." }) : null);
  setMain(out);
}
const hbar = (label, value, max, text, alt) => { const i = el("i", { class: alt ? "b2" : "" }); i.style.width = (max ? Math.round((value / max) * 100) : 0) + "%"; return el("div", { class: "hb" }, el("span", { class: "l", title: label, text: label }), el("div", { class: "t" }, i), el("span", { class: "muted", text })); };
function reports(d) {
  const v = d.velocity, f = d.flow, vmax = Math.max(1, ...v.sprints.map((x) => Math.max(x.committed, x.completed)));
  const fmax = Math.max(1, ...f.points.map((x) => Math.max(x.created, x.resolved)));
  const wmax = Math.max(1, ...d.workload.map((x) => x.open));
  setMain(
    el("h2", { text: "Velocity" }), el("p", { class: "muted", text: "Average " + v.average + " " + v.unit + ", recent " + v.recent + "." }),
    v.sprints.length ? v.sprints.map((x) => [hbar(x.name + " committed", x.committed, vmax, String(x.committed)), hbar(x.name + " completed", x.completed, vmax, String(x.completed), true)]) : el("p", { class: "muted", text: "No completed sprints yet." }),
    el("p", {}, "Range: ", [14, 30, 90].map((n) => el("button", { type: "button", "data-action": "range-" + n, "aria-pressed": String(d.range === n), text: n + " days" }))),
    d.cumulative && d.cumulative.length ? [el("h2", { text: "Cumulative flow" }), el("div", { class: "muted", text: "Done (green), in progress, to do (grey)" }), flowChart(d.cumulative)] : null,
    el("h2", { text: "Created and resolved (last " + f.days + " days)" }), el("p", { class: "muted", text: f.created + " created, " + f.resolved + " resolved, " + f.openNow + " open now." }),
    f.points.filter((x) => x.created || x.resolved).map((x) => [hbar(x.date + " created", x.created, fmax, String(x.created)), hbar(x.date + " resolved", x.resolved, fmax, String(x.resolved), true)]),
    el("h2", { text: "Workload" }), d.workload.length ? d.workload.map((w) => hbar(w.name, w.open, wmax, w.open + " open" + (w.overdue ? ", " + w.overdue + " overdue" : "") + ", " + w.done + " done in 30 days")) : el("p", { class: "muted", text: "No open work." }),
    el("h2", { text: "Overdue" }), d.overdue.length ? d.overdue.map((t) => el("div", { class: "row", tabindex: "0", role: "button", "data-key": t.key }, el("span", { class: "key", text: t.key }), el("span", { class: "title", text: t.title }), el("span", { class: "overdue", text: t.days + "d overdue" }), el("span", { class: "muted", text: t.assignees.join(", ") }))) : el("p", { class: "muted", text: "Nothing is overdue." }));
}
// where among the cards of a column a drop at height y lands (ignoring the dragged card itself)
function indexAt(col, y, dragKey) {
  let i = 0;
  for (const c of col.querySelectorAll(".bcard")) {
    if (c.dataset.key === dragKey) continue;
    const r = c.getBoundingClientRect();
    if (y < r.top + r.height / 2) return i;
    i++;
  }
  return i;
}
function move(key, statusId, index) { if (!state.canMove) return; post({ type: state.screen === "backlog" ? "backlogMove" : "move", key, statusId, index }); }
function neighbourColumn(col, step) { const cols = [...document.querySelectorAll(".col")]; return cols[cols.indexOf(col) + step]; }

// ---- events
document.addEventListener("click", (e) => {
  const t = e.target;
  const tab = t.closest("[role=tab]"); if (tab) { post({ type: "screen", screen: tab.dataset.screen }); return; }
  if (t.closest("#refresh")) { post({ type: "refresh" }); return; }
  const act = t.closest("[data-action]");
  if (act) { const a = act.dataset.action; if (a === "timer") post({ type: "timer", key: act.dataset.key }); else if (a === "more" && state.list) post({ type: "list", filters: state.filters, cursor: state.list.nextCursor }); else post({ type: "act", action: a, id: act.dataset.id || "" }); return; }
  const proj = t.closest("[data-project]"); if (proj) { post({ type: "openProject", id: proj.dataset.project }); return; }
  const chan = t.closest("[data-channel]"); if (chan) { post({ type: "openChat", id: chan.dataset.channel }); return; }
  const person = t.closest("[data-person]"); if (person) { post({ type: "personTasks", id: person.dataset.person }); return; }
  const notif = t.closest("[data-notif]"); if (notif) { post({ type: "notification", id: notif.dataset.notif, key: notif.dataset.key || "" }); return; }
  const th = t.closest("th[data-sort]"); if (th) { sortBy(th.dataset.sort); return; }
  const row = t.closest("[data-key]"); if (row) post({ type: "open", key: row.dataset.key });
});
function sortBy(key) {
  const f = state.filters;
  if (f.sort === key) f.order = f.order === "asc" ? "desc" : "asc"; else { f.sort = key; f.order = key === "updatedAt" || key === "createdAt" ? "desc" : "asc"; }
  post({ type: "list", filters: f });
}
let typing;
let searching;
document.addEventListener("input", (e) => {
  const q = e.target.closest && e.target.closest("[data-search]");
  if (q) { clearTimeout(searching); searching = setTimeout(() => post({ type: "search", q: q.value }), 300); return; }
  const f = e.target.closest && e.target.closest("[data-filter]"); if (!f) return;
  state.filters[f.dataset.filter] = f.value;
  clearTimeout(typing); typing = setTimeout(() => post({ type: "list", filters: state.filters }), f.tagName === "INPUT" ? 300 : 0);
});
$("project").addEventListener("change", () => { state.projectId = $("project").value; post({ type: "project", projectId: state.projectId }); });
document.addEventListener("keydown", (e) => {
  const t = e.target;
  if ((e.key === "Enter" || e.key === " ") && t.matches && t.matches(".row[data-project],.row[data-channel],.row[data-person]")) { e.preventDefault(); t.click(); return; }
  if ((e.key === "Enter" || e.key === " ") && t.matches && t.matches(".row[data-notif]")) { e.preventDefault(); post({ type: "notification", id: t.dataset.notif, key: t.dataset.key || "" }); return; }
  if ((e.key === "Enter" || e.key === " ") && t.matches && t.matches(".row[data-key]")) { e.preventDefault(); post({ type: "open", key: t.dataset.key }); return; }
  if (e.key === "Enter" && t.matches && t.matches("th[data-sort]")) { sortBy(t.dataset.sort); return; }
  const card = t.closest && t.closest(".bcard"); if (!card) return;
  if (e.key === "Enter") { post({ type: "open", key: card.dataset.key }); return; }
  if (!e.altKey) return;
  const col = card.closest(".col");
  if (e.key === "ArrowRight" || e.key === "ArrowLeft") { const to = neighbourColumn(col, e.key === "ArrowRight" ? 1 : -1); if (to) { e.preventDefault(); move(card.dataset.key, to.dataset.status, to.querySelectorAll(".bcard").length); say("Moving " + card.dataset.key + " to " + to.querySelector("h3").textContent); } }
  else if (e.key === "ArrowUp" || e.key === "ArrowDown") { const cards = [...col.querySelectorAll(".bcard")]; const at = cards.indexOf(card) + (e.key === "ArrowDown" ? 1 : -1); if (at >= 0 && at < cards.length) { e.preventDefault(); move(card.dataset.key, col.dataset.status, at); } }
});
document.addEventListener("dragstart", (e) => { const c = e.target.closest && e.target.closest(".bcard"); if (!c || !state.canMove) return; state.drag = c.dataset.key; c.classList.add("drag"); if (e.dataTransfer) { e.dataTransfer.setData("text/plain", c.dataset.key); e.dataTransfer.effectAllowed = "move"; } });
document.addEventListener("dragend", () => { state.drag = null; for (const c of document.querySelectorAll(".drag,.over")) c.classList.remove("drag", "over"); flushHeld(); });
document.addEventListener("dragover", (e) => { const col = e.target.closest && e.target.closest(".col"); if (!col || !state.drag) return; e.preventDefault(); for (const c of document.querySelectorAll(".over")) c.classList.remove("over"); col.classList.add("over"); });
// a refresh that arrives while a card is being dragged waits until the drag is over
let held = null;
function flushHeld() { if (held && state.screen === "board") { const m = held; held = null; window.dispatchEvent(new MessageEvent("message", { data: m })); } held = null; }
document.addEventListener("drop", (e) => { const col = e.target.closest && e.target.closest(".col"); if (!col || !state.drag) return; e.preventDefault(); const key = state.drag; state.drag = null; move(key, col.dataset.status, indexAt(col, e.clientY, key)); for (const c of document.querySelectorAll(".drag,.over")) c.classList.remove("drag", "over"); flushHeld(); });
const DATA = ["chat", "home", "mine", "list", "board", "backlog", "sprints", "epics", "calendar", "timeline", "roadmap", "releases", "reports", "search", "notifications"];
window.addEventListener("message", (e) => {
  const m = e.data || {};
  if (DATA.includes(m.type)) { const o = $("offline"); o.hidden = !m.staleSince; o.textContent = m.staleSince ? "Offline: showing data from " + new Date(m.staleSince).toLocaleTimeString() + "." : ""; }
  if (m.type === "board" && state.drag) { held = m; return; }
  if (m.type === "init") { state.projects = m.projects || []; state.projectId = m.projectId || ""; state.views = m.views || []; const p = $("project"); p.textContent = ""; for (const x of state.projects) p.append(Object.assign(el("option", { text: x.key + " · " + x.name }), { value: x.id, selected: x.id === state.projectId })); show(m.screen || "home"); return; }
  if (m.type === "setProject") { state.projectId = m.projectId; $("project").value = m.projectId; return; }
  if (m.type === "screen") { show(m.screen); if (m.screen !== "list") state.list = null; return; }
  if (m.type === "home" && state.screen === "home") home(m);
  else if (m.type === "mine" && state.screen === "mine") mine(m);
  else if (m.type === "list" && state.screen === "list") list(m);
  else if (m.type === "board" && state.screen === "board") { const focus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : null; board(m); if (focus) { const c = document.querySelector('.bcard[data-key="' + focus + '"]'); if (c) c.focus(); } }
  else if (m.type === "backlog" && state.screen === "backlog") backlog(m);
  else if (m.type === "sprints" && state.screen === "sprints") sprints(m);
  else if (m.type === "epics" && state.screen === "epics") epics(m);
  else if (m.type === "calendar" && state.screen === "calendar") calendar(m);
  else if (m.type === "timeline" && state.screen === "timeline") timeline(m);
  else if (m.type === "roadmap" && state.screen === "roadmap") roadmap(m);
  else if (m.type === "releases" && state.screen === "releases") releases(m);
  else if (m.type === "reports" && state.screen === "reports") reports(m);
  else if (m.type === "chat" && state.screen === "chat") chat(m);
  else if (m.type === "search" && state.screen === "search") search(m);
  else if (m.type === "notifications" && state.screen === "notifications") notifications(m);
  else if (m.type === "error") setMain(el("p", { class: "err", role: "alert", text: m.message || "Something went wrong." }));
  else if (m.type === "notice") say(m.message || "");
});
post({ type: "ready" });
</script>
</body></html>`;
}
