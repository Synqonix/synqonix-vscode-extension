import { describe, expect, it } from "vitest";
import { SynqonixError } from "./api";
import { challengeFor, connectUrl, isApiToken, newState, newVerifier, parseAuthCallback, schemeOf } from "./auth";
import { cachedLoad, OfflineCache, type KeyValueStore } from "./cache";
import { ageLabel, NotificationPoller, notificationIcon, pickNew, shouldToast, type Notification } from "./notifications";

class Mem implements KeyValueStore {
  data = new Map<string, unknown>();
  get<T>(k: string) { return this.data.get(k) as T | undefined; }
  async update(k: string, v: unknown) { if (v === undefined) this.data.delete(k); else this.data.set(k, v); }
}

describe("offline cache", () => {
  it("serves the last good answer when the server is unreachable, and says so", async () => {
    const cache = new OfflineCache(new Mem(), 40, () => 1000);
    expect(await cachedLoad(cache, "tasks", async () => ["a"])).toEqual({ data: ["a"] });
    const offline = await cachedLoad(cache, "tasks", async () => { throw new SynqonixError("offline", "down"); });
    expect(offline).toEqual({ data: ["a"], staleSince: 1000 });
  });
  it("does not hide other failures, nor invent data it never had", async () => {
    const cache = new OfflineCache(new Mem());
    await cachedLoad(cache, "k", async () => 1);
    await expect(cachedLoad(cache, "k", async () => { throw new SynqonixError("unauthorized", "no"); })).rejects.toThrow("no");
    await expect(cachedLoad(cache, "other", async () => { throw new SynqonixError("offline", "down"); })).rejects.toThrow("down");
  });
  it("forgets the oldest entries and can be cleared", async () => {
    const store = new Mem();
    const cache = new OfflineCache(store, 2);
    for (const k of ["a", "b", "c"]) await cache.save(k, k);
    expect(cache.load("a")).toBeUndefined();
    expect(cache.load("c")?.data).toBe("c");
    await cache.clear();
    expect(cache.load("b")).toBeUndefined();
  });
});

