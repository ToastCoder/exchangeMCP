import { describe, expect, it } from "vitest";
import { ensureFrontmatter, stripFrontmatter } from "../src/schemas";

const ensure = (body: string) => ensureFrontmatter("/notes/a.md", "desc", body);
const ADDED = '---\nname: a\ndescription: "desc"\n---\n';

describe("frontmatter detection", () => {
  it.each([
    ["horizontal rules around bullets", "---\n- [stated] important fact\n---\n- [stated] second fact"],
    ["bullets before a name key", "---\n- [stated] important fact\nname: x\n---\nrest"],
    ["bullets after a key with an inline value", "---\ntitle: x\n- [stated] important fact\nname: x\n---"],
    ["prose between rules", "---\nimportant fact\n---\nrest"],
    ["a mapping without name or description", "---\nimportant: fact\n---\nrest"],
    ["no closing line", "---\nname: x\nimportant fact"],
    ["a longer opening rule", "----\nname: x\n---\nrest"],
    ["a longer closing rule", "---\nname: x\n----\nrest"],
    ["an opening line with trailing text", "--- important\nname: x\n---\nrest"],
    ["an empty block", "---\n---\nname: x\n---"],
  ])("treats %s as content", (_label, body) => {
    expect(stripFrontmatter(body)).toBe(body);
    expect(ensure(body)).toBe(`${ADDED}\n${body}\n`);
    expect(stripFrontmatter(ensure(body))).toBe(body);
  });

  it.each([
    ["LF", "---\nname: x\ndescription: y\n---\n\n- [stated] fact\n"],
    ["CRLF", "---\r\nname: x\r\ndescription: y\r\n---\r\n\r\n- [stated] fact\r\n"],
    ["only a description", "---\ndescription: y\n---\n- [stated] fact"],
    ["leading blank lines", "\n\n---\nname: x\n---\n- [stated] fact"],
    ["an indented tag list", "---\ntags:\n  - a\n  - b\nname: x\n---\n- [stated] fact"],
    ["an unindented tag list", "---\ntags:\n- a\n- b\nname: x\n---\n- [stated] fact"],
    ["comments and blank lines", "---\n# meta\n\nname: x\n---\n- [stated] fact"],
  ])("recognises frontmatter with %s", (_label, body) => {
    expect(ensure(body)).toBe(body);
    expect(stripFrontmatter(body)).toBe("- [stated] fact");
  });

  it("recognises frontmatter that ends the body", () => {
    const body = "---\nname: x\n---";
    expect(ensure(body)).toBe(body);
    expect(stripFrontmatter(body)).toBe("");
  });
});
