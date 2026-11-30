import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { isIndexPath, renderIndex } from "./indexfile";
import type { MemoryStore } from "./storage/types";
import {
  INDEX_PATH,
  bodySchema,
  byteLength,
  descriptionSchema,
  ensureFrontmatter,
  limitSchema,
  nonEmptyBodySchema,
  pathSchema,
  prefixSchema,
  querySchema,
  sourceSchema,
  stripFrontmatter,
  tagsSchema,
  truncate,
} from "./schemas";

export const SERVER_NAME = "exchange";
export const SERVER_VERSION = "0.2.0";

export interface ServerOptions {
  store: MemoryStore;
  /** Public origin of this Worker, used to build citation URLs (no token included). */
  baseUrl: string;
  maxBodyBytes: number;
}

// Output budgets: keep tool results small so they cost few tokens.
const RECALL_DEFAULT_HITS = 3;
const RECALL_BODY_CHARS = 1500;
const RECALL_TOTAL_CHARS = 6000;
const PREVIEW_CHARS = 400;
const LIST_MAX_ITEMS = 100;

// Sent to every client once per connection, so it is kept short.
const INSTRUCTIONS =
  "Shared memory across the user's AI apps. When past context may matter, call recall(query) once with 2-3 keywords. " +
  `read_memory("${INDEX_PATH}") lists every topic. Save durable facts the user stated with write_memory/append_memory ` +
  "(frontmatter, then '- [stated] fact' bullets). Never store secrets, passwords or keys.";

const SAFETY = "Durable user-stated facts only; never secrets or passwords.";

function text(value: string): CallToolResult {
  return { content: [{ type: "text", text: value }] };
}

