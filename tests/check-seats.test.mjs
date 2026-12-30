// check-seats.mjs, run for real against stand-ins for the orca, claude, agy, and
// t3 CLIs and T3 Code's provider snapshots. The made-up model lists serve the same
// Opus from a subscription and from Venice, a provider paid by API key.
import { beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { scratch } from "./scratch.mjs";

const script = fileURLToPath(new URL("../plugins/pstack/skills/setup-pstack/scripts/check-seats.mjs", import.meta.url));

const model = (id, label = id, efforts = ["low", "high"]) => ({ id, label, efforts: efforts.map((value) => ({ value })) });
const MODELS = {
  claude: [model("claude-opus-9")],
  opencode: [model("github-copilot/claude-opus-9"), model("venice/claude-opus-9")],
  pi: [model("venice/claude-opus-9")],
  antigravity: [model("gemini-neon", "Gemini Neon"), model("gemini-carbon", "Gemini Carbon")],
};
const SUBSCRIPTION = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" };
const quota = (neonLeft) => ({
  command: { data: { groups: [
    { description: "Models within this group: Gemini Neon, Gemini Flash", buckets: [{ remaining_fraction: 1 }, { remaining_fraction: neonLeft }] },
    { description: "Models within this group: Gemini Carbon", buckets: [{ remaining_fraction: 1 }] },
  ] } },
});

let dir;
beforeEach(() => {
  dir = scratch("pstack-seats-");
});

// Each stand-in answers the exact arguments listed and fails on any other.
function cli(name, answers) {
  const cases = Object.entries(answers).map(([args, reply]) => `'${args}') printf '%s' '${JSON.stringify(reply)}' ;;`);
  writeFileSync(join(dir, name), `#!/bin/sh\ncase "$*" in\n${cases.join("\n")}\n*) exit 1 ;;\nesac\n`);
  chmodSync(join(dir, name), 0o755);
}

// Runs outside this repository, whose own Claude settings the script would read.
function runScript(args, env, cwd = dir) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", cwd, env: { PATH: `${dir}:${process.env.PATH}`, ...env } });
  return { status: r.status, lines: r.stdout.trim().split("\n"), err: r.stderr };
}

// How `runHost`, run or runT3, reads a sheet whose seats line holds `seats`.
function checkSheet(runHost, line, seats, options) {
  const sheet = join(dir, "sheet.md");
  writeFileSync(sheet, `interrogate reviewers: opus\n${line} ${seats}\n`);
  const { status, lines, err } = runHost([sheet], options);
  expect(err).toBe("");
  const [session, ...results] = lines;
  return { status, session, results };
}

function refusedBy(checkSeats) {
  return (seats, options) => {
    const { status, results } = checkSeats(seats, options);
    expect(status).toBe(1);
    expect(results.join("\n")).not.toContain("start with");
    return results;
  };
}

function run(args, { auth = SUBSCRIPTION, usage = quota(0.5), env = {} } = {}) {
  const ok = (result) => ({ ok: true, result });
  const entries = Object.entries(MODELS).map(([agent, models]) => ({ agent, models }));
  cli("orca", {
    "agent installed --environment local --json": ok({ agents: entries.map(({ agent }) => ({ id: agent })) }),
    "agent models --environment local --json": ok(entries),
    ...Object.fromEntries(entries.map((entry) => [`agent models --agent ${entry.agent} --environment local --json`, ok(entry)])),
  });
  cli("claude", { "auth status --json": auth });
  cli("agy", { "usage --json": usage });
  return runScript(args, { ORCA_TERMINAL_HANDLE: "term-1", ORCA_CLI_COMMAND: join(dir, "orca"), ...env });
}

const check = (seats, options) => checkSheet(run, "orca seats:", seats, options);

const COPILOT = "opencode github-copilot/claude-opus-9 (billing: unknown, treat as paid)";
const VENICE = "opencode venice/claude-opus-9 (billing: unknown, treat as paid)";
const NEON = "antigravity antigravity/gemini-neon (billing: plan quota, then AI credits if the account allows them)";

describe("a seat that names its provider", () => {
  test("passes with the provider, the billing, and the flags to start it", () => {
    expect(check("antigravity antigravity/gemini-neon high, opencode github-copilot/claude-opus-9")).toEqual({
      status: 0,
      session: "session: Claude members run on claude.ai (billing: subscription)",
      results: [
        `ok: seat 1, ${NEON}, start with --agent antigravity --model gemini-neon --effort high`,
        `ok: seat 2, ${COPILOT}, start with --agent opencode --model github-copilot/claude-opus-9`,
      ],
    });
  });

  test("may be one paid by API key, since the sheet names it", () => {
    expect(check("opencode venice/claude-opus-9").results).toEqual([`ok: seat 1, ${VENICE}, start with --agent opencode --model venice/claude-opus-9`]);
  });
});

