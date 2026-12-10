// Step 6 of the Eval playbook reads the description of the call that started
// a subagent. Claude Code keeps it in a file beside the subagent's transcript;
// on Pi it is in the parent session's record of the agent, as pi-tools.md says.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { listAgents, pluginRoot, useWorld } from "./harness.mjs";

const setup = useWorld();

test("the parent session's pstack-agents entry holds a subagent's description under the session id in its transcript's file name", async () => {
  const { pi, ctx } = setup();
  await pi.call("agent", { description: "variant B, run 2", prompt: "x" }, ctx);
  const [{ sessionFile }] = await listAgents(pi, ctx);
  const name = basename(sessionFile, ".jsonl");
  const sessionId = name.slice(name.indexOf("_") + 1);

  const entry = pi.entries.find((e) => e.type === "custom" && e.customType === "pstack-agents" && e.data.agent.sessionId === sessionId);
  expect(entry.data.agent.description).toBe("variant B, run 2");

  const mapping = readFileSync(join(pluginRoot, "skills/poteto-mode/references/pi-tools.md"), "utf8");
  const row = mapping.split("\n").find((line) => line.startsWith("| `poteto-mode` |"));
  for (const term of ["`agent-<id>.meta.json`", '`customType: "pstack-agents"`', "`data.agent.description`", "`data.agent.sessionId`"]) {
    expect(row).toContain(term);
  }
});
