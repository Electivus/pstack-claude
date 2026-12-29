// check-seats.mjs, run for real against stand-ins for the orca, claude, and agy
// CLIs. The made-up model list serves the same Opus from a subscription and from
// Venice, a provider paid by API key.
import { beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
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
  const r = spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { PATH: `${dir}:${process.env.PATH}`, ORCA_TERMINAL_HANDLE: "term-1", ORCA_CLI_COMMAND: join(dir, "orca"), ...env },
  });
  return { status: r.status, lines: r.stdout.trim().split("\n"), err: r.stderr };
}

function check(seats, options) {
  const sheet = join(dir, "sheet.md");
  writeFileSync(sheet, `interrogate reviewers: opus\norca seats: ${seats}\n`);
  const { status, lines, err } = run([sheet], options);
  expect(err).toBe("");
  const [session, ...results] = lines;
  return { status, session, results };
}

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
  const refused = (seats, options) => {
    const { status, results } = check(seats, options);
    expect(status).toBe(1);
    expect(results.join("\n")).not.toContain("start with");
    return results;
  };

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

test("--list prints each model with its provider, billing, and efforts", () => {
  expect(run(["--list", "opencode"])).toEqual({ status: 0, lines: [`${COPILOT} efforts: low, high`, `${VENICE} efforts: low, high`], err: "" });
});

test.each([
  ["outside Orca", "antigravity antigravity/gemini-neon", { env: { ORCA_TERMINAL_HANDLE: "" } }, "this session does not run in Orca"],
  ["when the Orca CLI fails", "antigravity antigravity/gemini-neon", { env: { ORCA_CLI_COMMAND: "/nonexistent/orca" } }, "`orca agent installed` failed"],
  ["with no seat on the line", "", {}, "the sheet has no `orca seats:` line with a seat"],
])("exits 2 %s, so no seat starts", (_, seats, options, reason) => {
  const { status, session, results } = check(seats, options);
  expect({ status, session, results }).toEqual({ status: 2, session: `cannot check seats: ${reason}`, results: [] });
});
