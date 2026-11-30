import { INDEX_PATH } from "./schemas";
import type { MemoryStore } from "./storage/types";

const MAX_INDEX_LINES = 200;

/**
 * Auto-generated index of all memories: one `- path — description` line each.
 * It is computed on read (never stored), so it can never go stale. Models read
 * it once to find the right file instead of calling list/search repeatedly.
 */
export async function renderIndex(store: MemoryStore): Promise<string> {
  const items = await store.list();
  const shown = items.slice(0, MAX_INDEX_LINES);
  const lines = shown.map((m) => `- ${m.path} — ${m.description}`);
  const more = items.length > shown.length ? `\n(+${items.length - shown.length} more: use list_memories with a prefix)` : "";
  if (items.length === 0) return "# Memory index\n\n(empty)";
  return `# Memory index (${items.length})\n\n${lines.join("\n")}${more}`;
}

export function isIndexPath(path: string): boolean {
  return path === INDEX_PATH;
}
