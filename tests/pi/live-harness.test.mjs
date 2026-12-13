import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { fixtureModels } from "./harness.mjs";
import { agentModels, checkSkillProbe } from "./live-harness.mjs";

// Pi 1.5.1's catalog as the live suite meets it: --list-models prints the
// built-in models plus pi.dev's stored in the agent dir, and those are stored only
// once a refresh has fetched them, as `update --models` or an RPC session's
// background refresh does.
const FAKE_PI = `#!/bin/sh
dir=$PI_CODING_AGENT_DIR
case "$*" in
  "update --models")
    if [ -f "$dir/offline" ]; then echo "pi.dev unreachable" >&2; exit 1; fi
    cp "$dir/pi.dev" "$dir/store" && echo "Model catalogs refreshed" ;;
  --list-models)
    echo "provider  model"
    cat "$dir/bundled"
    if [ -f "$dir/store" ]; then cat "$dir/store"; fi ;;
  *) echo "unexpected: pi $*" >&2; exit 2 ;;
esac
`;

const TIERS = { default: "opus", strongest: "fable", worker: "sonnet" };
const CODEX = { default: "tier-default", strongest: "tier-strongest", worker: "tier-worker" };
const TABLE = { opus: "table-opus", fable: "table-fable", sonnet: "table-sonnet", haiku: "table-haiku" };
const PARENT = `openai/${TABLE.sonnet}`;
const ALIASES = ["opus", "fable", "sonnet"];

let roots = [];
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});

function catalogWorld() {
  const root = mkdtempSync(join(tmpdir(), "pstack-live-harness-"));
  roots.push(root);
  const bin = join(root, "bin");
  const agentDir = join(root, "agent");
  mkdirSync(bin);
  mkdirSync(agentDir);
  writeFileSync(join(bin, "pi"), FAKE_PI);
  chmodSync(join(bin, "pi"), 0o755);
  const openai = Object.fromEntries(Object.entries(TABLE).map(([alias, id]) => [alias, `openai/${id}`]));
  const models = { ...fixtureModels, tiers: TIERS, codex: CODEX, pi: { ...fixtureModels.pi, models: { ...fixtureModels.pi.models, openai } } };
  writeFileSync(join(root, "models.json"), JSON.stringify(models));
  const rows = (ids) => ids.map((id) => `openai    ${id}\n`).join("");
  writeFileSync(join(agentDir, "bundled"), rows(Object.values(TABLE)));
  writeFileSync(join(agentDir, "pi.dev"), rows(Object.values(CODEX)));
  const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, PI_CODING_AGENT_DIR: agentDir };
  return { root, agentDir, env };
}

test("the prediction reads pi.dev's catalog, as every session started after it does", () => {
  const { root, env } = catalogWorld();
  const predicted = agentModels(root, "", PARENT, env, ALIASES);
  expect(Object.fromEntries(predicted)).toEqual({
    opus: `openai/${CODEX.default}`,
    fable: `openai/${CODEX.strongest}`,
    sonnet: `openai/${CODEX.worker}`,
  });
});

test("a failed catalog refresh fails the prediction rather than predicting from a stale catalog", () => {
  const { root, agentDir, env } = catalogWorld();
  writeFileSync(join(agentDir, "offline"), "");
  expect(() => agentModels(root, "", PARENT, env, ALIASES)).toThrow(/pi update --models failed: pi\.dev unreachable/);
});

const skill = "# Poteto mode\n\n**Meta**\n\n- **Example principle.** Details.\n\n## Next section";
const system = (addendum) => ({ type: "message", message: { role: "system", sections: { addendum } } });
const reply = (text) => ({ type: "message", message: { role: "assistant", content: [{ type: "text", text }] } });

test("the probe accepts a tool-free answer with the full skill in the initial prompt", () => {
  checkSkillProbe([system("Intro\n" + skill), reply("Example principle")], skill);
});

test("a correct answer cannot hide a missing, late, or truncated skill", () => {
  const answer = reply("Example principle");
  for (const entries of [[answer], [answer, system(skill)], [system(skill.split("## Next")[0]), answer]]) {
    expect(() => checkSkillProbe(entries, skill)).toThrow(/missing or incomplete/);
  }
});

test("UNKNOWN with the full skill is an answer failure, not evidence of a missing skill", () => {
  const answer = reply("UNKNOWN");
  expect(() => checkSkillProbe([system(skill.split("**Meta**")[0]), answer], skill)).toThrow(/missing or incomplete/);
  expect(() => checkSkillProbe([system(skill), answer], skill)).toThrow(/received.*Meta.*UNKNOWN/);
  expect(() => checkSkillProbe([system(skill), reply("Something else")], skill)).toThrow(/received.*Meta/);
});

test("a tool call before the right answer still fails the probe", () => {
  const call = { type: "message", message: { role: "assistant", content: [{ type: "toolCall", name: "read" }] } };
  expect(() => checkSkillProbe([system(skill), call, reply("Example principle")], skill)).toThrow(/tool call/);
});
