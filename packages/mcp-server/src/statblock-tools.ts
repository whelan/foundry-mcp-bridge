/**
 * lint_statblock: the importer's own 2024-grammar lint as a read-only tool, so a
 * client needs no copy of the bundled lint script. Runs on the MCP host; touches
 * no Foundry world.
 */

import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { lintStatblockNote } from "@foundry-mcp-bridge/statblock-sync";
import type { ToolOutcome } from "./reliability.js";

export const LintStatblockShape = {
  markdown: z.string().min(1).optional(),
  path: z.string().min(1).optional(),
};
const LintStatblock = z.object(LintStatblockShape);
export type LintStatblockArgs = z.infer<typeof LintStatblock>;

export async function runLintStatblock(input: LintStatblockArgs): Promise<ToolOutcome> {
  const steps = ["lint"];
  if ((input.markdown === undefined) === (input.path === undefined)) {
    return { ok: false, steps, error: { code: "VALIDATION", message: "Give exactly one of markdown or path." } };
  }
  let markdown = input.markdown;
  if (input.path !== undefined) {
    if (!isAbsolute(input.path)) {
      return { ok: false, steps, error: { code: "VALIDATION", message: `path must be absolute: ${input.path}` } };
    }
    try {
      markdown = await readFile(input.path, "utf8");
    } catch (e) {
      return { ok: false, steps, error: { code: "VALIDATION", message: `cannot read ${input.path}: ${(e as Error).message}` } };
    }
  }
  const hasFence = /^```statblock\s*$/m.test(markdown!);
  const findings = lintStatblockNote(markdown!);
  const fails = findings.filter((f) => f.severity === "FAIL").length;
  return {
    ok: true,
    steps,
    data: {
      passed: hasFence && fails === 0,
      statblockFound: hasFence,
      fails,
      warnings: findings.length - fails,
      findings,
    },
  };
}
