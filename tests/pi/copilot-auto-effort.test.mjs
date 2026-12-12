import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { agentEntry, flag, restore, useWorld, waitFor } from "./harness.mjs";

const setup = useWorld();
const copilot = { provider: "github-copilot-compat", id: "parent-model" };

function listenForPolicy(pi, handler) {
  const queries = [];
  pi.api.events = {
    emit(channel, { sessionId, modelId, reply }) {
      expect(channel).toBe("github-copilot-compat:query-auto-effort");
      queries.push({ sessionId, modelId });
      handler(reply);
    },
  };
  return queries;
}

function launchFlags(w) {
  return w.invocations().map((inv) => [inv.argv.includes("--copilot-auto-effort"), flag(inv, "--thinking")]);
}

test("a session effort uses a synchronous Copilot opt-in for the child's model", async () => {
  const { w, pi, ctx } = setup({ sheet: "default effort: session\n", ctx: { model: copilot } });
  const queries = listenForPolicy(pi, (reply) => reply(true));
  const model = "github-copilot-compat/fusion/worker";
  await pi.call("agent", { description: "worker", prompt: "x", model }, ctx);
  expect(flag(w.invocations()[0], "--model")).toBe(model);
  expect(queries).toEqual([{ sessionId: "parent-session", modelId: "fusion/worker" }]);
  expect(launchFlags(w)).toEqual([[true, null]]);
});

test.each([
  ["the event bus is missing", undefined],
  ["the query goes unanswered", () => {}],
  ["auto is off", (reply) => reply(false)],
  ["the reply is truthy and not true", (reply) => reply(1)],
  ["the opt-in arrives after the query", (reply) => queueMicrotask(() => reply(true))],
])("the child uses the fixed effort when %s", async (_reason, handler) => {
  const { w, pi, ctx } = setup({ ctx: { model: copilot } });
  if (handler) listenForPolicy(pi, handler);
  await pi.call("agent", { description: "worker", prompt: "x" }, ctx);
  expect(launchFlags(w)).toEqual([[false, "medium"]]);
});

test("tool and agent-file efforts win, and other providers keep the fixed level", async () => {
  const { w, pi, ctx } = setup({ ctx: { model: copilot } });
  const queries = listenForPolicy(pi, (reply) => reply(true));
  const dir = join(w.agentDir, "pstack-agents");
  mkdirSync(dir);
  writeFileSync(join(dir, "fixed.md"), "---\neffort: low\n---\nDo the task.\n");
  await pi.call("agent", { description: "tool effort", prompt: "x", effort: "high" }, ctx);
  await pi.call("agent", { description: "file effort", prompt: "x", subagent_type: "fixed" }, ctx);
  await pi.call("agent", { description: "other provider", prompt: "x", model: "github-copilot/worker" }, ctx);
  expect(launchFlags(w)).toEqual([[false, "high"], [false, "low"], [false, "medium"]]);
  expect(queries).toEqual([]);
});

test("a finished child checks the current policy on each resume, including after reload", async () => {
  const { w, pi, ctx } = setup({ ctx: { model: copilot } });
  listenForPolicy(pi, (reply) => reply(false));
  const { details } = await pi.call("agent", { description: "worker", prompt: "first" }, ctx);
  const reloaded = await restore(w, pi.entries, "reload", { model: copilot });
  reloaded.api.getThinkingLevel = () => "high";
  let enabled = true;
  const queries = listenForPolicy(reloaded, (reply) => reply(enabled));
  await reloaded.call("send_message", { to: details.agentId, message: "while on" }, ctx);
  await waitFor(() => reloaded.messages.length === 1);
  enabled = false;
  await reloaded.call("send_message", { to: details.agentId, message: "while off" }, ctx);
  await waitFor(() => reloaded.messages.length === 2);

  expect(launchFlags(w)).toEqual([[false, "medium"], [true, null], [false, "medium"]]);
  expect(new Set(w.invocations().map((inv) => flag(inv, "--session-id"))).size).toBe(1);
  expect(queries).toEqual([
    { sessionId: "parent-session", modelId: "parent-model" },
    { sessionId: "parent-session", modelId: "parent-model" },
  ]);
});

test("a message to a running auto child uses the same process", async () => {
  const { w, pi, ctx } = setup({
    ctx: { model: copilot },
    script: { default: [{ awaitMessage: 3000 }, { reply: "got: ${steered}" }] },
  });
  let enabled = true;
  const queries = listenForPolicy(pi, (reply) => reply(enabled));
  const { details } = await pi.call("agent", { description: "worker", prompt: "first", run_in_background: true }, ctx);
  await w.until("invocation");
  enabled = false;
  await pi.call("send_message", { to: details.agentId, message: "finish" }, ctx);
  await waitFor(() => pi.messages.length === 1);

  expect(pi.messages[0].message.content).toContain("got: finish");
  expect(launchFlags(w)).toEqual([[true, null]]);
  expect(queries).toHaveLength(1);
});

test("a restored record from before effort inheritance keeps its saved thinking level", async () => {
  const { w, ctx } = setup({ ctx: { model: copilot } });
  const recordedAt = "2026-01-01T00:00:00.000Z";
  const legacy = agentEntry({
    agent: {
      id: "alegacy",
      description: "legacy worker",
      subagentType: "general-purpose",
      model: "github-copilot-compat/parent-model",
      thinking: "high",
      sessionId: "legacy-session",
      sessionDir: join(w.agentDir, "pstack", "parent-session", "agents"),
      cwd: w.cwd,
      startedAt: recordedAt,
    },
    status: "completed",
    exitCode: 0,
    endedAt: recordedAt,
    finalText: "done",
  });
  const reloaded = await restore(w, [legacy], "reload", { model: copilot });
  const queries = listenForPolicy(reloaded, (reply) => reply(true));
  await reloaded.call("send_message", { to: "alegacy", message: "again" }, ctx);
  await waitFor(() => reloaded.messages.length === 1);
  expect(launchFlags(w)).toEqual([[false, "high"]]);
  expect(queries).toEqual([]);
});
