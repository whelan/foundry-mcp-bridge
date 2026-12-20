import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { z } from "zod";
import { MockFoundry } from "./mock-foundry.js";
import { MockTransport } from "./mock-transport.js";
import { buildServer } from "../../packages/mcp-server/src/server.js";
import { BUNDLED_SKILLS_DIR, loadBundledSkills } from "../../packages/mcp-server/src/skills.js";
import { runLintStatblock } from "../../packages/mcp-server/src/statblock-tools.js";
import { TOOL_CATALOG } from "../../packages/mcp-server/src/tool-groups.js";

const NOTE = (desc: string) =>
  "# Test\n\n```statblock\nlayout: basic-5e\nname: Test\nac: 12\nhp: 10\ncr: 1\nstats: [10, 10, 10, 10, 10, 10]\n" +
  `actions:\n  - name: Claw\n    desc: "${desc}"\n\`\`\`\n`;
const ATTACK_2014 = "Melee Weapon Attack: +5 to hit, reach 5 ft. Hit: 5 (1d6 + 2) slashing damage.";
const ATTACK_2024 = "Melee Attack Roll: +5, reach 5 ft. Hit: 5 (1d6 + 2) slashing damage.";

describe("bundled skills", () => {
  it("serves every folder under skills/, each named after its folder", async () => {
    const warnings: string[] = [];
    const catalog = await loadBundledSkills(BUNDLED_SKILLS_DIR, (w) => warnings.push(w.message));
    const folders = readdirSync(BUNDLED_SKILLS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    expect(warnings).toEqual([]);
    expect(catalog.entries.map((s) => s.frontmatter.name).sort()).toEqual(folders);
    expect(folders).toEqual(expect.arrayContaining(["write-statblock", "foundry-image"]));
  });

  it("only names tools the server actually registers", async () => {
    const catalog = await loadBundledSkills();
    const tools = new Set(Object.keys(TOOL_CATALOG));
    for (const skill of catalog.entries) {
      const text = readFileSync(join(BUNDLED_SKILLS_DIR, skill.uri.replace("skill://", "")), "utf8");
      const named = [...text.matchAll(/`([a-z]+(?:_[a-z]+)+)\b/g)].map((m) => m[1]!);
      const toolish = named.filter((n) => /^(lint|import|generate|check|cancel|upload|update|create)_/.test(n));
      expect(toolish.filter((n) => !tools.has(n)), skill.uri).toEqual([]);
    }
  });

  it("is listed over MCP with the skills extension declared", async () => {
    const server = buildServer(new MockTransport(new MockFoundry()), {}, null, null, null, { skills: await loadBundledSkills() });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "skills-test", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    expect(client.getServerCapabilities()?.extensions).toHaveProperty(["io.modelcontextprotocol/skills"]);
    const list = await client.request({ method: "skills/list", params: {} }, z.any());
    expect(list.skills.map((s: { uri: string }) => s.uri)).toContain("skill://write-statblock/SKILL.md");
    const read = await client.readResource({ uri: "skill://write-statblock/SKILL.md" });
    expect(read.contents[0]).toMatchObject({ mimeType: "text/markdown" });
    await client.close();
  });

  it("declares no skills extension when none is given", async () => {
    const server = buildServer(new MockTransport(new MockFoundry()), {}, null, null, null, {});
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "skills-test", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    expect(client.getServerCapabilities()?.extensions?.["io.modelcontextprotocol/skills"]).toBeUndefined();
    await client.close();
  });
});

describe("lint_statblock", () => {
  it("fails 2014 attack text and passes the 2024 form", async () => {
    const bad = await runLintStatblock({ markdown: NOTE(ATTACK_2014) });
    expect(bad).toMatchObject({ ok: true, data: { passed: false, statblockFound: true, fails: 1 } });
    const good = await runLintStatblock({ markdown: NOTE(ATTACK_2024) });
    expect(good).toMatchObject({ ok: true, data: { passed: true, fails: 0, findings: [] } });
  });

  it("does not pass a note without a statblock fence", async () => {
    expect(await runLintStatblock({ markdown: "# Just prose" })).toMatchObject({
      ok: true,
      data: { passed: false, statblockFound: false, fails: 0 },
    });
  });

  it("reads an absolute path and refuses relative or double input", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fmb-lint-"));
    try {
      const file = join(dir, "note.md");
      writeFileSync(file, NOTE(ATTACK_2024));
      expect(await runLintStatblock({ path: file })).toMatchObject({ ok: true, data: { passed: true } });
      expect(await runLintStatblock({ path: "note.md" })).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
      expect(await runLintStatblock({ path: join(dir, "missing.md") })).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
      expect(await runLintStatblock({})).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
      expect(await runLintStatblock({ path: file, markdown: "x" })).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
