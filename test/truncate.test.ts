import { describe, expect, it } from "vitest";
import { truncate } from "../src/schemas";

const SUFFIX = " …";
const FAMILY = "👨‍👩‍👧‍👦";

describe("truncate", () => {
  it("returns short text trimmed and unchanged", () => {
    expect(truncate("  abc  ", 3)).toBe("abc");
    expect(truncate("ab😀", 4)).toBe("ab😀");
  });

  it("cuts plain text at max and trims trailing whitespace", () => {
    expect(truncate("abcdef", 3)).toBe(`abc${SUFFIX}`);
    expect(truncate("ab cdef", 3)).toBe(`ab${SUFFIX}`);
  });

  it("does not split a surrogate pair", () => {
    expect(truncate("ab😀cd", 3)).toBe(`ab${SUFFIX}`);
    expect(truncate("ab😀cd", 4)).toBe(`ab😀${SUFFIX}`);
  });

  it.each([
    ["emoji ZWJ sequence", FAMILY],
    ["skin tone modifier", "👍🏽"],
    ["flag", "🇮🇳"],
    ["combining marks", "ẹ́"],
    ["CRLF", "\r\n"],
  ])("does not split a grapheme cluster: %s", (_name, cluster) => {
    const text = `ab${cluster}cd`;
    for (let max = 2; max < 2 + cluster.length; max++) {
      expect(truncate(text, max)).toBe(`ab${SUFFIX}`);
    }
  });

  it("drops a leading cluster that is longer than max", () => {
    expect(truncate(`${FAMILY} family`, 3)).toBe(SUFFIX);
  });

  it("never exceeds max UTF-16 units before the suffix", () => {
    const text = `a😀 é${FAMILY}🇮🇳🇮🇳 z`.repeat(3);
    for (let max = 0; max < text.length; max++) {
      const out = truncate(text, max);
      expect(out.endsWith(SUFFIX)).toBe(true);
      const kept = out.slice(0, -SUFFIX.length);
      expect(kept.length).toBeLessThanOrEqual(max);
      expect(text.startsWith(kept)).toBe(true);
      expect(kept).not.toMatch(/\p{Surrogate}/u);
    }
  });

  it("cuts a large input on a cluster boundary at the recall slice size", () => {
    // Each cluster is 11 units, so 136 whole clusters fit in 1500.
    expect(truncate(FAMILY.repeat(2600), 1500)).toBe(`${FAMILY.repeat(136)}${SUFFIX}`);
  });
});
