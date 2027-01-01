// What a Pi Roam session's model receives from the plugin open-pstack staged.
// tests/pi-roam-smoke.mjs copies this file beside a Pi Roam package, and runs
// it there under node, with PSTACK_STAGED naming the staged copy and the home
// that open-pstack linked the skills into.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, it } from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { builtInPlugin, TEST_MODEL_PROVIDER, testHarness, testServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";

const plugin = process.env.PSTACK_STAGED;
// A test session runs only the plugins it names, and the harness and session
// tools. These list the skills of the folder it works in, and give it the
// other tools the mapping names.
const builtIns = ["mentions", "prompt", "environments", "subagents", "terminals", "context", "agent-to-agent", "providers", "model-tools"].map(builtInPlugin);
const sheet = join(homedir(), ".config", "pi", "pstack-models.md");
const MANDATE = "You have pstack.";
const MAPPING = "references/pi-roam-tools.md";

let server;
let harness;
before(async () => {
  mkdirSync(dirname(sheet), { recursive: true });
  server = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
  // The test server gives This device a home of its own, so it gets the links
  // open-pstack made in this one.
  mkdirSync(join(server.home, ".config", "pi"), { recursive: true });
  symlinkSync(join(homedir(), ".config", "pi", "skills"), join(server.home, ".config", "pi", "skills"));
  const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
  const device = (await (await thingsStore(server.host, context)).placesIn(pi, context)).find(({ kind }) => kind === "pi.environments.this-device");
  const location = { machine: device.thing, folder: process.cwd() };
  harness = await testHarness(server, { plugins: [plugin, ...builtIns], settings: "agent thing", location }, context);
});
after(async () => {
  await harness?.close(context);
  await server?.close(context);
  rmSync(sheet, { force: true });
});

const ask = async (text, ...steps) => {
  harness.respond(steps.length ? steps : [fauxAssistantMessage("DONE")]);
  await harness.ask(text, context);
  assert.deepEqual(harness.errors, []);
  return harness.sections().get("pstack") ?? "";
};

it("the main conversation gets the mandate, the mapping pointer, and the sheet", async () => {
  assert.ok((await ask("one")).includes(MANDATE));
  writeFileSync(sheet, "swarm workers: opus\n");
  const text = await ask("two");
  for (const part of [MANDATE, MAPPING, "swarm workers: opus"]) assert.ok(text.includes(part), `no ${part} in:\n${text}`);
});

it("session hook: off drops the mandate at the next request and keeps the rest", async () => {
  writeFileSync(sheet, "swarm workers: opus\nsession hook: off\n");
  const text = await ask("three");
  assert.ok(!text.includes(MANDATE));
  for (const part of [MAPPING, "swarm workers: opus"]) assert.ok(text.includes(part), `no ${part} in:\n${text}`);
});

it("Pi Roam lists the skills through their links", async () => {
  await ask("skills");
  const listed = harness.sections().get("skills") ?? "";
  for (const name of ["poteto-mode", "arena", "setup-pstack"]) {
    const file = join(server.home, ".config", "pi", "skills", name, "SKILL.md");
    assert.ok(listed.includes(file), `${file} is not listed in:\n${listed.slice(0, 2000)}`);
    assert.ok(existsSync(file));
  }
  assert.ok(existsSync(join(server.home, ".config", "pi", "skills", "poteto-mode", MAPPING)));
});

it("Pi Roam has every tool the mapping names", async () => {
  const mapping = readFileSync(join(plugin, "skills", "poteto-mode", MAPPING), "utf8");
  const named = [...new Set(mapping.match(/\bpi__\w+/g))];
  for (const tool of ["pi__subagents__tools__spawn", "pi__providers__model_provider__models"]) assert.ok(named.includes(tool), `${tool} is not in the mapping`);
  const missing = `return ${JSON.stringify([...named, "pi__no__such__tool"])}.filter((name) => !(name in tools));`;
  await ask("tools", fauxAssistantMessage(fauxToolCall("codemode", { code: missing }), { stopReason: "toolUse" }), fauxAssistantMessage("DONE"));
  assert.match(harness.results().at(-1).text, /\["pi__no__such__tool"\]/);
});

it("a subagent gets none of it", async () => {
  writeFileSync(sheet, "swarm workers: opus\n");
  const spawn = 'return await tools.pi__subagents__tools__spawn({ name: "child", task: "CHILD TASK", once: true })';
  let child;
  const main = await ask(
    "four",
    fauxAssistantMessage(fauxToolCall("codemode", { code: spawn }), { stopReason: "toolUse" }),
    (request) => {
      child = request.messages;
      return fauxAssistantMessage("CHILD DONE");
    },
    fauxAssistantMessage("DONE"),
  );
  assert.ok(main.includes(MANDATE));
  const failure = `the second request was not the subagent's: ${harness.results().map(({ text }) => text).join("\n")}`;
  assert.ok(!child.some(({ role }) => role === "assistant"), failure);
  const received = JSON.stringify(child);
  assert.ok(received.includes("CHILD TASK"), failure);
  for (const part of [MANDATE, MAPPING, "swarm workers: opus"]) assert.ok(!received.includes(part), `${part} reached the subagent`);
  assert.ok(harness.results().at(-1).text.includes("CHILD DONE"));
});
