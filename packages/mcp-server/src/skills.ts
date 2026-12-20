/**
 * Skills served over MCP (SEP-2640, io.modelcontextprotocol/skills). The
 * SKILL.md folders under packages/mcp-server/skills/ are the single copy of the
 * how-to for this server's tools: a client that connects to the bridge gets them
 * with the tools, so no repo needs a vendored copy that can drift.
 */

import { fileURLToPath } from "node:url";
import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node";
import type { SkillCatalog, SkillWarning } from "@modelcontextprotocol/server/ext/skills";

/** packages/mcp-server/skills, resolved from src/ or dist/ alike. */
export const BUNDLED_SKILLS_DIR = fileURLToPath(new URL("../skills", import.meta.url));

/**
 * Load the bundled skills. Strict: a malformed skill fails loudly at start
 * rather than silently vanishing from the client's list.
 */
export function loadBundledSkills(
  dir: string = BUNDLED_SKILLS_DIR,
  onWarning?: (w: SkillWarning) => void,
): Promise<SkillCatalog> {
  return loadSkills(dir, { strict: true, onWarning: onWarning ?? ((w) => console.error(`[foundry-mcp-bridge] skills: ${w.path}: ${w.message}`)) });
}
