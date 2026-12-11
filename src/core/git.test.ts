import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { branchNameFor, commitTemplate, compareUrl, Git, GitError, isValidBranchName, mentionsKey, parseRemote, taskKeyFromBranch } from "./git";

describe("branch names", () => {
  it("builds a readable branch from the key and title", () => {
    expect(branchNameFor("SYN-12", "Fix: login bug (Safari)!")).toBe("syn-12-fix-login-bug-safari");
    expect(branchNameFor("SYN-1", "!!!")).toBe("syn-1");
    expect(branchNameFor("SYN-1", "Überprüfung läuft")).toBe("syn-1-uberprufung-lauft");
    expect(branchNameFor("SYN-1", "a".repeat(80)).length).toBeLessThanOrEqual(46);
  });
  it("finds the task key in branch names", () => {
    expect(taskKeyFromBranch("syn-12-fix-login")).toBe("SYN-12");
    expect(taskKeyFromBranch("feature/SYN-7_thing")).toBe("SYN-7");
    expect(taskKeyFromBranch("bugfix/WEB-3/and-API-4")).toBe("WEB-3");
    for (const none of ["main", "develop", "", null, undefined]) expect(taskKeyFromBranch(none as string)).toBeNull();
  });
  it("writes commit templates and spots keys already in a message", () => {
    expect(commitTemplate("SYN-12", "Fix login")).toBe("SYN-12: Fix login");
    expect(commitTemplate("SYN-12")).toBe("SYN-12:");
    expect(mentionsKey("SYN-12: fix", "SYN-12")).toBe(true);
    expect(mentionsKey("fixes syn-12", "SYN-12")).toBe(true);
    expect(mentionsKey("SYN-123 other", "SYN-12")).toBe(false);
    expect(mentionsKey("ASYN-12", "SYN-12")).toBe(false);
  });
});

describe("remotes and pull request links", () => {
  it("reads owner/repo from the usual remote forms", () => {
    for (const url of ["git@github.com:acme/app.git", "https://github.com/acme/app.git", "https://github.com/acme/app", "ssh://git@github.com/acme/app.git", "https://user:tok@github.com/acme/app/"])
      expect(parseRemote(url)).toEqual({ host: "github.com", fullName: "acme/app" });
    expect(parseRemote("git@gitlab.example.com:team/sub.git")?.host).toBe("gitlab.example.com");
    for (const bad of ["", null, undefined, "not a url", "/local/path"]) expect(parseRemote(bad)).toBeNull();
  });
  it("opens a compare page with the title filled in", () => {
    expect(compareUrl("acme/app", "main", "feature/syn-1-login", "SYN-1: Fix login & more")).toBe(
      "https://github.com/acme/app/compare/main...feature/syn-1-login?expand=1&title=SYN-1%3A%20Fix%20login%20%26%20more",
    );
  });
});

describe("branch name rule", () => {
  it("matches what the API accepts", () => {
    for (const ok of ["main", "feature/syn-1-login", "fix_1.2", "a"]) expect(isValidBranchName(ok), ok).toBe(true);
    for (const bad of ["", "bad name", "a..b", "/x", "x/", "x//y", "-x", ".x", "x.", "x.lock", "x;rm", "é"]) expect(isValidBranchName(bad), bad).toBe(false);
  });
  it("adds the pull request description to the compare link when given", () => {
    expect(compareUrl("o/r", "main", "f", "T", "Task: https://x/y")).toBe("https://github.com/o/r/compare/main...f?expand=1&title=T&body=Task%3A%20https%3A%2F%2Fx%2Fy");
  });
});

describe("git operations on a real repository", () => {
  const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString();
  function repo() {
    const dir = mkdtempSync(join(tmpdir(), "sx-git-"));
    sh(dir, "init", "-q", "-b", "main");
    sh(dir, "config", "user.email", "t@example.com");
    sh(dir, "config", "user.name", "T");
    writeFileSync(join(dir, "a.txt"), "a");
    sh(dir, "add", ".");
    sh(dir, "commit", "-q", "-m", "init");
    return dir;
  }

  it("creates a branch, switches to an existing one, and reports state", async () => {
    const dir = repo();
    const git = new Git();
    expect(await git.root(dir)).toContain("sx-git-");
    expect(await git.currentBranch(dir)).toBe("main");
    expect(await git.checkoutOrCreate(dir, "syn-1-fix")).toBe(true);
    expect(await git.currentBranch(dir)).toBe("syn-1-fix");
    sh(dir, "checkout", "-q", "main");
    expect(await git.checkoutOrCreate(dir, "syn-1-fix")).toBe(false); // already exists: just switch
    expect(await git.currentBranch(dir)).toBe("syn-1-fix");
    expect(await git.branchExists(dir, "nope")).toBe(false);
    expect(await git.isDirty(dir)).toBe(false);
    writeFileSync(join(dir, "b.txt"), "b");
    expect(await git.isDirty(dir)).toBe(true);
  });

  it("can start from a base branch", async () => {
    const dir = repo();
    sh(dir, "checkout", "-q", "-b", "develop");
    writeFileSync(join(dir, "d.txt"), "d");
    sh(dir, "add", ".");
    sh(dir, "commit", "-q", "-m", "on develop");
    sh(dir, "checkout", "-q", "main");
    await new Git().checkoutOrCreate(dir, "syn-2-x", "develop");
    expect(sh(dir, "log", "--format=%s", "-1").trim()).toBe("on develop");
  });

  it("says no outside a repository and explains a missing git", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sx-nogit-"));
    const git = new Git();
    expect(await git.root(dir)).toBeNull();
    expect(await git.currentBranch(dir)).toBeNull();
    const missing = new Git(async () => { throw Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" }); });
    await expect(missing.isDirty(dir)).rejects.toThrow(/not installed/);
    await expect(new Git().checkoutOrCreate(dir, "x")).rejects.toThrow(GitError);
  });

  it("lists branches with the current one first, and knows the remote and its default branch", async () => {
    const dir = repo();
    const git = new Git();
    sh(dir, "branch", "alpha");
    sh(dir, "checkout", "-q", "-b", "zeta");
    expect(await git.branches(dir)).toEqual(["zeta", "alpha", "main"]);
    expect(await git.remoteUrl(dir)).toBeNull();
    expect(await git.defaultBranch(dir)).toBeNull();
    sh(dir, "remote", "add", "origin", "git@github.com:acme/app.git");
    expect(await git.remoteUrl(dir)).toBe("git@github.com:acme/app.git");
    sh(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    sh(dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    expect(await git.defaultBranch(dir)).toBe("main");
  });

  it("creates a branch from a base without clobbering an existing one", async () => {
    const dir = repo();
    const git = new Git();
    await git.createBranch(dir, "feature/x", "main");
    expect(await git.currentBranch(dir)).toBe("feature/x");
    await git.checkout(dir, "main");
    await expect(git.createBranch(dir, "feature/x")).rejects.toThrow(GitError);
  });
});
