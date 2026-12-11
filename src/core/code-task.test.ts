import { describe, expect, it } from "vitest";
import { descriptionFromCode, githubLines, titleFromCode } from "./code-task";

describe("task from code", () => {
  it("uses the text after a TODO marker as the title", () => {
    expect(titleFromCode("// TODO: handle expired tokens")).toBe("handle expired tokens");
    expect(titleFromCode("  # FIXME(ann): retry on 502")).toBe("retry on 502");
    expect(titleFromCode("const a = 1;\n/* TODO tidy this up */\nconst b = 2;")).toBe("tidy this up");
    expect(titleFromCode("<!-- TODO: add alt text -->")).toBe("add alt text");
  });
  it("falls back to the first line, without comment marks", () => {
    expect(titleFromCode("// Retry the request\nawait go();")).toBe("Retry the request");
    expect(titleFromCode("function parse(x) {")).toBe("function parse(x) {");
    expect(titleFromCode("   \n  ")).toBe("Follow up on code");
    expect(titleFromCode("// TODO")).toBe("Follow up on code");
  });
  it("shortens very long titles", () => {
    const t = titleFromCode(`// TODO ${"word ".repeat(60)}`);
    expect(t.length).toBeLessThanOrEqual(120);
    expect(t.endsWith("…")).toBe(true);
  });
  it("describes where the code is and includes it", () => {
    const d = descriptionFromCode("let a = 1;\nlet b = 2;", { file: "src/a.ts", startLine: 3, endLine: 4, language: "typescript", url: "https://github.com/o/r/blob/main/src/a.ts#L3-L4" });
    expect(d).toBe("From [`src/a.ts:3-4`](https://github.com/o/r/blob/main/src/a.ts#L3-L4)\n\n```typescript\nlet a = 1;\nlet b = 2;\n```");
    expect(descriptionFromCode("x", { file: "a.ts", startLine: 7, endLine: 7 })).toContain("`a.ts:7`");
  });
  it("does not let code close its own fence, and trims very long selections", () => {
    expect(descriptionFromCode("```\nx\n```", { file: "a.md", startLine: 1, endLine: 3 })).toContain("````");
    const long = descriptionFromCode(Array.from({ length: 100 }, (_, i) => `l${i}`).join("\n"), { file: "a.ts", startLine: 1, endLine: 100 });
    expect(long).toContain("l39");
    expect(long).not.toContain("l40");
    expect(long).toContain("…");
  });
  it("links to lines on GitHub", () => {
    expect(githubLines("o/r", "feature/x", "src/my file.ts", 3, 9)).toBe("https://github.com/o/r/blob/feature/x/src/my%20file.ts#L3-L9");
    expect(githubLines("o/r", "main", "a.ts", 5, 5)).toBe("https://github.com/o/r/blob/main/a.ts#L5");
  });
});
