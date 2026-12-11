import * as path from "node:path";
import * as vscode from "vscode";
import { commitTemplate } from "../core/git";
import type { State } from "./state";

/** The slice of VS Code's built-in Git extension API that is used. */
interface GitRepo {
  rootUri: vscode.Uri;
  inputBox: { value: string };
  state: { HEAD?: { commit?: string }; onDidChange: vscode.Event<void> };
  /** Newer VS Code only; older versions fall back to watching HEAD. */
  onDidCommit?: vscode.Event<void>;
}
interface GitApi { repositories: GitRepo[]; onDidOpenRepository: vscode.Event<GitRepo> }

async function gitApi(): Promise<GitApi | undefined> {
  try {
    const ext = vscode.extensions.getExtension<{ getAPI(v: 1): GitApi; enabled?: boolean }>("vscode.git");
    if (!ext) return undefined;
    const exports = ext.isActive ? ext.exports : await ext.activate();
    return exports.getAPI(1);
  } catch {
    return undefined;
  }
}

const inside = (child: string, parent: string) => {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** The folder of the file being edited, else the only open folder, else undefined. */
function preferredFolder(): string | undefined {
  const file = vscode.window.activeTextEditor?.document.uri;
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (file?.scheme === "file") {
    const f = folders.find((x) => inside(file.fsPath, x.uri.fsPath));
    if (f) return f.uri.fsPath;
  }
  return folders.length === 1 ? folders[0].uri.fsPath : undefined;
}

/**
 * The git repository to work in: the one containing the file being edited, else the only one open.
 * With several open and no file to go by it asks (or returns undefined when the user cancels).
 */
export async function chooseRepo(state: State): Promise<string | undefined> {
  const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  if (folders.length === 0) return void vscode.window.showWarningMessage("Open a folder with a git repository first.");
  const preferred = preferredFolder();
  const candidates = preferred ? [preferred] : folders;
  const roots = [...new Set((await Promise.all(candidates.map((c) => state.git.root(c)))).filter((r): r is string => !!r))];
  if (roots.length === 0) return void vscode.window.showWarningMessage("This folder is not a git repository.");
  if (roots.length === 1) return roots[0];
  return (await vscode.window.showQuickPick(roots.map((r) => ({ label: path.basename(r), description: r, r })), { placeHolder: "Which repository?" }))?.r;
}

/** Puts "SYN-12: title" in the Source Control message box of the repository being worked in, when it is empty (best effort). */
export async function prefillCommitMessage(key: string, title: string | undefined): Promise<boolean> {
  const api = await gitApi();
  if (!api) return false;
  const folder = preferredFolder();
  const match = folder ? api.repositories.find((r) => inside(r.rootUri.fsPath, folder) || inside(folder, r.rootUri.fsPath)) : undefined;
  const repo = match ?? api.repositories[0];
  return fillBox(repo, key, title);
}

function fillBox(repo: GitRepo | undefined, key: string, title: string | undefined): boolean {
  try {
    if (!repo || repo.inputBox.value.trim()) return false; // never overwrite what someone typed
    repo.inputBox.value = commitTemplate(key, title);
    return true;
  } catch {
    return false;
  }
}

/**
 * After each commit, fills the message box again for the current task, so the next commit also
 * carries its key. Off with `synqonix.git.refillCommitMessage`.
 */
export function watchCommits(state: State, titleOf: (key: string) => Promise<string | undefined>): vscode.Disposable {
  const subs: vscode.Disposable[] = [];
  const seen = new Set<GitRepo>();
  const attach = (repo: GitRepo) => {
    if (seen.has(repo)) return;
    seen.add(repo);
    let head = repo.state.HEAD?.commit;
    const refill = async () => {
      const key = state.currentTask;
      if (!state.signedIn || !key || !state.setting("git.refillCommitMessage", true) || !state.setting("git.commitTemplate", true)) return;
      if (repo.inputBox.value.trim()) return;
      fillBox(repo, key, await titleOf(key));
    };
    if (repo.onDidCommit) subs.push(repo.onDidCommit(() => void refill()));
    else
      subs.push(repo.state.onDidChange(() => {
        const now = repo.state.HEAD?.commit;
        if (now && now !== head) void refill();
        head = now;
      }));
  };
  void gitApi().then((api) => {
    if (!api) return;
    api.repositories.forEach(attach);
    subs.push(api.onDidOpenRepository(attach));
  });
  return new vscode.Disposable(() => subs.forEach((s) => s.dispose()));
}