describe("a seat that is refused", () => {
  const refused = refusedBy(check);

  test("an ambiguous name lists every provider that has the model", () => {
    expect(refused("opencode claude-opus-9")).toEqual([`refused: seat 1, \`opencode claude-opus-9\` names no provider. Matches: ${COPILOT}; ${VENICE}`]);
  });

  test("a bare model name lists the matches of every agent", () => {
    expect(refused("opus")).toEqual([
      `refused: seat 1, \`opus\` is not an agent installed in Orca. Matches: claude claude.ai/claude-opus-9 (billing: subscription); ${COPILOT}; ${VENICE}; pi venice/claude-opus-9 (billing: unknown, treat as paid)`,
    ]);
  });

  test("a name with one match, and an agent alone, still need the provider", () => {
    expect(refused("antigravity gemini-neon")).toEqual([`refused: seat 1, \`antigravity gemini-neon\` names no provider. Matches: ${NEON}`]);
    expect(refused("pi")).toEqual(["refused: seat 1, `pi` names no provider. Matches: pi venice/claude-opus-9 (billing: unknown, treat as paid)"]);
  });

  test("a missing provider is not replaced by the paid one that has the model", () => {
    expect(refused("pi anthropic/claude-opus-9")).toEqual([
      "refused: seat 1, `pi` does not offer `anthropic/claude-opus-9` here. Matches: pi venice/claude-opus-9 (billing: unknown, treat as paid)",
    ]);
  });

  test("a refused seat leaves the others as they were", () => {
    const { status, results } = check("opencode claude-opus-9, antigravity antigravity/gemini-neon");
    expect(status).toBe(1);
    expect(results.map((line) => line.split(",")[0])).toEqual(["refused: seat 1", "ok: seat 2"]);
  });

  test.each([
    ["an API key", { auth: { loggedIn: true, authMethod: "api_key", apiProvider: "firstParty" } }, "api_key", "paid"],
    ["a cloud provider", { auth: { loggedIn: true, authMethod: "third_party", apiProvider: "bedrock" } }, "bedrock", "unknown, treat as paid"],
    ["a base URL", { env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:9" } }, "ANTHROPIC_BASE_URL", "unknown, treat as paid"],
  ])("claude moved off the subscription by %s", (_, options, provider, billing) => {
    expect(refused("claude claude.ai/claude-opus-9", options)).toEqual([
      `refused: seat 1, \`claude\` does not offer \`claude.ai/claude-opus-9\` here. Matches: claude ${provider}/claude-opus-9 (billing: ${billing})`,
    ]);
    expect(check("claude claude.ai/claude-opus-9", options).session).toBe(`session: Claude members run on ${provider} (billing: ${billing})`);
  });

  test.each([
    ["an API key", { error: "/usage failed: not available with a Gemini API key" }, "api_key"],
    ["a source its CLI does not report", {}, "unverified"],
  ])("antigravity on %s", (_, usage, provider) => {
    expect(refused("antigravity antigravity/gemini-neon", { usage })).toEqual([
      `refused: seat 1, \`antigravity\` does not offer \`antigravity/gemini-neon\` here. Matches: antigravity ${provider}/gemini-neon (billing: unknown, treat as paid)`,
    ]);
  });

  test("a model out of quota, while a model in another quota group passes", () => {
    expect(refused("antigravity antigravity/gemini-neon", { usage: quota(0) })).toEqual(["refused: seat 1, `antigravity antigravity/gemini-neon` is out of quota"]);
    expect(check("antigravity antigravity/gemini-carbon", { usage: quota(0) }).status).toBe(0);
  });

  test("an effort the model does not list", () => {
    expect(refused("antigravity antigravity/gemini-neon max")).toEqual(["refused: seat 1, `antigravity/gemini-neon` has no effort `max`. Efforts: low, high"]);
  });

  test.each(["antigravity $(touch x)", "--model antigravity/gemini-neon", "antigravity antigravity/gemini-neon high now"])("%s, without repeating its text", (seat) => {
    expect(refused(seat)).toEqual(["refused: seat 1, not in the form `<agent> <provider>/<model> [effort]`"]);
  });
});

test("--list prints the session's sign-in, then each model of one agent or of all", () => {
  const session = "session: Claude members run on claude.ai (billing: subscription)";
  const opencode = [`${COPILOT} efforts: low, high`, `${VENICE} efforts: low, high`];
  expect(run(["--list", "opencode"])).toEqual({ status: 0, lines: [session, ...opencode], err: "" });
  expect(run(["--list"])).toEqual({
    status: 0,
    lines: [
      session,
      "claude claude.ai/claude-opus-9 (billing: subscription) efforts: low, high",
      ...opencode,
      "pi venice/claude-opus-9 (billing: unknown, treat as paid) efforts: low, high",
      `${NEON} efforts: low, high`,
      `${NEON.replace("gemini-neon", "gemini-carbon")} efforts: low, high`,
    ],
    err: "",
  });
});

test.each([
  ["outside T3 Code and Orca", "antigravity antigravity/gemini-neon", { env: { ORCA_TERMINAL_HANDLE: "" } }, "this session runs in neither T3 Code nor Orca"],
  ["when the Orca CLI fails", "antigravity antigravity/gemini-neon", { env: { ORCA_CLI_COMMAND: "/nonexistent/orca" } }, "`orca agent installed` failed"],
  ["with no seat on the line", "", {}, "the sheet has no `orca seats:` line with a seat"],
])("exits 2 %s, so no seat starts", (_, seats, options, reason) => {
  const { status, session, results } = check(seats, options);
  expect({ status, session, results }).toEqual({ status: 2, session: `cannot check seats: ${reason}`, results: [] });
});

describe("in T3 Code", () => {
  const THREAD = "thread-1";
  const select = (id, values, more) => ({ id, type: "select", options: values.map((value) => ({ id: value })), ...more });
  const reasoning = (id) => select(id, ["low", "high"], { role: "reasoning" });
  const t3Model = (slug, ...optionDescriptors) => ({ slug, name: slug, capabilities: optionDescriptors.length ? { optionDescriptors } : null });
  const claudeEfforts = [select("effort", ["low", "high", "ultrathink"], { promptInjectedValues: ["ultrathink"] }), { id: "fastMode", type: "boolean" }];

  // What T3 Code writes for a provider instance that is ready to start.
  const instance = (driver, auth, models, windows) => ({
    driver, enabled: true, installed: true, status: "ready",
    auth: { status: "authenticated", ...auth },
    models,
    ...(windows && { usageLimits: { windows } }),
  });
  const CLAUDE_MAX = { type: "Claude Max", label: "Claude Max Subscription" };
  const CLAUDE_MODELS = [t3Model("claude-opus-9", ...claudeEfforts), t3Model("claude-fable-9-1", ...claudeEfforts)];
  const custom = (endpoint) => ({ type: "customEndpoint", label: "Custom API endpoint", endpoint });
  const INSTANCES = {
    claudeAgent: instance("claudeAgent", CLAUDE_MAX, CLAUDE_MODELS),
    claude_venice: instance("claudeAgent", custom("https://api.venice.ai"), [t3Model("claude-opus-9")]),
    claude_router: instance("claudeAgent", custom("https://openrouter.ai"), [t3Model("anthropic/claude-sonnet-9")]),
    codex: instance("codex", { type: "chatgpt", label: "ChatGPT Plus Subscription" }, [t3Model("gpt-9", select("serviceTier", ["priority"]), select("reasoningEffort", ["low", "high"]))]),
    opencode: instance("opencode", { status: "unknown" }, [t3Model("venice/claude-opus-9", select("variant", ["high"]))]),
    antigravity: instance("antigravity", { type: "oauth-personal", label: "Google account" }, [t3Model("gemini-neon", reasoning("thought_level")), t3Model("gemini-carbon", reasoning("thinking_level")), t3Model("claude-opus-9")]),
  };

  // `instances` replaces entries of INSTANCES, and null leaves one out. `files`
  // adds raw files to the snapshots folder. `settings` is
  // T3 Code's settings file, and `options` are the thread's own.
  function runT3(args, { instances = {}, files = {}, settings, env = {}, options = [], cwd } = {}) {
    const caches = join(dir, "t3-home", "caches");
    if (settings) {
      mkdirSync(join(dir, "t3-home", "userdata"), { recursive: true });
      writeFileSync(join(dir, "t3-home", "userdata", "settings.json"), settings);
    }
    mkdirSync(join(caches, "status-probe"), { recursive: true });
    const snapshots = Object.entries({ ...INSTANCES, ...instances }).filter(([, snapshot]) => snapshot);
    for (const [instanceId, snapshot] of snapshots) writeFileSync(join(caches, `${instanceId}.json`), JSON.stringify({ instanceId, ...snapshot }));
    for (const [file, text] of Object.entries({ "codex-local-probe.json": '{"checkedAt":1}', ...files })) writeFileSync(join(caches, file), text);
    cli("t3", { [`thread configure ${THREAD} --json`]: { instanceId: "claudeAgent", model: "claude-opus-9", options } });
    return runScript(args, { T3CODE_THREAD_ID: THREAD, T3CODE_CLI_PATH: join(dir, "t3"), T3CODE_HOME: join(dir, "t3-home"), ...env }, cwd);
  }
  const checkT3 = (seats, options) => checkSheet(runT3, "t3 seats:", seats, options);
  const refusedT3 = refusedBy(checkT3);

  const PLAN = "(billing: subscription)";
  const PAID = "(billing: unknown, treat as paid)";
  const NO_SEAT = "(billing: unknown, so it cannot be a seat)";
  const CREDITS = "(billing: plan quota, then AI credits if the account allows them)";
  const OPUS = {
    subscription: `claudeAgent claude.ai/claude-opus-9 ${PLAN}`,
    veniceEndpoint: `claude_venice api.venice.ai/claude-opus-9 ${PAID}`,
    veniceKey: `opencode venice/claude-opus-9 ${PAID}`,
    antigravity: `antigravity antigravity/claude-opus-9 ${CREDITS}`,
  };
  const matched = ([line]) => line.split("Matches: ")[1].split("; ").sort();

  test.each([
    ["claudeAgent claude.ai/claude-opus-9 high", OPUS.subscription, '{"providerInstanceId":"claudeAgent","model":"claude-opus-9","options":{"effort":"high","fastMode":false}}'],
    ["claudeAgent claude.ai/claude-opus-9", OPUS.subscription, '{"providerInstanceId":"claudeAgent","model":"claude-opus-9","options":{"fastMode":false}}'],
    ["codex chatgpt/gpt-9 high", `codex chatgpt/gpt-9 ${PLAN}`, '{"providerInstanceId":"codex","model":"gpt-9","options":{"reasoningEffort":"high"}}'],
    ["antigravity antigravity/gemini-neon low", `antigravity antigravity/gemini-neon ${CREDITS}`, '{"providerInstanceId":"antigravity","model":"gemini-neon","options":{"thought_level":"low"}}'],
    ["antigravity antigravity/gemini-carbon low", `antigravity antigravity/gemini-carbon ${CREDITS}`, '{"providerInstanceId":"antigravity","model":"gemini-carbon","options":{"thinking_level":"low"}}'],
    ["opencode venice/claude-opus-9 high", OPUS.veniceKey, '{"providerInstanceId":"opencode","model":"venice/claude-opus-9","options":{"variant":"high"}}'],
    ["claude_venice api.venice.ai/claude-opus-9", OPUS.veniceEndpoint, '{"providerInstanceId":"claude_venice","model":"claude-opus-9"}'],
  ])("`%s` passes with the exact delegate_task target", (seat, offer, target) => {
    expect(checkT3(seat)).toEqual({
      status: 0,
      session: "session: Claude members run on claude.ai (billing: subscription)",
      results: [`ok: seat 1, ${offer}, start with target ${target}`],
    });
  });

  test("a bare model name is refused with every provider that serves it, and none is picked", () => {
    const refusal = refusedT3("opus");
    expect(refusal[0]).toStartWith("refused: seat 1, `opus` is not a provider instance T3 Code can start here. Matches: ");
    expect(matched(refusal)).toEqual(Object.values(OPUS).sort());
  });

  test("an instance and a model without the provider are refused, even with one match", () => {
    expect(refusedT3("claudeAgent claude-opus-9, opencode claude-opus-9")).toEqual([
      `refused: seat 1, \`claudeAgent claude-opus-9\` names no provider. Matches: ${OPUS.subscription}`,
      `refused: seat 2, \`opencode claude-opus-9\` names no provider. Matches: ${OPUS.veniceKey}`,
    ]);
  });

  test.each([
    ["a custom endpoint", custom("https://api.venice.ai"), "api.venice.ai", "unknown, treat as paid"],
    ["a local proxy", custom("http://127.0.0.1:8317"), "127.0.0.1:8317", "unknown, treat as paid"],
    ["an API key", { type: "apiKey", label: "Claude API Key" }, "api_key", "paid"],
    ["a cloud provider", { type: "bedrock", label: "Amazon Bedrock" }, "bedrock", "unknown, treat as paid"],
    ["a sign-in type with spaces", { type: "Some Gateway" }, "Some_Gateway", "unknown, treat as paid"],
    ["nothing but a plan that may bill by use", { label: "Claude Enterprise Subscription", endpoint: "https://gateway.example" }, "gateway.example", "unknown, treat as paid"],
  ])("claudeAgent moved off the subscription by %s", (_, auth, provider, billing) => {
    const options = { instances: { claudeAgent: instance("claudeAgent", auth, CLAUDE_MODELS) } };
    expect(refusedT3("claudeAgent claude.ai/claude-opus-9", options)).toEqual([
      `refused: seat 1, \`claudeAgent\` does not offer \`claude.ai/claude-opus-9\` here. Matches: claudeAgent ${provider}/claude-opus-9 (billing: ${billing})`,
    ]);
    const moved = checkT3(`claudeAgent ${provider}/claude-opus-9`, options);
    expect(moved.status).toBe(0);
    expect(moved.session).toBe(`session: Claude members run on ${provider} (billing: ${billing})`);
  });

  test.each([
    ["an endpoint T3 Code cannot name", custom(undefined), "custom_endpoint"],
    ["routing T3 Code cannot read", { ...CLAUDE_MAX, endpointUnknown: true }, "unverified"],
    ["a sign-in with no type", {}, "unverified"],
  ])("claudeAgent has no seat with %s", (_, auth, provider) => {
    const { status, session, results } = checkT3(`claudeAgent claude.ai/claude-opus-9, claudeAgent ${provider}/claude-opus-9`, {
      instances: { claudeAgent: instance("claudeAgent", auth, CLAUDE_MODELS) },
    });
    expect({ status, session, results }).toEqual({
      status: 1,
      session: `session: Claude members run on ${provider} ${PAID}`,
      results: [
        `refused: seat 1, \`claudeAgent\` does not offer \`claude.ai/claude-opus-9\` here. Matches: claudeAgent ${provider}/claude-opus-9 ${NO_SEAT}`,
        `refused: seat 2, T3 Code does not tell who serves \`claudeAgent ${provider}/claude-opus-9\``,
      ],
    });
  });

  test("a session in Fast Mode, which bills usage credits, is not reported as covered by the plan", () => {
    expect(checkT3("codex chatgpt/gpt-9", { options: [{ id: "fastMode", value: true }] }).session).toBe(`session: Claude members run on claude.ai ${PAID}`);
    expect(checkT3("codex chatgpt/gpt-9", { options: [{ id: "fastMode", value: false }] }).session).toBe(`session: Claude members run on claude.ai ${PLAN}`);
  });

  test("Codex with a ChatGPT label and a custom endpoint is not on the subscription", () => {
    const auth = { type: "chatgpt", label: "ChatGPT Plus Subscription", endpoint: "https://api.venice.ai" };
    expect(refusedT3("codex chatgpt/gpt-9", { instances: { codex: instance("codex", auth, [t3Model("gpt-9")]) } })).toEqual([
      `refused: seat 1, \`codex\` does not offer \`chatgpt/gpt-9\` here. Matches: codex api.venice.ai/gpt-9 ${PAID}`,
    ]);
  });

  test.each([
    ["codex", "chatgpt/gpt-9", "ChatGPT Subscription"],
    ["claudeAgent", "claude.ai/claude-opus-9", "Claude Payg Subscription"],
  ])("a %s plan that T3 Code does not recognize may bill by use", (id, name, label) => {
    const instances = { [id]: { ...INSTANCES[id], auth: { status: "authenticated", type: "x", label } } };
    expect(checkT3(`${id} ${name}`, { instances }).results[0]).toStartWith(`ok: seat 1, ${id} ${name} ${PAID}`);
  });

  test("launch arguments with --settings leave a Claude subscription unverified, but not an endpoint", () => {
    const launch = (launchArgs) => ({ driver: "claudeAgent", config: { launchArgs } });
    const settings = JSON.stringify({ providerInstances: { claudeAgent: launch("--settings ~/key-helper.json"), claude_venice: launch("--settings ~/venice.json"), codex: { driver: "codex" } } });
    const { session, results } = checkT3("claudeAgent claude.ai/claude-opus-9, claude_venice api.venice.ai/claude-opus-9, codex chatgpt/gpt-9", { settings });
    expect(session).toBe(`session: Claude members run on unverified ${PAID}`);
    expect(results.map((line) => line.split(",")[0])).toEqual(["refused: seat 1", "ok: seat 2", "ok: seat 3"]);
    const other = JSON.stringify({ providerInstances: { claudeAgent: launch("--setting-sources user") } });
    expect(checkT3("claudeAgent claude.ai/claude-opus-9", { settings: other }).status).toBe(0);
    expect(checkT3("codex chatgpt/gpt-9", { settings: "{garbage" }).session).toBe("cannot check seats: T3 Code's settings.json is not readable");
  });

  test("an endpoint on an agent that takes several providers serves every model ID", () => {
    const cursor = instance("cursor", { type: "api-key", endpoint: "https://proxy.example" }, [t3Model("anthropic/claude-opus-9"), t3Model("claude-opus-9")]);
    for (const seat of ["cursor anthropic/claude-opus-9", "cursor cursor/claude-opus-9"]) {
      expect(matched(refusedT3(seat, { instances: { cursor } }))).toEqual([`cursor proxy.example/anthropic/claude-opus-9 ${PAID}`, `cursor proxy.example/claude-opus-9 ${PAID}`]);
    }
  });

  test("a business plan, or an account with a spend cap and no plan window, may bill by use", () => {
    const codex = instance("codex", { type: "chatgpt", label: "ChatGPT Business Subscription" }, [t3Model("gpt-9")]);
    const claudeAgent = instance("claudeAgent", CLAUDE_MAX, CLAUDE_MODELS, [{ id: "seven_day_fable", usedPercent: 10 }, { id: "monthly_spend", usedPercent: 40 }]);
    const { session, results } = checkT3("codex chatgpt/gpt-9, claudeAgent claude.ai/claude-opus-9", { instances: { codex, claudeAgent } });
    expect(session).toBe(`session: Claude members run on claude.ai ${PAID}`);
    expect(results.map((line) => line.split(", start")[0])).toEqual([`ok: seat 1, codex chatgpt/gpt-9 ${PAID}`, `ok: seat 2, claudeAgent claude.ai/claude-opus-9 ${PAID}`]);
  });

  test("an agent that takes several providers names the one in the model ID, and none for its default or a custom endpoint", () => {
    const instances = {
      githubCopilot: instance("githubCopilot", { label: "Copilot Pro" }, [t3Model("venice/claude-sonnet-9"), t3Model("claude-sonnet-9"), t3Model("custom/claude-sonnet-9")]),
      pi: instance("pi", {}, [t3Model("default")]),
    };
    expect(refusedT3("githubCopilot githubCopilot/venice/claude-sonnet-9, pi pi/default", { instances })).toEqual([
      "refused: seat 1, `githubCopilot` does not offer `githubCopilot/venice/claude-sonnet-9` here. Nothing matches",
      `refused: seat 2, \`pi\` does not offer \`pi/default\` here. Matches: pi unverified/default ${NO_SEAT}`,
    ]);
    expect(refusedT3("pi unverified/default, githubCopilot custom/claude-sonnet-9", { instances })).toEqual([
      "refused: seat 1, T3 Code does not tell who serves `pi unverified/default`",
      "refused: seat 2, T3 Code does not tell who serves `githubCopilot custom/claude-sonnet-9`",
    ]);
    expect(checkT3("githubCopilot githubCopilot/claude-sonnet-9, githubCopilot venice/claude-sonnet-9", { instances }).results.map((line) => line.split(", start")[0])).toEqual([
      `ok: seat 1, githubCopilot githubCopilot/claude-sonnet-9 ${PAID}`,
      `ok: seat 2, githubCopilot venice/claude-sonnet-9 ${PAID}`,
    ]);
  });

  test("a model ID with brackets or an at sign can be a seat", () => {
    const claudeAgent = instance("claudeAgent", CLAUDE_MAX, [t3Model("claude-opus-9[1m]")]);
    const opencode = instance("opencode", {}, [t3Model("cloudflare/@cf/kimi-9")]);
    expect(checkT3("claudeAgent claude.ai/claude-opus-9[1m], opencode cloudflare/@cf/kimi-9", { instances: { claudeAgent, opencode } }).status).toBe(0);
  });

  // T3 Code's snapshot of an instance does not cover the project's own settings.
  describe("when the project's Claude settings", () => {
    const project = (file, text) => {
      const repo = join(dir, "repo");
      mkdirSync(join(repo, "packages", "app"), { recursive: true });
      mkdirSync(join(repo, ".claude"), { recursive: true });
      expect(spawnSync("git", ["init", "-q", repo]).status).toBe(0);
      writeFileSync(join(repo, ".claude", file), text);
      return repo;
    };
    const withEnv = (name, value) => JSON.stringify({ env: { [name]: value } });

    test.each([
      ["set an API key", "settings.json", withEnv("ANTHROPIC_API_KEY", "x")],
      ["name a key helper", "settings.local.json", '{"apiKeyHelper": "x"}'],
      ["pick Bedrock", "settings.json", withEnv("CLAUDE_CODE_USE_BEDROCK", "1")],
      ["set a base URL under an escaped name", "settings.json", withEnv("ANTHROPIC_BASE_URL", "https://api.venice.ai").replace("URL", "\\u0055RL")],
      ["set a base URL, in a file that is not valid JSON", "settings.json", `${withEnv("ANTHROPIC_BASE_URL", "https://api.venice.ai")},`],
    ])("%s, no Claude instance is on its own sign-in", (_, file, text) => {
      const repo = project(file, text);
      for (const cwd of [repo, join(repo, "packages", "app")]) {
        const seats = "claudeAgent claude.ai/claude-opus-9, claude_venice api.venice.ai/claude-opus-9, claudeAgent project_settings/claude-opus-9, codex chatgpt/gpt-9";
        const { status, session, results } = checkT3(seats, { cwd });
        expect(status).toBe(1);
        expect(session).toBe(`session: Claude members run on project_settings ${PAID}`);
        expect(results.map((line) => line.split("Matches: ")[1] ?? line.split(",")[0])).toEqual([
          `claudeAgent project_settings/claude-opus-9 ${NO_SEAT}`,
          `claude_venice project_settings/claude-opus-9 ${NO_SEAT}`,
          "refused: seat 3",
          "ok: seat 4",
        ]);
      }
    });

    test("are in the main checkout of a linked worktree", () => {
      const repo = project("settings.local.json", withEnv("ANTHROPIC_AUTH_TOKEN", "x"));
      const git = (...args) => expect(spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]).status).toBe(0);
      git("commit", "-q", "--allow-empty", "-m", "base");
      git("worktree", "add", "-q", join(dir, "linked"));
      expect(checkT3("codex chatgpt/gpt-9", { cwd: join(dir, "linked") }).session).toContain("project_settings");
    });

    test("only pick models or tools, the instance's sign-in counts", () => {
      const env = { ANTHROPIC_MODEL: "opus", ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-9", CLAUDE_CODE_USE_POWERSHELL_TOOL: "1" };
      expect(checkT3("claudeAgent claude.ai/claude-opus-9", { cwd: project("settings.json", JSON.stringify({ env })), env }).status).toBe(0);
    });
  });

  test("a slash in a Claude instance's model ID does not name the provider", () => {
    const offer = `claude_router openrouter.ai/anthropic/claude-sonnet-9 ${PAID}`;
    expect(refusedT3("claude_router anthropic/claude-sonnet-9")).toEqual([
      `refused: seat 1, \`claude_router\` does not offer \`anthropic/claude-sonnet-9\` here. Matches: ${offer}`,
    ]);
    expect(checkT3("claude_router openrouter.ai/anthropic/claude-sonnet-9").results).toEqual([
      `ok: seat 1, ${offer}, start with target {"providerInstanceId":"claude_router","model":"anthropic/claude-sonnet-9"}`,
    ]);
  });

  test.each([
    ["disabled", { enabled: false }],
    ["not installed", { installed: false }],
    ["in error", { status: "error" }],
    ["signed out", { auth: { status: "unauthenticated" } }],
  ])("an instance that is %s cannot start, and its models are no match", (_, change) => {
    const refusal = refusedT3("opencode venice/claude-opus-9", { instances: { opencode: { ...INSTANCES.opencode, ...change } } });
    expect(refusal[0]).toStartWith("refused: seat 1, `opencode` is not a provider instance T3 Code can start here. Matches: ");
    expect(matched(refusal)).toEqual([OPUS.subscription, OPUS.veniceEndpoint, OPUS.antigravity].sort());
  });

  describe("out of quota", () => {
    const future = new Date(Date.now() + 86400000).toISOString();
    const past = new Date(Date.now() - 60000).toISOString();
    const full = (id, resetsAt) => ({ id, usedPercent: 100, resetsAt });
    const open = (id) => ({ id, usedPercent: 99, resetsAt: future });
    const claude = (...windows) => ({ claudeAgent: instance("claudeAgent", CLAUDE_MAX, CLAUDE_MODELS, windows) });
    const antigravity = (...windows) => ({ antigravity: instance("antigravity", { type: "oauth-personal" }, INSTANCES.antigravity.models, windows) });

    test.each([
      ["a full window that covers every model", "claudeAgent claude.ai/claude-opus-9", claude(full("seven_day", future))],
      ["a full window with no reset time", "claudeAgent claude.ai/claude-opus-9", claude(full("five_hour", null))],
      ["its family's window", "claudeAgent claude.ai/claude-fable-9-1", claude(open("seven_day"), full("seven_day_fable", future))],
      ["its own version's window", "claudeAgent claude.ai/claude-fable-9-1", claude(open("seven_day"), full("seven_day_fable_9_1", future))],
      ["the Gemini window", "antigravity antigravity/gemini-neon", antigravity(full("gemini-weekly", future), open("3p-weekly"))],
      ["the Gemini window, for a model of no known family", "antigravity antigravity/orchestrator", { antigravity: { ...antigravity(full("gemini-weekly", future), open("3p-weekly")).antigravity, models: [t3Model("orchestrator")] } }],
      ["its family's window, whatever its case", "claudeAgent claude.ai/Claude-Fable-9", { claudeAgent: { ...claude(open("seven_day"), full("seven_day_fable", future)).claudeAgent, models: [t3Model("Claude-Fable-9")] } }],
      ["the third-party window", "antigravity antigravity/claude-opus-9", antigravity(open("gemini-weekly"), full("3p-weekly", future))],
      ["a full quota that T3 Code would exceed at extra cost", "claudeAgent claude.ai/claude-opus-9", claude({ ...full("seven_day", future), overageAllowed: true })],
      ["a spend cap on an account with no plan window", "claudeAgent claude.ai/claude-opus-9", claude(open("seven_day_fable"), full("monthly_spend"))],
    ])("by %s", (_, seat, instances) => {
      expect(refusedT3(seat, { instances })).toEqual([`refused: seat 1, \`${seat}\` is out of quota`]);
    });

    test.each([
      ["a window that has reset", "claudeAgent claude.ai/claude-opus-9", claude(full("five_hour", past))],
      ["another family's window", "claudeAgent claude.ai/claude-opus-9", claude(open("seven_day"), full("seven_day_fable", future))],
      ["a quota of an agent whose providers have their own", "opencode venice/claude-opus-9", { opencode: { ...INSTANCES.opencode, usageLimits: { windows: [full("go_weekly", future)] } } }],
      ["the other Antigravity window", "antigravity antigravity/claude-opus-9", antigravity(full("gemini-weekly", future), open("3p-weekly"))],
      ["extra usage at its cap while the plan has quota", "claudeAgent claude.ai/claude-opus-9", claude(open("seven_day"), full("monthly_spend"))],
    ])("but not by %s", (_, seat, instances) => {
      expect(checkT3(seat, { instances }).status).toBe(0);
    });
  });

  test("an effort the model does not list, or that T3 Code only adds to the prompt", () => {
    const efforts = "`claude.ai/claude-opus-9` has no effort";
    expect(refusedT3("claudeAgent claude.ai/claude-opus-9 max, claudeAgent claude.ai/claude-opus-9 ultrathink")).toEqual([
      `refused: seat 1, ${efforts} \`max\`. Efforts: low, high`,
      `refused: seat 2, ${efforts} \`ultrathink\`. Efforts: low, high`,
    ]);
  });

  test("text that is no seat is refused without repeating it", () => {
    expect(refusedT3("codex $(touch x)")).toEqual(["refused: seat 1, not in the form `<instance> <provider>/<model> [effort]`"]);
  });

  test("--list prints the session's sign-in, then each model of one instance or of all", () => {
    const session = `session: Claude members run on claude.ai ${PLAN}`;
    const codex = `codex chatgpt/gpt-9 ${PLAN} efforts: low, high`;
    expect(runT3(["--list", "codex"])).toEqual({ status: 0, lines: [session, codex], err: "" });
    const { status, lines } = runT3(["--list"]);
    expect({ status, first: lines[0], models: lines.length - 1 }).toEqual({ status: 0, first: session, models: 9 });
    expect(lines).toContain(codex);
    expect(lines).toContain(`${OPUS.veniceEndpoint} efforts: none`);
  });

  test("T3 Code is the host when it inherits an Orca terminal's variables", () => {
    const env = { ORCA_TERMINAL_HANDLE: "term-1", ORCA_CLI_COMMAND: "/nonexistent/orca" };
    expect(checkT3("codex chatgpt/gpt-9", { env }).status).toBe(0);
    expect(checkSheet(runT3, "orca seats:", "codex codex/gpt-9", { env }).session).toBe("cannot check seats: the sheet has no `t3 seats:` line with a seat");
  });

  test("an unreadable snapshot of another instance refuses only that instance's seat", () => {
    const { status, results } = checkT3("opencode venice/claude-opus-9, codex chatgpt/gpt-9", { files: { "opencode.json": "{garbage" } });
    expect(status).toBe(1);
    expect(results.map((line) => line.split(",")[0])).toEqual(["refused: seat 1", "ok: seat 2"]);
  });

  const noThread = "`t3 thread configure` did not find this thread";
  const noSnapshot = "T3 Code has no usable snapshot of `claudeAgent`";
  test.each([
    ["when the T3 CLI cannot run", { env: { T3CODE_CLI_PATH: "/nonexistent/t3" } }, noThread],
    ["when the thread is not on that server", { env: { T3CODE_THREAD_ID: "thread-2" } }, noThread],
    ["without a snapshots folder", { env: { T3CODE_HOME: "/nonexistent/t3-home" } }, noSnapshot],
    ["without the session's own snapshot", { instances: { claudeAgent: null } }, noSnapshot],
    ["when the session's own snapshot is garbage", { files: { "claudeAgent.json": "{garbage" } }, noSnapshot],
    ["when the session's own snapshot has another shape", { files: { "claudeAgent.json": '{"driver":"claudeAgent","instanceId":"claudeAgent"}' } }, noSnapshot],
  ])("exits 2 %s, so no seat starts", (_, options, reason) => {
    expect(checkT3("codex chatgpt/gpt-9", options)).toEqual({ status: 2, session: `cannot check seats: ${reason}`, results: [] });
  });

  test("exits 2 when the session's own requests go somewhere the snapshot does not show", () => {
    const venice = { ANTHROPIC_BASE_URL: "https://api.venice.ai/api" };
    for (const env of [venice, { ANTHROPIC_API_KEY: "secret" }, { CLAUDE_CODE_USE_VERTEX: "1" }, { CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: "3" }]) {
      expect(checkT3("claudeAgent claude.ai/claude-opus-9", { env })).toEqual({
        status: 2,
        session: `cannot check seats: this session sets ${Object.keys(env)[0]}, which T3 Code's report of claude.ai for \`claudeAgent\` does not show`,
        results: [],
      });
    }
    const instances = { claudeAgent: instance("claudeAgent", custom("https://api.venice.ai"), CLAUDE_MODELS) };
    const key = { claudeAgent: instance("claudeAgent", { type: "apiKey" }, CLAUDE_MODELS) };
    expect(checkT3("codex chatgpt/gpt-9", { env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com" }, instances }).status).toBe(2);
    expect(checkT3("codex chatgpt/gpt-9", { env: { ANTHROPIC_API_KEY: "secret" }, instances: key }).status).toBe(0);
    for (const moved of [instances, key]) expect(checkT3("codex chatgpt/gpt-9", { env: { CLAUDE_CODE_USE_BEDROCK: "1" }, instances: moved }).status).toBe(2);
    expect(checkT3("codex chatgpt/gpt-9", { env: venice, instances }).session).toBe(`session: Claude members run on api.venice.ai ${PAID}`);
    expect(checkT3("codex chatgpt/gpt-9", { env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com" } }).status).toBe(0);
  });

  // The home that answers for this thread is the one whose snapshots are read.
  test("asks the T3 CLI with the home whose snapshots it reads", () => {
    const home = join(dir, "user");
    mkdirSync(join(home, ".t3", "caches"), { recursive: true });
    writeFileSync(join(home, ".t3", "caches", "claudeAgent.json"), JSON.stringify({ instanceId: "claudeAgent", ...INSTANCES.claudeAgent }));
    const path = join(dir, "t3-by-home");
    writeFileSync(path, `#!/bin/sh\n[ "$T3CODE_HOME" = '${join(home, ".t3")}' ] && printf '{"instanceId":"claudeAgent"}'\n`);
    chmodSync(path, 0o755);
    for (const T3CODE_HOME of ["", "~/.t3"]) {
      expect(runT3(["--list"], { env: { HOME: home, T3CODE_HOME, T3CODE_CLI_PATH: path } })).toMatchObject({ status: 0, lines: { length: 3 } });
    }
  });
});
