import { isDeepStrictEqual } from "node:util";
import { code, PLUGIN } from "../plugin.mjs";
import { OFF_CASES, panelSkills, roleSkills, SESSION_START_MJS, SHEET_CASES, SHEET_MJS, tierRoles, WINDOWS_SHEET_CASES } from "./shared.mjs";

// Antigravity runs the command in the plugin root, through sh, or cmd on
// Windows, and node runs the script alike under both.
const agyScript = "hooks/session-start.mjs";
const agyCommand = `node ./${agyScript} agy`;
export const AGY_HOOKS = {
  "pstack-routing": { SessionStart: [{ type: "command", command: agyCommand }] },
};

export function validateAgyManifest(manifest, { claude, read, statOf, exclude = [] }) {
  if (!exclude.includes("agents")) {
    throw new Error('installer/lib/harnesses.mjs: agy layout must exclude top-level "agents"');
  }
  const at = `${PLUGIN}/.antigravity-plugin/plugin.json`;
  if (manifest.name !== claude.name) throw new Error(`${at}: name "${manifest.name}" != Claude Code manifest name "${claude.name}"`);
  if (manifest.logo && !statOf(manifest.logo)?.isFile()) throw new Error(`${at}: ${manifest.logo} is not a file in the plugin`);
  const hooksFile = `${PLUGIN}/hooks.json`;
  if (!isDeepStrictEqual(JSON.parse(read(hooksFile)), AGY_HOOKS)) {
    throw new Error(`${hooksFile}: expected pstack-routing.SessionStart to run ${agyCommand}`);
  }
  if (!statOf(agyScript)?.isFile()) throw new Error(`${hooksFile}: ${agyScript} is not a file in the plugin`);
  for (const rel of [manifest.logo, "hooks.json", agyScript].filter(Boolean)) {
    const top = rel.split("/")[0];
    if (exclude.includes(top)) {
      throw new Error(`${at}: required path "${rel}" sits under excluded top-level entry "${top}"`);
    }
  }
}

export function agyModelNamesSection(models) {
  return (
    "Skills name Claude Code model aliases in their Models sections. Those aliases do not resolve on Antigravity (`agy`). " +
    "Antigravity's `invoke_subagent` `Model` parameter accepts only the tier values `inherit` (the default, which uses " +
    "the parent session's active model), `flash_lite`, `flash`, and `pro`. It does not accept specific models such as " +
    "Gemini 4 Argon, Carbon, or Neon, nor other model families. Passing `pro`, `flash`, or `flash_lite` routes " +
    "subagents to fixed tier models instead of the parent session's active model.\n\n" +
    "- The model sheet is `~/.gemini/config/pstack-models.md`. It sits behind Antigravity's system protection boundary, " +
    "so outside `/setup-pstack`, do not read or write it directly from agent tools. The plugin's `SessionStart` " +
    "hook reads it and appends any valid role lines to the session context as the user's saved pstack model choices, " +
    "without a reasoning effort, which `invoke_subagent` does not take. Take role overrides from those lines " +
    "(or from `AGENTS.md` / `GEMINI.md` when pasted there). After them the hook names each role whose saved line it " +
    "ignored. Omit `Model` for those roles.\n" +
    `- When no saved role override is present for a role-model skill (${roleSkills(models).map(code).join(", ")}), ` +
    "omit `Model` (equivalent to `inherit`) so subagents run on the parent session's active model. Do not run " +
    "`setup-pstack` just because no sheet is injected, and do not pass `pro`, `flash`, or `flash_lite` unless a " +
    "saved role line or the user explicitly asks for that tier.\n" +
    "- Pass a saved role's tier as `Model` on `invoke_subagent`. For `inherit`, `inherit-parent`, or `auto`, omit `Model`.\n" +
    `- Roles that default to the worker model (${tierRoles(models, "worker")}) or strongest model (${tierRoles(models, "strongest")}): ` +
    "omit `Model` (`inherit`) unless the user configured an explicit tier override.\n" +
    `- Diverse-model panels (${panelSkills(models)}): the adversarial signal comes from model diversity, which ` +
    "`invoke_subagent` cannot provide because it cannot select distinct model families or specific Gemini 4 models. " +
    "Do not fan out across `pro`, `flash`, and `flash_lite` to simulate diversity unless the user configured those " +
    "tiers in the sheet: keep the panel on the parent model (omit `Model`) and report that model diversity was not " +
    "established.\n\n" +
    "`/setup-pstack` prints or updates the sheet when the user asks to configure explicit tier overrides or turn off " +
    "the `SessionStart` hook. Antigravity accepts `flash_lite`; the Copilot sheet checker rejects underscores " +
    "in model IDs and does not apply to Antigravity."
  );
}

export default {
  id: "agy",
  install: "agy",
  name: "Antigravity",
  routing: "hook",
  envOptOut: "if-forwarded",
  mapping: "agy-tools.md",
  modelNames: agyModelNamesSection,
  windowsHook: { form: "node", file: "hooks.json" },
  sheetReaders: [{ file: SESSION_START_MJS, through: [SHEET_MJS], cases: SHEET_CASES, windowsCases: WINDOWS_SHEET_CASES }],
  reflect: {
    unknown:
      "agy-tools.md's reflect row names no destination; its general sentence that project skills load from `.agents/skills/` " +
      "(or `.claude/skills/` when registered) does not say where reflect's copy goes",
  },
  sessionHookOff: { form: "keeps-roles", cases: OFF_CASES },
  wakeUp: [
    {
      when: "any session",
      answer: "unknown",
      why: "agy-tools.md does not say whether the `schedule` tool's `Prompt` runs in this session",
      stated: "so count the session as unable to wake itself",
    },
  ],
  skillPreambles: true,
  manifest: `${PLUGIN}/.antigravity-plugin/plugin.json`,
  configureInstall(profile) {
    return {
      validate: ({ manifest, read, statOf }) =>
        validateAgyManifest(manifest, {
          claude: JSON.parse(read(`${PLUGIN}/.claude-plugin/plugin.json`)),
          read, statOf, exclude: profile?.layout?.exclude,
        }),
    };
  },
  hookSources: () => ["hooks.json"],
};
