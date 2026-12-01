import { describe, expect, it } from "vitest";
import { ensureFrontmatter } from "../src/schemas";

function field(key: "name" | "description", path: string, description: string): string {
  const out = ensureFrontmatter(path, description, "- [stated] x");
  return new RegExp(`^${key}: (.*)$`, "m").exec(out)![1]!;
}

describe("ensureFrontmatter YAML escaping", () => {
  // The escapes emitted are shared by JSON and YAML, so JSON.parse decodes the scalar.
  it.each([
    ["a trailing backslash", "ends with \\"],
    ["a Windows path", "files in C:\\Users\\new"],
    ["a backslash before a quote", 'say \\"hi\\"'],
    ["double quotes", 'the "best" style'],
    ["newlines and tabs", "one\r\ntwo\tthree"],
    ["control characters", "a\u0000b\u001bc\u007fd\u0085e\u009f"],
    ["line separators and a BOM", "a\u2028b\u2029c\ufeffd\uffff"],
    ["non-ASCII text", "café ☕ 𝌆"],
  ])("round-trips %s", (_label, description) => {
    const scalar = field("description", "/a.md", description);
    expect(scalar).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/);
    expect(JSON.parse(scalar)).toBe(description);
  });

  it("writes backslashes as escaped backslashes", () => {
    expect(field("description", "/a.md", "C:\\Users\\")).toBe('"C:\\\\Users\\\\"');
  });

  it.each([
    "true", "false", "null", "yes", "no", "on", "off", "y", "n",
    "123", "007", "1_000", "1.5", "1.", "1e3", "1e-3", "0x1f", "0o17", "0b10", "2024-01-31",
  ])("quotes the ambiguous name %s", (name) => {
    expect(field("name", `/notes/${name}.md`, "d")).toBe(`"${name}"`);
  });

  it.each(["style", "true-story", "nullable", "123-notes", "2024-plan", "1.2.3", "v2"])(
    "leaves the name %s unquoted",
    (name) => {
      expect(field("name", `/notes/${name}.md`, "d")).toBe(name);
    },
  );
});
