import { createHash, randomBytes } from "node:crypto";

export const EXTENSION_ID = "synqonix.synqonix";

/** Personal API tokens look like `sqx_` followed by URL-safe characters. */
export const isApiToken = (value: string) => /^sqx_[A-Za-z0-9_-]{16,}$/.test(value.trim());

/** Random value that ties the browser's answer to the request we made. */
export const newState = () => randomBytes(16).toString("hex");

/** A secret only this editor knows until it trades the browser's code for a token. */
export const newVerifier = () => randomBytes(32).toString("base64url");

/** What the web app gets to see of the secret: its sha256 in hex. */
export const challengeFor = (verifier: string) => createHash("sha256").update(verifier).digest("hex");

/**
 * The link scheme of the running editor (`vscode`, `vscode-insiders`, `cursor`, `windsurf`, …), so the
 * browser hands the answer back to the editor that asked, not to another one installed on the machine.
 */
export const EDITOR_SCHEMES = ["vscode", "vscode-insiders", "cursor", "windsurf", "vscodium"] as const;
export const schemeOf = (uriScheme: string | undefined) => ((EDITOR_SCHEMES as readonly string[]).includes(uriScheme ?? "") ? (uriScheme as string) : "vscode");

/** Where the browser flow starts: the web app asks the signed-in user to connect the editor. */
export function connectUrl(webUrl: string, state: string, challenge: string, scheme: string): string {
  const q = new URLSearchParams({ state, challenge, scheme: schemeOf(scheme) });
  return `${webUrl.replace(/\/+$/, "")}/connect/vscode?${q.toString()}`;
}

export interface AuthCallback { code: string; state: string }

/**
 * Reads the redirect `<editor>://synqonix.synqonix/auth?code=…&state=…`. Anything else (other
 * paths, missing parts, a token in the link, a state that is not ours) is ignored.
 */
export function parseAuthCallback(uri: { path: string; query: string }): AuthCallback | null {
  if (uri.path !== "/auth") return null;
  const params = new URLSearchParams(uri.query);
  const code = params.get("code") ?? "";
  const state = params.get("state") ?? "";
  return /^[A-Za-z0-9_-]{16,200}$/.test(code) && /^[a-f0-9]{16,64}$/.test(state) ? { code, state } : null;
}

/** Hostname-based label so the token is recognisable in the security settings. */
export const tokenLabel = (host: string) => `VS Code (${host.slice(0, 40) || "editor"})`;