function error(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

const RESERVED = `${INDEX_PATH} is auto-generated and read-only.`;

function memoryUrl(baseUrl: string, path: string): string {
  return `${baseUrl}/memory${path}`;
}

/** Create a fresh MCP server bound to a store. Called once per request (stateless). */
export function createMcpServer({ store, baseUrl, maxBodyBytes }: ServerOptions): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: INSTRUCTIONS, jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
  );

  const path = pathSchema.describe("Memory path like /writing/style.md (lowercase, .md added if missing).");
  const source = sourceSchema.describe("Writing client: claude, chatgpt, gemini, ...");

  server.registerTool(
    "recall",
    {
      title: "Recall memories",
      description:
        "Best first call. Searches the user's shared memory and returns the top matches with their content in one step. " +
        "Use 2-3 keywords.",
      inputSchema: {
        query: querySchema.describe("Keywords, e.g. 'writing style'."),
        limit: limitHint(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, limit }) => {
      const hits = await store.search(query, limit ?? RECALL_DEFAULT_HITS);
      if (hits.length === 0) return text(`No memories match "${query}". Try other keywords or read_memory("${INDEX_PATH}").`);
      let used = 0;
      const parts: string[] = [];
      for (const h of hits) {
        const room = Math.min(RECALL_BODY_CHARS, RECALL_TOTAL_CHARS - used);
        if (room <= 0) break;
        const body = truncate(stripFrontmatter(h.body), room);
        used += body.length;
        parts.push(`${h.path} — ${h.description}\n${body}`);
      }
      return text(parts.join("\n\n"));
    },
  );

  server.registerTool(
    "search_memory",
    {
      title: "Search memory",
      description:
        "Ranked search over all memories. Returns path, description and a short preview per hit. Use read_memory for the full file.",
      inputSchema: {
        query: querySchema.describe("Keywords to search for."),
        limit: limitSchema.optional().describe("Max results (1-50, default 10)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, limit }) => {
      const hits = await store.search(query, limit ?? 10);
      if (hits.length === 0) return text(`No memories match "${query}".`);
      const lines = hits.map((h) => {
        const body = stripFrontmatter(h.body);
        const preview = body.length <= PREVIEW_CHARS ? body : h.snippet.replace(/\s+/g, " ").trim();
        return `${h.path} — ${h.description}\n${preview}`;
      });
      return text(lines.join("\n\n"));
    },
  );

  server.registerTool(
    "read_memory",
    {
      title: "Read memory",
      description: `Read one memory file in full. Pass "${INDEX_PATH}" for an index of all memories.`,
      inputSchema: { path },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ path }) => {
      if (isIndexPath(path)) return text(await renderIndex(store));
      const m = await store.get(path);
      return m ? text(m.body) : error(`No memory at ${path}. Try read_memory("${INDEX_PATH}").`);
    },
  );

  server.registerTool(
    "list_memories",
    {
      title: "List memories",
      description: "List memory paths with descriptions, optionally under a folder prefix like '/writing'.",
      inputSchema: {
        prefix: prefixSchema.optional().describe("Only paths starting with this, e.g. '/writing'."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ prefix }) => {
      const items = await store.list(prefix);
      if (items.length === 0) return text(prefix ? `No memories under ${prefix}.` : "No memories saved yet.");
      const shown = items.slice(0, LIST_MAX_ITEMS);
      const lines = shown.map((m) => `- ${m.path} — ${m.description}`);
      const more = items.length > shown.length ? `\n(+${items.length - shown.length} more; narrow with a prefix)` : "";
      return text(lines.join("\n") + more);
    },
  );

  server.registerTool(
    "write_memory",
    {
      title: "Write memory",
      description:
        "Create or overwrite a memory file. Body: frontmatter (name, description) then '- [stated] fact' bullets " +
        "(frontmatter is added if missing). Read an existing file first and keep facts that are still true. " +
        SAFETY,
      inputSchema: {
        path,
        description: descriptionSchema.describe("One-line summary."),
        body: bodySchema(maxBodyBytes).describe(`Markdown, max ${maxBodyBytes} bytes.`),
        tags: tagsSchema.optional().describe("Optional topic tags."),
        source,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ path, description, body, tags, source }) => {
      if (isIndexPath(path)) return error(RESERVED);
      const full = ensureFrontmatter(path, description, body);
      if (byteLength(full) > maxBodyBytes) return error(`body exceeds ${maxBodyBytes} bytes`);
      const m = await store.put({ path, description, body: full, tags: tags ?? [], source });
      return text(`Saved ${m.path}.`);
    },
  );

  server.registerTool(
    "append_memory",
    {
      title: "Append to memory",
      description:
        "Add lines such as '- [stated] fact' to the end of an existing memory without rewriting it. Use write_memory to create. " +
        SAFETY,
      inputSchema: {
        path,
        content: nonEmptyBodySchema(maxBodyBytes).describe("Text to append."),
        source,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ path, content, source }) => {
      if (isIndexPath(path)) return error(RESERVED);
      const res = await store.append(path, content.replace(/\s+$/, "") + "\n", source, maxBodyBytes);
      if (res.ok) return text(`Appended to ${res.memory.path}.`);
      if (res.reason === "not_found") return error(`No memory at ${path}. Create it first with write_memory.`);
      return error(`Appending would exceed the ${maxBodyBytes}-byte limit for ${path}. Consolidate it with write_memory.`);
    },
  );

  server.registerTool(
    "delete_memory",
    {
      title: "Delete memory",
      description: "Permanently delete a memory. Only when the user explicitly asks to forget it.",
      inputSchema: { path },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ path }) => {
      if (isIndexPath(path)) return error(RESERVED);
      const deleted = await store.delete(path);
      return deleted ? text(`Deleted ${path}.`) : error(`No memory at ${path}.`);
    },
  );

  server.registerTool(
    "health_check",
    {
      title: "Health check",
      description: "Check that the memory server and its database are working. Use when memory calls fail.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const started = Date.now();
      const status = { server: SERVER_NAME, version: SERVER_VERSION };
      try {
        const memories = await store.count();
        return text(JSON.stringify({ ...status, status: "ok", database: "ok", memories, latency_ms: Date.now() - started }));
      } catch {
        // Database error details are deliberately not returned to the client.
        return error(JSON.stringify({ ...status, status: "error", database: "unreachable" }));
      }
    },
  );

  // ---- ChatGPT connector compatibility (search / fetch) ----

  server.registerTool(
    "search",
    {
      title: "Search",
      description: "Search the user's memory. Returns JSON {results:[{id,title,url}]}; id is the memory path, for fetch.",
      inputSchema: { query: querySchema.describe("Search query.") },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query }) => {
      const hits = await store.search(query, 10);
      const results = hits.map((h) => ({ id: h.path, title: h.description, url: memoryUrl(baseUrl, h.path) }));
      return text(JSON.stringify({ results }));
    },
  );

  server.registerTool(
    "fetch",
    {
      title: "Fetch",
      description: "Fetch one memory by id (path from search). Returns JSON {id,title,text,url,metadata}.",
      inputSchema: { id: pathSchema.describe("Memory id (path).") },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      if (isIndexPath(id)) {
        return text(
          JSON.stringify({ id, title: "Memory index", text: await renderIndex(store), url: memoryUrl(baseUrl, id), metadata: {} }),
        );
      }
      const m = await store.get(id);
      if (!m) return error(`No memory with id ${id}.`);
      return text(
        JSON.stringify({
          id: m.path,
          title: m.description,
          text: m.body,
          url: memoryUrl(baseUrl, m.path),
          metadata: { tags: m.tags, source: m.source, created_at: m.createdAt, updated_at: m.updatedAt },
        }),
      );
    },
  );

  return server;
}

function limitHint() {
  return limitSchema.optional().describe(`Max memories (1-50, default ${RECALL_DEFAULT_HITS}).`);
}
