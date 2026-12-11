import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { MENTION_SCRIPT } from "./mention-script";

function setup(withTasks: boolean) {
  const dom = new JSDOM('<textarea id="b"></textarea><div id="s" style="display:none"></div>', { runScripts: "outside-only" });
  const w = dom.window as unknown as Window & { eval(s: string): unknown; Event: typeof Event };
  const asked: string[] = [];
  (w as unknown as Record<string, unknown>).asked = asked;
  w.eval(MENTION_SCRIPT);
  w.eval(`window.api = attachMentions(document.getElementById("b"), document.getElementById("s"), () => [{ userId: "u2", name: "Bea" }, { userId: "u3", name: "Ben" }]${withTasks ? ", (q) => window.asked.push(q)" : ""});`);
  const box = w.document.getElementById("b") as HTMLTextAreaElement;
  const panel = w.document.getElementById("s") as HTMLElement;
  const api = (w as unknown as { api: { key(e: unknown): boolean; showTasks(q: string, t: unknown[]): void } }).api;
  const type = (text: string) => { box.value = text; box.selectionStart = box.selectionEnd = text.length; box.dispatchEvent(new w.Event("input")); };
  const key = (k: string) => api.key({ key: k, preventDefault() {} });
  return { w, box, panel, api, asked, type, key };
}

describe("@mention suggestions", () => {
  it("suggest people and insert a mention link", () => {
    const s = setup(true);
    s.type("hi @Be");
    expect(s.panel.style.display).toBe("block");
    expect(s.panel.textContent).toBe("BeaBen");
    s.key("ArrowDown"); s.key("Enter");
    expect(s.box.value).toBe("hi [@Ben](mention:u3) ");
    expect(s.panel.style.display).toBe("none");
  });
});

describe("task suggestions", () => {
  it("ask after a short pause for a #word or a partial key, and insert the plain key", () => {
    vi.useFakeTimers();
    const s = setup(true);
    s.type("see #login");
    vi.advanceTimersByTime(200);
    expect(s.asked).toEqual(["login"]);
    s.api.showTasks("login", [{ key: "SYN-4", title: "Login <b>bug</b>" }, { key: "SYN-9", title: "Other" }]);
    expect(s.panel.style.display).toBe("block");
    expect(s.panel.innerHTML).not.toContain("<b>");
    s.key("Enter");
    expect(s.box.value).toBe("see SYN-4 ");
    s.type("also SYN-1");
    vi.advanceTimersByTime(200);
    expect(s.asked).toEqual(["login", "SYN-1"]);
    vi.useRealTimers();
  });
  it("ignore an answer for something no longer typed, and do not trigger on ordinary words", () => {
    vi.useFakeTimers();
    const s = setup(true);
    s.type("fix #log");
    vi.advanceTimersByTime(200);
    s.type("fix #logout");
    s.api.showTasks("log", [{ key: "SYN-1", title: "stale" }]);
    expect(s.panel.style.display).toBe("none");
    s.type("a well-known thing");
    vi.advanceTimersByTime(300);
    s.type("version 2-3");
    vi.advanceTimersByTime(300);
    expect(s.asked).toEqual(["log", "logout"]); // the two #words, nothing for "well-known" or "2-3"
    vi.useRealTimers();
  });
  it("do nothing at all when the page does not ask for tasks (the comment box)", () => {
    vi.useFakeTimers();
    const s = setup(false);
    s.type("see #login and SYN-4");
    vi.advanceTimersByTime(500);
    expect(s.asked).toEqual([]);
    expect(s.panel.style.display).toBe("none");
    vi.useRealTimers();
  });
  it("hide with Escape and leave the text alone", () => {
    vi.useFakeTimers();
    const s = setup(true);
    s.type("#abc");
    vi.advanceTimersByTime(200);
    s.api.showTasks("abc", [{ key: "SYN-2", title: "x" }]);
    s.key("Escape");
    expect(s.panel.style.display).toBe("none");
    expect(s.box.value).toBe("#abc");
    vi.useRealTimers();
  });
});
