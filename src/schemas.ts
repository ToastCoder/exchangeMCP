import { z } from "zod";

export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
export const MAX_PATH_LENGTH = 256;
export const MAX_REQUEST_BYTES = 512 * 1024;

const SEGMENT = /^[a-z0-9][a-z0-9._-]*$/;

export function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Normalise a memory path: trim, lowercase, ensure a leading `/` and a `.md`
 * suffix, collapse duplicate slashes. Every segment must be `[a-z0-9._-]` and
 * must not start with a dot, so `..` traversal is impossible.
 */
export const pathSchema = z
  .string()
  .min(1)
  .max(MAX_PATH_LENGTH)
  .transform((raw) => {
    let p = raw.trim().toLowerCase().replace(/\/+/g, "/");
    if (!p.startsWith("/")) p = `/${p}`;
    if (!p.endsWith(".md")) p = `${p}.md`;
    return p;
  })
  .refine((p) => p.length <= MAX_PATH_LENGTH, "path is too long")
  .refine(
    (p) => p.slice(1).split("/").every((s) => SEGMENT.test(s)),
    "path segments may only contain a-z, 0-9, '.', '_' and '-', and must not start with '.'",
  );

/** A prefix for list_memories, e.g. `/writing` or `/writing/`. No `.md` added. */
export const prefixSchema = z
  .string()
  .max(MAX_PATH_LENGTH)
  .transform((raw) => {
    let p = raw.trim().toLowerCase().replace(/\/+/g, "/");
    if (!p.startsWith("/")) p = `/${p}`;
    return p;
  })
  .refine((p) => /^\/[a-z0-9._\/-]*$/.test(p), "invalid prefix");

export const descriptionSchema = z
  .string()
  .transform((d) => d.replace(/\s+/g, " ").trim())
  .pipe(z.string().min(1, "description is required").max(300));

export const sourceSchema = z
  .string()
  .transform((s) => s.trim().toLowerCase())
  .pipe(z.string().regex(/^[a-z0-9][a-z0-9._-]{0,31}$/, "source must be a short client name such as 'claude'"));

export const tagsSchema = z
  .array(z.string())
  .max(20)
  .transform((tags) => [...new Set(tags.map((t) => t.trim().toLowerCase()).filter(Boolean))])
  .pipe(z.array(z.string().max(50)));

export const querySchema = z
  .string()
  .transform((q) => q.trim())
  .pipe(z.string().min(1, "query is required").max(500));

export const limitSchema = z.number().int().min(1).max(50);

export function bodySchema(maxBytes: number) {
  return z
    .string()
    .refine((b) => byteLength(b) <= maxBytes, `body exceeds ${maxBytes} bytes`);
}

export function nonEmptyBodySchema(maxBytes: number) {
  return z
    .string()
    .refine((b) => b.trim().length > 0, "content is required")
    .refine((b) => byteLength(b) <= maxBytes, `content exceeds ${maxBytes} bytes`);
}

/** Format a ZodError as a short, client-readable message. */
export function formatZodError(err: z.ZodError): string {
  return err.issues
    .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
    .join("; ");
}

/**
 * Match a leading YAML frontmatter block, or return null. A body opening with
 * `---` may just be a markdown horizontal rule, so the block must be closed by
 * a `---` line and read as mapping metadata: a top-level `name:` or
 * `description:` key, preceded only by other YAML (no prose or bullets).
 */
function matchFrontmatter(body: string): RegExpExecArray | null {
  const m = /^\uFEFF?(?:[ \t]*\r?\n)*---\r?\n((?:.*\r?\n)*?)---(?:\r?\n|$)/.exec(body);
  if (!m) return null;
  let listAllowed = false; // true under a key with no inline value, e.g. `tags:`
  for (const line of m[1]!.split(/\r?\n/)) {
    if (/^(?:name|description):(?:\s|$)/.test(line)) return m;
    if (/^(?:\s|#|$)/.test(line)) continue; // blank, comment or nested
    if (listAllowed && /^-(?:\s|$)/.test(line)) continue;
    if (!/^[\w"'][^:]*:(?:\s|$)/.test(line)) return null;
    listAllowed = /:\s*(?:#.*)?$/.test(line);
  }
  return null;
}

/**
 * Format a YAML double-quoted scalar. JSON.stringify escapes backslashes, quotes,
 * newlines and C0 controls in a YAML-compatible way; the rest are escaped here.
 */
function yamlQuote(value: string): string {
  return JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * If the body has no YAML frontmatter, prepend one following the memory-file
 * convention (name + description), so every stored memory is a well-formed
 * markdown file.
 */
export function ensureFrontmatter(path: string, description: string, body: string): string {
  if (matchFrontmatter(body)) return body;
  const name = path.split("/").pop()!.replace(/\.md$/, "");
  // A plain `true`, `null` or `123` would be read as a non-string, so quote those.
  const plain =
    SEGMENT.test(name) &&
    !/^(true|false|null|yes|no|on|off|y|n)$/i.test(name) &&
    !/^(0b[01_]+|0o[0-7_]+|0x[0-9a-f_]+|\d[\d_]*(\.[\d_]*)?(e-?\d+)?|\d{4}-\d\d?-\d\d?)$/i.test(name);
  const rest = body.trim();
  return `---\nname: ${plain ? name : yamlQuote(name)}\ndescription: ${yamlQuote(description)}\n---\n${rest ? `\n${rest}\n` : ""}`;
}

/** Reserved path: an auto-generated index of every memory (never stored). */
export const INDEX_PATH = "/index.md";

/** Remove a leading YAML frontmatter block; saves tokens when the description is shown separately. */
export function stripFrontmatter(body: string): string {
  const m = matchFrontmatter(body);
  return (m ? body.slice(m[0].length) : body).trim();
}

const graphemes = new Intl.Segmenter();

/**
 * Trim and cut to at most `max` UTF-16 units, adding an ellipsis when cut. The
 * cut never lands inside a grapheme cluster (surrogate pair, emoji ZWJ sequence,
 * combining marks), so the result may be shorter than `max`.
 */
export function truncate(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  // containing() looks up the one cluster at `max` without iterating those before it.
  const end = graphemes.segment(t).containing(max)?.index ?? 0;
  return `${t.slice(0, end).trimEnd()} …`;
}
