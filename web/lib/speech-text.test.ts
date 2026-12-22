import { describe, expect, it } from "vitest";
import { fillPrompt, forSpeech, pathTail, speechPathTokens } from "./speech-text";

describe("fillPrompt", () => {
  it("fills single-brace placeholders", () => {
    expect(fillPrompt("hi {name}!", { name: "ao" })).toBe("hi ao!");
  });
  it("leaves unknown and double-brace placeholders alone", () => {
    expect(fillPrompt("{a} {{b}}", { a: "1" })).toBe("1 {{b}}");
  });
});

describe("speechPathTokens", () => {
  it("collapses absolute paths to basename", () => {
    expect(speechPathTokens("open /home/user/projects/app.py now")).toBe(
      "open app.py now",
    );
  });
  it("keeps plain english slashes", () => {
    expect(speechPathTokens("yes/no answer")).toBe("yes/no answer");
  });
  it("preserves trailing punctuation", () => {
    expect(speechPathTokens("see /a/b/c.py.")).toBe("see c.py.");
  });
});

describe("forSpeech", () => {
  it("strips code blocks and markdown", () => {
    expect(forSpeech("run `ls` ```\ncode\n``` end")).toContain("run ls");
    expect(forSpeech("```\nx\n```")).toContain("code block omitted");
    expect(forSpeech("[link text](https://x.com)")).toContain("link text");
    expect(forSpeech("see https://x.com")).toContain("link");
  });
  it("strips list bullets and heading marks", () => {
    expect(forSpeech("- item one\n1. item two")).not.toContain("-");
    expect(forSpeech("# title").trim()).toBe("title");
  });
  it("softens colons and semicolons", () => {
    expect(forSpeech("note: x")).toBe("note, x");
  });
});

describe("pathTail", () => {
  it("returns the basename", () => {
    expect(pathTail("/a/b/c")).toBe("c");
    expect(pathTail("")).toBe("?");
    expect(pathTail(null)).toBe("?");
  });
});
