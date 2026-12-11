// CLI regressions against installed Pi, with no model calls or credentials.
import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { AgentRunner, childToolList } from "../../plugins/pstack/pi/agents.ts";
import { findPiPackage } from "../../tools/pi-package.mjs";
import { useWorld } from "./harness.mjs";

const piDir = findPiPackage();
const noNode = spawnSync("node", ["--version"]).status !== 0;
const setup = useWorld();
if (process.env.PSTACK_PI_REQUIRE_RUNTIME === "1" && (!piDir || noNode)) throw new Error("The Pi runtime tests require an installed Pi package and node.");

describe.skipIf(!piDir || noNode)("installed Pi child startup", () => {
  for (const [isolation, installed] of [[undefined, false], ["worktree", false], ["worktree", true]]) {
    test(`loads pstack once, isolation=${isolation}, globally installed=${installed}`, async () => {
      const { w, pi, ctx } = setup({ ctx: { model: null } });
      if (installed) writeFileSync(join(w.agentDir, "settings.json"), JSON.stringify({ packages: [join(import.meta.dir, "../..")] }));
      execFileSync("git", ["init", "-b", "main", w.cwd], { stdio: "ignore" });
      execFileSync("git", ["-C", w.cwd, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "base"], { stdio: "ignore" });
      // Isolate Pi's configuration without modifying the test runner's environment.
      const config = join(w.agentDir, "environment.mjs");
      writeFileSync(config, `process.env.PI_CODING_AGENT_DIR = ${JSON.stringify(w.agentDir)};`);
      const runner = new AgentRunner(pi.api, {
        ...w.settings,
        pi: { command: "node", args: ["--import", config, join(piDir, "dist/cli.js")] },
      });
      try {
        // /loop without arguments only prints usage. A handled command proves
        // pstack loaded, without starting a model run in the child.
        const started = await runner.start({ description: "startup probe", prompt: "/loop", isolation }, ctx);
        const result = await runner.wait(started.agent.id);
        expect(result.finalText).toContain("consumed the prompt as an extension command");
        expect(result.exitCode).toBe(0);
      } finally {
        await runner.stopAll();
      }
    }, 15000);
  }
});

describe.skipIf(!piDir)("installed Pi tool allowlist", () => {
  // Pi registers the session's tools from --tools; an MCP server's tools reach it the same way as
  // these SDK tools, named mcp__<server>__<tool>.
  test("an agent file's tools: list keeps out MCP tools it does not name", async () => {
    const pi = await import(pathToFileURL(join(piDir, "dist/index.js")).href);
    const root = mkdtempSync(join(tmpdir(), "pstack-tools-"));
    const tool = (name) => ({ name, label: name, description: `The ${name} tool.`, parameters: { type: "object", properties: {} }, execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }) });
    const registered = async (tools) => {
      const [agentDir, cwd] = ["agent", "work"].map((name) => join(root, name));
      mkdirSync(agentDir, { recursive: true });
      mkdirSync(cwd, { recursive: true });
      const resourceLoader = new pi.DefaultResourceLoader({ cwd, agentDir, noExtensions: true, noContextFiles: true });
      await resourceLoader.reload();
      const { session } = await pi.createAgentSession({ cwd, agentDir, resourceLoader, tools, customTools: [tool("mcp__srv__write"), tool("mcp__docs__search")], sessionManager: pi.SessionManager.inMemory() });
      try {
        return session.getAllTools().map((t) => t.name);
      } finally {
        session.dispose();
      }
    };
    try {
      // Without the added entry Pi keeps every MCP tool, which is what the list must not allow.
      expect(await registered(["read", "grep"])).toContain("mcp__srv__write");
      const limited = await registered(childToolList(["read", "grep"]));
      expect(limited).toContain("read");
      expect(limited).not.toContain("mcp__srv__write");
      expect(limited).not.toContain("mcp__docs__search");
      const named = await registered(childToolList(["read", "mcp__docs__*"]));
      expect(named).toContain("mcp__docs__search");
      expect(named).not.toContain("mcp__srv__write");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
