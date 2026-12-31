// The Orca start guard, run as Claude Code runs it: session-start.sh writes
// CLAUDE_ENV_FILE, and each command sources that file first. The stand-in orca
// logs what reaches it, so a test sees whether a worker would have started.
import { beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { scratch } from "./scratch.mjs";
import { pluginRoot } from "./session-hook-commands.mjs";

// The guard does not run on Windows, and says so there.
const posix = process.platform !== "win32";

const model = (id, label = id, efforts = ["low", "high"]) => ({ id, label, efforts: efforts.map((value) => ({ value })) });
const MODELS = {
  claude: [model("claude-opus-9"), model("opus"), model("opus[1m]")],
  opencode: [model("github-copilot/claude-opus-9"), model("venice/claude-opus-9")],
  codex: [model("gpt-9")],
  antigravity: [model("gemini-neon", "Gemini Neon"), model("gemini-carbon", "Gemini Carbon")],
};
const SUBSCRIPTION = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" };
const usage = (neonLeft) => ({
  command: { data: { groups: [
    { description: "Models within this group: Gemini Neon, Gemini Flash", buckets: [{ remaining_fraction: neonLeft }] },
    { description: "Models within this group: Gemini Carbon", buckets: [{ remaining_fraction: 1 }] },
  ] } },
});
const worker = (agent, requested) => ({ worker: { startOptions: { agent, ...(requested && { launch: { requested: { agent, ...requested } } }) } } });
const DISPATCHES = {
  ctx_claude: worker("claude", { model: "opus", effort: "high" }),
  ctx_plain: worker("claude"),
  ctx_paid: worker("opencode", { model: "venice/claude-opus-9" }),
};

let dir;
let log;
beforeEach(() => {
  dir = scratch("pstack guard's-");
  log = join(dir, "log");
});

function cli(name, answers, other = "exit 1") {
  const cases = Object.entries(answers).map(([args, reply]) => `'${args}') printf '%s' '${JSON.stringify(reply)}' ;;`);
  writeFileSync(join(dir, name), `#!/bin/sh\ncase "$*" in\n${cases.join("\n")}\n*) ${other} ;;\nesac\n`);
  chmodSync(join(dir, name), 0o755);
}

const INSIDE = { ORCA_TERMINAL_HANDLE: "term-1" };

// Starts a session with `sheet`, then runs `command` in it. `started` is what the
// real CLI was asked to run, without the check's own questions.
function session(sheet, { auth = SUBSCRIPTION, neonLeft = 0.5, orcaDown = false, env = {}, project } = {}) {
  const ok = (result) => ({ ok: true, result });
  const entries = Object.entries(MODELS).map(([agent, models]) => ({ agent, models }));
  cli("orca", orcaDown ? {} : {
    "agent installed --environment local --json": ok({ agents: entries.map(({ agent }) => ({ id: agent })) }),
    "agent models --environment local --json": ok(entries),
    ...Object.fromEntries(entries.map((entry) => [`agent models --agent ${entry.agent} --environment local --json`, ok(entry)])),
    ...Object.fromEntries(Object.entries(DISPATCHES).map(([id, reply]) => [`orchestration worker-show --dispatch ${id} --full --environment local --json`, ok(reply)])),
  }, `printf '%s' "$*" | tr '\\n' ' ' >>"$LOG"; echo >>"$LOG"`);
  cli("claude", { "auth status --json": auth });
  cli("agy", { "usage --json": usage(neonLeft) });
  const home = join(dir, "home");
  mkdirSync(join(home, ".claude"), { recursive: true });
  if (sheet !== null) writeFileSync(join(home, ".claude", "pstack-models.md"), sheet);
  const envFile = join(dir, "env.sh");
  writeFileSync(envFile, "");
  const base = { PATH: `${dir}:${process.env.PATH}`, HOME: home, LOG: log, ORCA_CLI_COMMAND: join(dir, "orca"), ...INSIDE, ...env };
  const hook = spawnSync("sh", [join(pluginRoot, "hooks/session-start.sh"), "claude"], {
    encoding: "utf8",
    env: { ...base, CLAUDE_PLUGIN_ROOT: pluginRoot, CLAUDE_ENV_FILE: envFile, ...(project && { CLAUDE_PROJECT_DIR: project }) },
  });
  expect({ status: hook.status, err: hook.stderr }).toEqual({ status: 0, err: "" });
  const run = (command) => {
    writeFileSync(log, "");
    const r = spawnSync("sh", ["-c", `. '${envFile.replaceAll("'", "'\\''")}'\n${command}`], { encoding: "utf8", cwd: dir, env: base });
    const started = readFileSync(log, "utf8").split("\n").filter((line) => line && !/^(agent (installed|models)|orchestration worker-show)/.test(line));
    return { status: r.status, out: r.stdout, err: r.stderr, started };
  };
  return { run, hook: hook.stdout, envFile: readFileSync(envFile, "utf8") };
}

const SHEET = "interrogate reviewers: opus\norca workers: claude claude.ai/opus\n";
const start = (flags) => `"\${ORCA_CLI_COMMAND:-orca}" orchestration worker-start --spec x ${flags}`;

function passes(session, command, args) {
  const r = session.run(command);
  expect({ err: r.err, status: r.status, started: r.started }).toEqual({ err: "", status: 0, started: [args] });
}
function blocks(session, command) {
  const r = session.run(command);
  expect(r.started).toEqual([]);
  expect(r.status).toBe(1);
  expect(r.err).toContain("pstack started nothing. ");
  return r.err;
}

describe.if(posix)("a start that a plan covers runs with the arguments it was given", () => {
  test.each([
    ["Claude on a subscription", "--agent claude --model opus --effort high"],
    ["Claude with no model", "--agent claude"],
    ["a model ID with brackets", "--agent claude --model 'opus[1m]'"],
    ["Antigravity on its plan", "--agent antigravity --model gemini-neon --effort low"],
    ["Antigravity with no model", "--agent antigravity"],
    ["an agent that already runs", "--terminal term_2"],
    ["a retry of a covered worker", "--task t --retry-of ctx_claude"],
    ["a retry of a worker that named no model", "--task t --retry-of ctx_plain"],
    ["a start pinned to this machine", "--environment local --agent claude"],
  ])("%s", (_, flags) => {
    passes(session(SHEET), start(flags), `orchestration worker-start --spec x ${flags.replaceAll("'", "")}`);
  });

  test("words in the task are not flags", () => {
    const command = `"$ORCA_CLI_COMMAND" orchestration worker-start --agent claude --spec 'use --agent opencode\n--on server'`;
    passes(session(SHEET), command, "orchestration worker-start --agent claude --spec use --agent opencode --on server");
  });
});

describe.if(posix)("a start that is not confirmed never reaches Orca", () => {
  test("a paid provider names the starts of that model that pass, and the line that would allow it", () => {
    const err = blocks(session(SHEET), start("--agent opencode --model venice/claude-opus-9 --effort high"));
    expect(err).toContain("`opencode` runs `venice/claude-opus-9` on `venice` (billing: unknown, treat as paid), and the sheet does not name it");
    expect(err).toContain("Starts with this model that pass: `--agent claude --model claude-opus-9 --effort high` (claude.ai, billing: subscription)");
    expect(err).toContain("add `opencode venice/claude-opus-9 high` to the `orca workers:` line");
    expect(err).toContain("Do not pick another provider, model, or agent yourself");
  });

  test.each([
    ["an agent whose default model may be on any provider", "--agent opencode", {}, "without --model does not tell who serves"],
    ["an agent that Orca does not have", "--agent nonesuch --model opus", {}, "does not offer `opus`"],
    ["a model the agent does not list", "--agent claude --model gpt-9", {}, "does not offer `gpt-9`"],
    ["an effort the model does not list", "--agent claude --model opus --effort huge", {}, "has no effort `huge`"],
    ["Claude on an API key", "--agent claude --model opus", { auth: { loggedIn: true, authMethod: "api_key", apiProvider: "firstParty" } }, "on `api_key` (billing: paid)"],
    ["Claude on an API key, with no model", "--agent claude", { auth: { loggedIn: true, authMethod: "api_key", apiProvider: "firstParty" } }, "does not tell who serves"],
    ["Claude at another base URL", "--agent claude --model opus", { env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:9" } }, "on `ANTHROPIC_BASE_URL`"],
    ["a model out of quota", "--agent antigravity --model gemini-neon", { neonLeft: 0 }, "out of quota"],
    ["no model, with one model out of quota", "--agent antigravity", { neonLeft: 0 }, "Name the model"],
    ["a retry of a paid worker", "--task t --retry-of ctx_paid", {}, "on `venice`"],
    ["a retry on another agent, which gets no old model", "--task t --retry-of ctx_claude --agent opencode", {}, "without --model"],
    ["a retry that Orca knows nothing about", "--task t --retry-of ctx_gone", {}, "did not say what `ctx_gone` ran"],
    ["another Orca server", "--agent claude --on server", {}, "another machine"],
    ["another Orca server, from the environment", "--agent claude", { env: { ORCA_ENVIRONMENT: "server" } }, "another machine"],
  ])("%s", (_, flags, options, reason) => {
    expect(blocks(session(SHEET, options), start(flags))).toContain(reason);
  });

  test("an Orca that does not answer, a check that takes too long, and a missing node", () => {
    expect(blocks(session(SHEET, { orcaDown: true }), start("--agent claude"))).toContain("could not check who serves this worker: `orca agent installed` failed");
    const slow = session(SHEET, { env: { PSTACK_ORCA_CHECK_SECONDS: "1" } });
    writeFileSync(join(dir, "claude"), "#!/bin/sh\nexec sleep 3\n");
    expect(blocks(slow, start("--agent claude"))).toContain("the check took more than 1 seconds");
    expect(blocks(session(SHEET), `PATH=/nonexistent; ${start("--agent claude")}`)).toContain("`node` did not run");
  });

  test("--json gets the refusal in the form of Orca's own errors", () => {
    const r = session(SHEET).run(start("--agent opencode --json"));
    expect(JSON.parse(r.out)).toMatchObject({ ok: false, error: { code: "provider_unconfirmed" } });
  });
});

describe.if(posix)("the sheet names a provider", () => {
  test.each(["orca seats:", "orca workers:"])("on `%s`, which allows that agent, model, and effort only", (line) => {
    const named = session(`${line}  claude claude.ai/opus,  opencode   venice/claude-opus-9 high\n`);
    passes(named, start("--agent opencode --model venice/claude-opus-9 --effort high"), "orchestration worker-start --spec x --agent opencode --model venice/claude-opus-9 --effort high");
    blocks(named, start("--agent opencode --model venice/claude-opus-9"));
    blocks(named, start("--agent opencode --model github-copilot/claude-opus-9 --effort high"));
  });

  test("and a project automation passes its model in another flag", () => {
    const named = session("orca workers: opencode venice/claude-opus-9 high\n");
    const create = (args) => `"$ORCA_CLI_COMMAND" automations create --name n --provider opencode --extra-agent-args="${args}"`;
    passes(named, create("--model venice/claude-opus-9 --effort high"), "automations create --name n --provider opencode --extra-agent-args=--model venice/claude-opus-9 --effort high");
    blocks(named, create("--model=github-copilot/claude-opus-9"));
  });

  test("but a base URL names nobody, so a line cannot allow it", () => {
    const elsewhere = session("orca workers: claude ANTHROPIC_BASE_URL/opus\n", { env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:9" } });
    expect(blocks(elsewhere, start("--agent claude --model opus"))).not.toContain("the user can add");
  });
});

describe.if(posix)("every way to write or run the command", () => {
  const PAID = "--agent opencode --model venice/claude-opus-9";
  test.each([
    ["in a compound command", `cd . && ${start(PAID)}`],
    ["in the background, with its output in files", `${start(PAID)} >o 2>&1 & wait $! || { cat o >&2; exit 1; }`],
    ["with values from variables", `a=opencode m=venice/claude-opus-9; ${start('--agent "$a" --model "$m"')}`],
    ["with equals signs", start("--agent=opencode --model=venice/claude-opus-9")],
    ["with flags before the command", `"$ORCA_CLI_COMMAND" --json --environment local orchestration worker-start --spec x ${PAID} >&2`],
    ["in a script file", `printf '%s\\n' '${start(PAID)}' >s.sh; sh s.sh`],
    ["through xargs", `echo '${PAID}' | xargs "$ORCA_CLI_COMMAND" orchestration worker-start --spec x || exit 1`],
    ["agent launch", `"$ORCA_CLI_COMMAND" agent launch ${PAID}`],
    ["worktree create", `"$ORCA_CLI_COMMAND" worktree create --name n --no-parent ${PAID}`],
    ["automations create", `"$ORCA_CLI_COMMAND" automations create --name n --trigger daily --provider opencode --prompt x`],
    ["automations watch-pr", `"$ORCA_CLI_COMMAND" automations watch-pr o/r#1 --bot b ${PAID}`],
    ["a bare orca", `orca orchestration worker-start --spec x ${PAID}`],
    ["automations edit", `"$ORCA_CLI_COMMAND" automations edit id --provider opencode`],
  ])("%s", (_, command) => {
    blocks(session(SHEET), command);
  });

  test.each([
    "status --json",
    "worktree create --name n --no-parent",
    "terminal create --command ls",
    "automations edit id --agent bot",
    "orchestration worker-start --agent opencode --help",
    "orchestration send --subject x --body worker-start --agent opencode",
  ])("`orca %s` starts no new agent, so it runs", (args) => {
    passes(session(SHEET, { orcaDown: true }), `"$ORCA_CLI_COMMAND" ${args}`, args);
  });

  test("a command that names no agent runs without node", () => {
    passes(session(SHEET), `PATH=/nonexistent:/usr/bin:/bin; "$ORCA_CLI_COMMAND" worktree create --name n`, "worktree create --name n");
  });

  test("an orca that is not the Orca CLI, such as the screen reader, stays first on PATH", () => {
    const other = join(dir, "other cli");
    mkdirSync(other);
    const s = session(SHEET);
    expect(s.envFile).toContain("export PATH=");
    writeFileSync(join(other, "orca-ide"), readFileSync(join(dir, "orca")));
    chmodSync(join(other, "orca-ide"), 0o755);
    const desktop = session(SHEET, { env: { ORCA_CLI_COMMAND: join(other, "orca-ide") } });
    expect(desktop.envFile).not.toContain("export PATH=");
    blocks(desktop, start("--agent opencode"));
  });

  test("a session started from a guarded one reaches the real CLI once", () => {
    const outer = session(SHEET);
    const [, guard] = outer.envFile.match(/ORCA_CLI_COMMAND='([^']*)'/);
    const inner = session(SHEET, { env: { ORCA_CLI_COMMAND: guard, PSTACK_ORCA_CLI: join(dir, "orca") } });
    passes(inner, start("--agent claude"), "orchestration worker-start --spec x --agent claude");
  });
});

describe("the session hook turns the guard on", () => {
  const SAID = "pstack checks who serves an Orca worker";
  test.if(posix).each([
    ["an `orca seats:` line", "orca seats: antigravity antigravity/gemini-neon\n", {}],
    ["an `orca workers:` line", SHEET, {}],
    ["Orca's chat panel", SHEET, { ORCA_TERMINAL_HANDLE: "", ORCA_STRUCTURED_SESSION: "1" }],
  ])("for %s", (_, sheet, env) => {
    const s = session(sheet, { env });
    expect(s.hook).toContain(SAID);
    blocks(s, start("--agent opencode"));
  });

  test.if(posix)("and keeps it on, without a word, when the mandate is off", () => {
    const s = session(`${SHEET}session hook: off\n`);
    expect(s.hook).toBe("");
    blocks(s, start("--agent opencode"));
  });

  test.each([
    ["with no sheet", null, {}],
    ["with neither line", "interrogate reviewers: opus\n", {}],
    ["with an empty line", "orca workers:  \n", {}],
    ["outside Orca", SHEET, { ORCA_TERMINAL_HANDLE: "" }],
    ["in T3 Code", SHEET, { T3CODE_THREAD_ID: "thread-1" }],
  ])("not %s", (_, sheet, env) => {
    const s = session(sheet, { env });
    expect(s.envFile).toBe("");
    expect(s.hook).not.toContain("Orca worker");
  });

  test.each(["/nonexistent/orca", "/"])("and says so when the Orca CLI is `%s`", (cli) => {
    const s = session(SHEET, { env: { ORCA_CLI_COMMAND: cli } });
    expect(s.envFile).toBe("");
    expect(s.hook).toContain("pstack does not check the provider of Orca workers in this session, because ");
  });
});
