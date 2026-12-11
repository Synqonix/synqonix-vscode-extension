/** Builds a task from a piece of code: a title from the selection (or the TODO line) and a description that points back at the code. */

/** `TODO`, `FIXME(ann):` … and what follows it on the line. */
const MARKER = /\b(?:TODO|FIXME|HACK|XXX|BUG)\b(?:\([^)]*\))?\s*:?\s*(.*)$/i;
const COMMENT_PREFIX = /^\s*(?:\/\/+|#+|--|\/\*+|\*+|<!--|;+)\s*/;

/** A title for the task: the text after a TODO/FIXME marker if there is one, else the first non-empty line. */
export function titleFromCode(selection: string, fallback = "Follow up on code"): string {
  const lines = selection.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const marked = lines.map((l) => MARKER.exec(l)?.[1]).find((t) => t !== undefined);
  let text = marked ?? lines[0]?.replace(COMMENT_PREFIX, "") ?? "";
  text = text.replace(/\s*(?:\*\/|-->)\s*$/, "").replace(/\s+/g, " ").trim();
  if (!text) return fallback;
  return text.length > 120 ? `${text.slice(0, 117).trimEnd()}…` : text;
}

export interface CodeSource {
  /** Path relative to the repository (or workspace) root. */
  file: string;
  startLine: number;
  endLine: number;
  language?: string;
  /** Link to the lines on GitHub, when the remote is one. */
  url?: string | null;
}

/** Markdown for the description: where the code is, and the code itself (trimmed to a sensible size). */
export function descriptionFromCode(selection: string, src: CodeSource): string {
  const range = src.startLine === src.endLine ? `${src.startLine}` : `${src.startLine}-${src.endLine}`;
  const where = src.url ? `[\`${src.file}:${range}\`](${src.url})` : `\`${src.file}:${range}\``;
  const lines = selection.replace(/\s+$/, "").split(/\r?\n/);
  const kept = lines.slice(0, 40);
  const body = kept.join("\n");
  const fence = body.includes("```") ? "````" : "```";
  return [`From ${where}`, "", `${fence}${src.language ?? ""}`, body, ...(lines.length > kept.length ? ["…"] : []), fence].join("\n");
}

/** `https://github.com/o/r/blob/<ref>/<file>#L3-L9`. */
export function githubLines(fullName: string, ref: string, file: string, start: number, end: number): string {
  const path = file.split("/").map(encodeURIComponent).join("/");
  return `https://github.com/${fullName}/blob/${ref.split("/").map(encodeURIComponent).join("/")}/${path}#L${start}${end > start ? `-L${end}` : ""}`;
}
