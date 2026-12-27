#!/usr/bin/env node
// Install the checkout into a real Hermes Agent with open-pstack and run it
// against a loopback stub model, with no model calls or sign-in.
// Tested against Hermes Agent 1.1.0 and 1.1.1 on macOS.
//
//   node tests/hermes-smoke.mjs
//   HERMES=/path/to/hermes node tests/hermes-smoke.mjs
//   KEEP=1 node tests/hermes-smoke.mjs  # keep the temp dir; a failed run always keeps it
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const pluginRoot = join(repoRoot, "plugins", "pstack");
const mandate = readFileSync(join(pluginRoot, "hermes", "routing.md"), "utf8").trim();
const skillNames = readdirSync(join(pluginRoot, "skills")).filter((name) => existsSync(join(pluginRoot, "skills", name, "SKILL.md")));

const root = realpathSync(mkdtempSync(join(tmpdir(), "pstack-hermes-smoke-")));
const home = join(root, "home");
const hermesHome = join(root, "hermes");
const work = join(root, "work");
const bin = join(root, "bin");
for (const dir of [home, hermesHome, work, bin]) mkdirSync(dir);
// open-pstack looks for `hermes` on PATH, so HERMES goes there under that name.
if (process.env.HERMES) symlinkSync(resolve(process.env.HERMES), join(bin, "hermes"));
const env = { PATH: [bin, process.env.PATH].join(delimiter), HOME: home, HERMES_HOME: hermesHome, NO_COLOR: "1", TERM: "dumb" };

function run(label, argv, cwd = work) {
  return new Promise((done, fail) => {
    const child = spawn(argv[0], argv.slice(1), { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), 180_000);
    child.once("error", fail);
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      writeFileSync(join(root, `${label}.log`), out);
      if (code === 0) done(out);
      else fail(new Error(`${label}: ${signal ?? `exit ${code}`}\n${out.slice(-2000)}`));
    });
  });
}

const textOf = (content) => (Array.isArray(content) ? content.map((part) => part.text ?? "").join("\n") : content ?? "");
const messages = (body, role) => (body.messages ?? []).filter((message) => message.role === role).map((message) => textOf(message.content)).join("\n");

// The stub answers with the next scripted tool call whose `when` text is in the
// request's user messages, then with DONE. Requests are kept for the checks.
let requests = [];
let script = [];
function reply(body) {
  const next = body.tools?.length ? script.findIndex(({ when }) => messages(body, "user").includes(when)) : -1;
  const [call] = next < 0 ? [] : script.splice(next, 1);
  const delta = call
    ? { role: "assistant", tool_calls: [{ index: 0, id: `call_${requests.length}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] }
    : { role: "assistant", content: "DONE" };
  const chunk = (part, finish) => ({ id: "stub", object: "chat.completion.chunk", created: 1, model: "stub", choices: [{ index: 0, delta: part, finish_reason: finish }] });
  return { chunks: [chunk(delta, null), chunk({}, call ? "tool_calls" : "stop")], message: delta, finish: call ? "tool_calls" : "stop" };
}
const server = createServer(async (req, res) => {
  let text = "";
  for await (const part of req) text += part;
  if (req.method !== "POST") return res.writeHead(200, { "content-type": "application/json" }).end('{"object":"list","data":[{"id":"stub","object":"model"}]}');
  const body = JSON.parse(text);
  requests.push(body);
  const { chunks, message, finish } = reply(body);
  if (body.stream) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    return res.end(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`);
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ id: "stub", object: "chat.completion", created: 1, model: "stub", choices: [{ index: 0, message, finish_reason: finish }] }));
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));

async function chat(label, prompt, calls = []) {
  requests = [];
  script = calls;
  await run(label, ["hermes", "chat", "-q", prompt]);
  assert.deepEqual(script, [], `${label}: the stub never got to send these calls`);
  const main = requests.filter((body) => body.tools?.length && messages(body, "user").includes(prompt));
  assert.ok(main.length, `${label}: no request carried the prompt`);
  return { first: main[0], last: main.at(-1), all: requests };
}