describe("browser sign-in", () => {
  const token = "sqx_" + "a".repeat(30);
  it("recognises our tokens", () => {
    expect(isApiToken(token)).toBe(true);
    expect(isApiToken(` ${token} `)).toBe(true);
    for (const bad of ["", "sqx_short", "abc", "Bearer " + token, "sqx_" + "a".repeat(20) + " x"]) expect(isApiToken(bad)).toBe(false);
  });
  it("builds the start URL with the editor's scheme and a challenge, and creates unguessable state", () => {
    const url = new URL(connectUrl("http://localhost:3000/", "abc", "d".repeat(64), "cursor"));
    expect(url.origin + url.pathname).toBe("http://localhost:3000/connect/vscode");
    expect(Object.fromEntries(url.searchParams)).toEqual({ state: "abc", challenge: "d".repeat(64), scheme: "cursor" });
    expect(newState()).toMatch(/^[a-f0-9]{32}$/);
    expect(newState()).not.toBe(newState());
  });
  it("sends only the hash of its secret, and knows the editor family", () => {
    const v = newVerifier();
    expect(v.length).toBeGreaterThanOrEqual(43);
    expect(challengeFor(v)).toMatch(/^[a-f0-9]{64}$/);
    expect(challengeFor(v)).not.toContain(v);
    expect(challengeFor("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    for (const ok of ["vscode", "vscode-insiders", "cursor", "windsurf", "vscodium"]) expect(schemeOf(ok)).toBe(ok);
    for (const odd of ["file", "", undefined, "vscode://x"]) expect(schemeOf(odd)).toBe("vscode");
  });
  it("accepts only a well-formed callback with a code, never a token", () => {
    const state = "a".repeat(32);
    const code = "Zm9vYmFyYmF6cXV4MTIzNDU2";
    expect(parseAuthCallback({ path: "/auth", query: `code=${code}&state=${state}` })).toEqual({ code, state });
    for (const bad of [
      { path: "/other", query: `code=${code}&state=${state}` }, { path: "/auth", query: `state=${state}` }, { path: "/auth", query: `code=${code}` },
      { path: "/auth", query: `code=short&state=${state}` }, { path: "/auth", query: `code=${code}&state=xyz` }, { path: "/auth", query: `token=${token}&state=${state}` },
    ]) expect(parseAuthCallback(bad)).toBeNull();
  });
});

const note = (id: string, at: string, over: Partial<Notification> = {}): Notification => ({ id, type: "ASSIGNED", surfacedAt: at, read: false, title: id, ...over }) as Notification;

describe("notification polling", () => {
  it("announces only unread items newer than what was seen", () => {
    const items = [note("c", "2026-03-03"), note("b", "2026-03-02", { read: true }), note("a", "2026-03-01")];
    expect(pickNew(items, "2026-03-01").fresh.map((n) => n.id)).toEqual(["c"]);
    expect(pickNew(items, "2026-03-01").newest).toBe("2026-03-03");
    expect(pickNew(items, undefined)).toEqual({ fresh: [], newest: "2026-03-03" }); // first run: just record
    expect(pickNew([], "2026-03-01")).toEqual({ fresh: [], newest: "2026-03-01" });
  });

  it("records the first poll quietly, then reports new items once", async () => {
    let seen: string | undefined;
    let inbox = [note("a", "2026-03-01")];
    const got: string[][] = [];
    const poller = new NotificationPoller({ fetch: async () => inbox, getLastSeen: () => seen, setLastSeen: (v) => { seen = v; }, onNew: (f) => got.push(f.map((n) => n.id)), intervalMs: 1000 });
    expect(await poller.pollOnce()).toEqual([]);
    expect(seen).toBe("2026-03-01");
    inbox = [note("b", "2026-03-02"), ...inbox];
    expect((await poller.pollOnce()).map((n) => n.id)).toEqual(["b"]);
    await poller.pollOnce();
    expect(got).toEqual([["b"]]);
  });

  it("keeps a marker per VS Code workspace, so one folder cannot hide notifications from another", async () => {
    const inbox = [note("a", "2026-03-01")];
    const mk = (marker: { seen?: string }, got: string[]) =>
      new NotificationPoller({ fetch: async () => inbox, getLastSeen: () => marker.seen, setLastSeen: (v) => { marker.seen = v; }, onNew: (f) => got.push(...f.map((n) => n.id)), intervalMs: 1000 });
    const one = { seen: undefined as string | undefined }, two = { seen: undefined as string | undefined };
    const gotOne: string[] = [], gotTwo: string[] = [];
    const a = mk(one, gotOne), b = mk(two, gotTwo);
    await a.pollOnce(); await b.pollOnce(); // first look only sets each marker
    inbox.unshift(note("b", "2026-03-02"));
    await a.pollOnce(); // folder one sees it and moves its marker
    expect(gotOne).toEqual(["b"]);
    expect(two.seen).toBe("2026-03-01"); // folder two is untouched
    await b.pollOnce();
    expect(gotTwo).toEqual(["b"]);
  });

  it("survives errors and schedules the next poll until stopped", async () => {
    const timers: (() => void)[] = [];
    const errors: unknown[] = [];
    let calls = 0;
    const poller = new NotificationPoller({
      fetch: async () => { calls++; if (calls === 1) throw new Error("down"); return []; }, getLastSeen: () => undefined, setLastSeen: () => {}, onNew: () => {},
      onError: (e) => errors.push(e), intervalMs: 5, schedule: (fn) => { timers.push(fn); return timers.length; }, cancel: () => {},
    });
    poller.start();
    await new Promise((r) => setTimeout(r, 10));
    expect(errors).toHaveLength(1);
    expect(timers).toHaveLength(1);
    timers[0]();
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toBe(2);
    poller.stop();
    timers[1]?.();
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toBe(2);
  });
});

describe("which notifications interrupt", () => {
  const sel = { mode: "some" as const, projects: [{ id: "p1", key: "SYN", name: "S" }] };
  const n = (type: Notification["type"], projectId: string | null) => note("x", "2026-03-01", { type, projectId });
  it("only chosen projects, except project-less ones and chat mentions", () => {
    expect(shouldToast(n("ASSIGNED", "p1"), sel)).toBe(true);
    expect(shouldToast(n("ASSIGNED", "p2"), sel)).toBe(false);
    expect(shouldToast(n("MENTIONED", null), sel)).toBe(true); // no project (for example a direct message)
    expect(shouldToast(n("CHAT_MENTION", "p2"), sel)).toBe(true); // from a project that is not chosen
    expect(shouldToast(n("ASSIGNED", "p2"), { mode: "all" })).toBe(true);
  });
  it("with no project chosen only project-less notifications and chat mentions get through", () => {
    expect(shouldToast(n("ASSIGNED", "p1"), undefined)).toBe(false);
    expect(shouldToast(n("MENTIONED", null), undefined)).toBe(true);
    expect(shouldToast(n("CHAT_MENTION", "p1"), undefined)).toBe(true);
  });
  it("leaves quiet kinds in the inbox, and includes failing checks", () => {
    expect(shouldToast(n("STATUS_CHANGED", "p1"), sel)).toBe(false);
    expect(shouldToast(n("CI_FAILED", "p1"), sel)).toBe(true);
  });
  it("labels age and picks icons", () => {
    const now = Date.parse("2026-03-10T12:00:00Z");
    expect(ageLabel("2026-03-10T11:59:40Z", now)).toBe("just now");
    expect(ageLabel("2026-03-10T11:55:00Z", now)).toBe("5m");
    expect(ageLabel("2026-03-10T09:00:00Z", now)).toBe("3h");
    expect(ageLabel("2026-03-08T12:00:00Z", now)).toBe("2d");
    expect(ageLabel("2026-01-02T12:00:00Z", now)).toMatch(/Jan/);
    expect(notificationIcon("OVERDUE")).toBe("warning");
    expect(notificationIcon("NOPE" as never)).toBe("bell");
  });
});
