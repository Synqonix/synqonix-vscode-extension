/**
 * Browser-side code for @mention suggestions, shared by the chat composer and the task comment box so the two
 * behave the same. It is plain JavaScript inside a string (webviews run no build step), so it must stay free of
 * backticks and template placeholders. `attachMentions(box, panel, getMembers)` returns `{ key(event), hide() }`:
 * call `key` first in a keydown handler and stop if it returns true.
 */
export const MENTION_SCRIPT = `
function attachMentions(box, panel, getMembers, askTasks) {
  let sel = 0, matches = [], taskQuery = null, timer = null;
  const hide = () => { panel.style.display = "none"; matches = []; };
  const label = (x) => (x.key ? x.key + " " + x.title : x.team ? x.name + " (team)" : x.name).replace(/[<&>]/g, "");
  const paint = () => { panel.innerHTML = matches.map((x, i) => '<div data-i="' + i + '"' + (i === sel ? ' class="on"' : "") + ">" + label(x) + "</div>").join(""); };
  function choose(i) {
    const x = matches[i]; if (!x) return;
    const before = box.value.slice(0, box.selectionStart);
    let upto, insert;
    if (x.key) { upto = before.replace(/(#[^\\s#]{0,30}|[A-Za-z][A-Za-z0-9]{1,9}-\\d{0,6})$/, ""); insert = x.key + " "; }
    else { upto = before.replace(/@[^\\s@]{0,30}$/, ""); insert = "[@" + x.name.replace(/[\\[\\]]/g, "") + "](" + (x.team ? "team" : "mention") + ":" + x.userId + ") "; }
    box.value = upto + insert + box.value.slice(box.selectionStart);
    box.selectionStart = box.selectionEnd = (upto + insert).length;
    hide(); box.focus();
    box.dispatchEvent(new Event("input"));
  }
  box.addEventListener("input", () => {
    const before = box.value.slice(0, box.selectionStart);
    const m = /(?:^|\\s)@([^\\s@]{0,30})$/.exec(before);
    if (m) {
      taskQuery = null;
      const q = m[1].toLowerCase();
      matches = getMembers().filter((x) => x.name.toLowerCase().includes(q)).slice(0, 6);
      if (!matches.length) return hide();
      sel = 0; paint(); panel.style.display = "block";
      return;
    }
    const t = askTasks && /(?:^|\\s)(#([^\\s#]{1,30})|([A-Za-z][A-Za-z0-9]{1,9}-\\d{0,6}))$/.exec(before);
    if (!t) { taskQuery = null; return hide(); }
    taskQuery = t[2] || t[3];
    clearTimeout(timer);
    const q = taskQuery;
    timer = setTimeout(() => askTasks(q), 150);
  });
  panel.addEventListener("mousedown", (e) => { const d = e.target.closest("[data-i]"); if (d) { e.preventDefault(); choose(Number(d.dataset.i)); } });
  return {
    hide,
    /** Task suggestions for what was typed; ignored when the typing has moved on. */
    showTasks(q, tasks) {
      if (q !== taskQuery) return;
      matches = (tasks || []).slice(0, 6);
      if (!matches.length) return hide();
      sel = 0; paint(); panel.style.display = "block";
    },
    key(e) {
      if (panel.style.display !== "block") return false;
      if (e.key === "ArrowDown") { sel = (sel + 1) % matches.length; paint(); e.preventDefault(); return true; }
      if (e.key === "ArrowUp") { sel = (sel + matches.length - 1) % matches.length; paint(); e.preventDefault(); return true; }
      if (e.key === "Enter" || e.key === "Tab") { choose(sel); e.preventDefault(); return true; }
      if (e.key === "Escape") { hide(); e.preventDefault(); return true; }
      return false;
    },
  };
}
`;