try {
  writeFileSync(
    join(hermesHome, "config.yaml"),
    `model:\n  default: stub\n  provider: custom\n  base_url: http://127.0.0.1:${server.address().port}/v1\n  api_key: dummy\n  context_length: 200000\nsecurity:\n  allow_lazy_installs: false\ngateway:\n  unmanaged_idle_exit_seconds: 5\n`,
  );

  const installer = [process.execPath, join(repoRoot, "installer", "bin", "open-pstack.mjs"), "--only", "hermes"];
  await run("install", installer);
  await run("reinstall", installer);
  const skills = join(hermesHome, "skills", "pstack");
  assert.match(await run("plugins", ["hermes", "plugins", "list", "--plain", "--no-bundled"]), /^enabled\s.*\bpstack$/m);
  console.log("ok: open-pstack installs and enables the plugin, twice");

  const on = await chat("routing-on", "Say DONE.");
  const system = messages(on.first, "system");
  assert.ok(system.includes(mandate), "the system prompt lacks the mandate");
  const listed = new Set([...system.matchAll(/^ +- ([a-z0-9-]+):/gm)].map(([, name]) => name));
  assert.deepEqual(skillNames.filter((name) => !listed.has(name)), [], "skills missing from the system prompt");
  console.log(`ok: a new session gets the mandate and lists ${skillNames.length} skills`);

  const mapping = "references/hermes-tools.md";
  const skill = await chat("skill", "Load the skill.", [
    { when: "Load the skill.", name: "skill_view", args: { name: "poteto-mode" } },
    { when: "Load the skill.", name: "skill_view", args: { name: "poteto-mode", file_path: mapping } },
  ]);
  const results = messages(skill.last, "tool");
  assert.ok(results.includes(join(skills, "poteto-mode")), "skill_view did not name the skill's folder");
  assert.ok(results.includes("Platform Adaptation"), "skill_view did not return poteto-mode");
  assert.ok(results.includes("# Hermes Agent mapping"), `skill_view did not return ${mapping}`);
  console.log("ok: skill_view loads poteto-mode and its Hermes mapping");

  // What Hermes's background review does with a skill it learned something about.
  const line = "The smoke test improved this skill.";
  await chat("edit", "Improve the skill.", [
    { when: "Improve the skill.", name: "skill_view", args: { name: "how" } },
    { when: "Improve the skill.", name: "skill_manage", args: { operations: [{ name: "how", action: "patch", old_string: "\n# How\n", new_string: `\n# How\n\n${line}\n` }] } },
  ]);
  const edited = readFileSync(join(skills, "how", "SKILL.md"), "utf8");
  assert.ok(edited.includes(line), "skill_manage did not edit the installed skill");
  assert.match(await run("update", installer), /kept your changed how\./);
  assert.equal(readFileSync(join(skills, "how", "SKILL.md"), "utf8"), edited);
  console.log("ok: skill_manage edits an installed skill, and an update keeps the edit");

  const goal = "Answer as the child.";
  const delegated = await chat("subagent", "Delegate this.", [{ when: "Delegate this.", name: "delegate_task", args: { tasks: [{ goal, context: "none" }] } }]);
  const child = delegated.all.find((body) => messages(body, "user").includes(goal) && !messages(body, "user").includes("Delegate this."));
  assert.ok(child, "no request came from the subagent");
  assert.ok(!messages(child, "system").includes("You have pstack."), "the subagent got the mandate");
  assert.ok(child.tools.some((tool) => tool.function.name === "skill_view"), "the subagent cannot load skills");
  assert.ok(!child.tools.some((tool) => ["delegate_task", "clarify"].includes(tool.function.name)), "the subagent can delegate or ask");
  console.log("ok: a subagent gets skill_view and no mandate");

  const command = /^hermes sessions export .*<folder>$/m.exec(readFileSync(join(pluginRoot, "skills", "poteto-mode", mapping), "utf8"))?.[0];
  assert.ok(command, `${mapping} has no export command`);
  const exported = join(root, "export");
  await chat("export", "Export this chat.", [{ when: "Export this chat.", name: "terminal", args: { command: command.replace("<folder>", `'${exported}'`) } }]);
  assert.ok(readdirSync(exported, { recursive: true }).some((name) => name.endsWith(".md") && readFileSync(join(exported, name), "utf8").includes("Export this chat.")));
  console.log("ok: the mapping's export command writes the current session");

  await run("git", ["git", "init", "--quiet"]);
  const copy = join(work, ".hermes", "skills", "how");
  mkdirSync(copy, { recursive: true });
  writeFileSync(join(copy, "SKILL.md"), "---\nname: how\ndescription: PROJECT COPY of how.\n---\n\n# How\n\nThe project's copy.\n");
  assert.ok(!messages((await chat("untrusted", "Say DONE.")).first, "system").includes("PROJECT COPY"), "an untrusted project skill loaded");
  await run("trust", ["hermes", "skills", "trust", work]);
  const trusted = await chat("trusted", "Load how.", [{ when: "Load how.", name: "skill_view", args: { name: "how" } }]);
  assert.ok(messages(trusted.first, "system").includes("PROJECT COPY"), "a trusted project skill did not load");
  assert.ok(messages(trusted.last, "tool").includes("The project's copy."), "the project skill did not replace the personal one");
  console.log("ok: a skill in .hermes/skills replaces the personal one once the project is trusted");

  writeFileSync(join(hermesHome, "pstack-models.md"), "session hook: off\n");
  const off = messages((await chat("routing-off", "Say DONE.")).first, "system");
  assert.ok(!off.includes("You have pstack."), "session hook: off kept the mandate");
  assert.ok(/^ +- poteto-mode:/m.test(off), "session hook: off dropped the skills");
  console.log("ok: session hook: off drops the mandate and keeps the skills");

  // `hermes chat` starts a gateway that outlives it. The gateway removes its pid
  // file when it exits, and may never exit if its home goes first.
  const pidFile = join(hermesHome, "gateway.pid");
  for (let left = 60; existsSync(pidFile); left--) {
    assert.ok(left, `${pidFile} is still there after 60 s`);
    await new Promise((next) => setTimeout(next, 1000));
  }
  if (process.env.KEEP !== "1") rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  else console.log(`kept ${root}`);
} catch (error) {
  console.error(`${error.stack}\nkept ${root}`);
  process.exitCode = 1;
} finally {
  server.close();
  server.closeAllConnections();
}
