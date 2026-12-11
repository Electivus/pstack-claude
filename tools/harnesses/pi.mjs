import { code, PLUGIN, SKILLS } from "../plugin.mjs";
import { fromRepoRoot, MODEL_SHEET_JS, OFF_CASES, panelSkills } from "./shared.mjs";

const PI_PACKAGE = { skills: SKILLS, extensions: `${PLUGIN}/pi/index.ts` };

// The pstack Pi extension resolves each Claude alias a skill names through the
// table of the session's provider, or the fallback table on any other provider,
// so every table maps exactly the available aliases to that provider's models.
const PI_KEYS = ["fallback", "models", "minimaxFlagship", "copilotPreferred"];
const COPILOT_PROVIDERS = ["github-copilot", "github-copilot-compat"];

function checkPiModels(pi, { raw, fail, isObject }) {
  for (const key of Object.keys(pi)) {
    if (!PI_KEYS.includes(key)) fail(`pi names "${key}"; its keys are "fallback", "models", "minimaxFlagship" and "copilotPreferred"`);
  }
  if (pi.copilotPreferred !== undefined) {
    if (!isObject(pi.copilotPreferred)) fail("pi.copilotPreferred must be an object");
    for (const [alias, id] of Object.entries(pi.copilotPreferred)) {
      if (!raw.available.includes(alias)) fail(`pi.copilotPreferred names "${alias}", which is not in available`);
      if (typeof id !== "string" || !/^[^/\s]+$/.test(id)) fail(`pi.copilotPreferred "${alias}" must be a bare Copilot model ID`);
    }
  }
  if (pi.minimaxFlagship !== undefined && (typeof pi.minimaxFlagship !== "string" || !/^[^/\s]+$/.test(pi.minimaxFlagship))) {
    fail("pi.minimaxFlagship must be a bare MiniMax model ID");
  }
  if (!isObject(pi.models)) fail('pi needs a "models" object');
  if (!Object.hasOwn(pi.models, pi.fallback)) fail(`pi.fallback "${pi.fallback}" is not a provider in pi.models`);
  for (const [provider, table] of Object.entries(pi.models)) {
    const at = `pi.models.${provider}`;
    if (!isObject(table)) fail(`${at} must be an object`);
    for (const alias of raw.available) {
      if (!Object.hasOwn(table, alias)) fail(`${at} has no Pi model for "${alias}"`);
    }
    for (const [alias, id] of Object.entries(table)) {
      if (!raw.available.includes(alias)) fail(`${at} names "${alias}", which is not in available`);
      if (typeof id !== "string" || !id.startsWith(`${provider}/`) || /\s/.test(id) || id === `${provider}/`) {
        fail(`${at} "${alias}" is "${id}", not a ${provider}/<id>`);
      }
    }
  }
}

export function piModelNamesSection(models) {
  const { fallback, minimaxFlagship, copilotPreferred, models: tables } = models.pi;
  const copilot = COPILOT_PROVIDERS.filter((p) => Object.hasOwn(tables, p));
  const preferred = Object.entries(copilotPreferred ?? {}).map(([alias, id]) => `${code(id)} for ${code(alias)}`);
  const columns = Object.keys(tables);
  const table =
    `| Alias | ${columns.map(code).join(" | ")} |\n| --- |${" --- |".repeat(columns.length)}\n` +
    models.available.map((alias) => `| ${code(alias)} | ${columns.map((p) => code(tables[p][alias])).join(" | ")} |`).join("\n");
  return (
    "Skills name models by the Claude aliases in their Models sections. On Pi, pass the alias as the `agent` " +
    "tool's `model`. The table lists the catalog-compatible defaults for the provider the session's current model " +
    `comes from. Other providers use the ${code(fallback)} column.\n\n` +
    table +
    `\n\nOn the two OpenAI providers, Pi first looks for the Codex default (${code(models.codex.default)} for ${code(models.tiers.default)}), ` +
    `worker (${code(models.codex.worker)} for ${code(models.tiers.worker)}), or strongest model (${code(models.codex.strongest)} for ${code(models.tiers.strongest)}) ` +
    "in the session's model registry. When that model is absent, Pi uses the ID in the table." +
    (minimaxFlagship ? ` For the strongest alias (${code(models.tiers.strongest)}), both MiniMax providers use ${code(minimaxFlagship)} when the session's model registry lists it, and the ID in the table otherwise.` : "") +
    (copilot.length
      ? `\n\nA session on GitHub Copilot gets the Claude models of its Copilot plan, with the dotted IDs of Pi's Copilot catalog. ` +
        "The `github-copilot-compat` provider of the `pi-github-copilot-compat` extension has a table with the same IDs under its own provider name, " +
        "because that extension lists the account's Chat Completions models by those IDs." +
        (preferred.length ? ` Both Copilot providers first look for ${preferred.join(", ")} in the session's model registry, and use the ID in the table when it is absent, as with a Pi whose catalog predates it.` : "") +
        " A model that the Copilot plan or the organization's model policy turns off fails at the call, and a `pi models:` line points the alias elsewhere."
      : "") +
    "\n\nPi warns that Anthropic bills Claude used through Pi per token, as extra usage, even on a Claude subscription. " +
    "Pi shows that warning only in interactive mode, never for the `pi --mode rpc` children the `agent` tool runs.\n\n" +
    "A `pi models: opus=<provider/id>, sonnet=<provider/id>` line in the Pi override sheet points each alias " +
    "it names at another Pi model, whatever the session's provider. Add one when the session's provider has no " +
    `column above and Pi has no credentials for ${code(fallback)}, because each alias then resolves to an ${code(`${fallback}/*`)} ` +
    `ID and the ${code("agent")} call fails with ${code(`No API key found for ${fallback}`)}. ` +
    "The `agent` tool also takes a full " +
    "`provider/id`, passed through unchanged, and `inherit-parent`, `auto`, or no `model` runs the child on the " +
    `parent's current model. Diverse-model panels (${panelSkills(models)}) ` +
    "stay diverse only while their aliases resolve to distinct models. If one model family is all you can reach, " +
    "vary the reasoning effort and note in the verdict that diversity was reduced.\n\n" +
    "`/setup-pstack` writes the configured model list. On Pi, keep the aliases and remap them with `pi models:`."
  );
}

// `pi install` reads the repo-root package.json's `pi` key. A path there that
// does not exist loads nothing without failing the install, and an entry the
// key omits never loads, so both directions are checked here.
const PI_CHANGELOG = "CHANGES.md";

export function validatePiPackage(text, { pathExists }) {
  const manifest = JSON.parse(text);
  const fail = (message) => {
    throw new Error(`package.json: ${message}`);
  };
  if (!manifest.keywords?.includes("pi-package")) fail('keywords must include "pi-package"');
  if (Object.keys(manifest.dependencies ?? {}).length) fail("the Pi package has no runtime dependencies");
  for (const [key, required] of Object.entries(PI_PACKAGE)) {
    const listed = manifest.pi?.[key] ?? [];
    for (const path of listed) {
      if (!pathExists(path.replace(/^\.\//, ""))) fail(`pi.${key} names ${path}, which does not exist`);
    }
    if (!listed.includes(`./${required}`)) fail(`pi.${key} must list ./${required}`);
  }
  // Pi reads CHANGELOG.md unless told otherwise, and shows the entries newer than
  // the last version it saw after an update; pstack's release changelog is CHANGES.md.
  if (manifest.pi?.changelogPath !== `./${PI_CHANGELOG}`) fail(`pi.changelogPath must be ./${PI_CHANGELOG}`);
  if (!pathExists(PI_CHANGELOG)) fail(`pi.changelogPath names ./${PI_CHANGELOG}, which does not exist`);
}

export default {
  id: "pi",
  install: "pi",
  name: "Pi",
  routing: "module",
  envOptOut: "sheet-only",
  key: "pi",
  mapping: "pi-tools.md",
  modelNames: piModelNamesSection,
  windowsHook: { form: "module", file: "pi/index.ts" },
  sheetReaders: [{ file: `${PLUGIN}/pi/config.ts`, through: [MODEL_SHEET_JS], cases: "tests/pi/prompt.test.mjs" }],
  reflect: { folder: "`.pi/skills/<skill>/`", stated: "copy the skill folder there: `.pi/skills/<skill>/` for a project copy" },
  sessionHookOff: { form: "keeps-roles", cases: OFF_CASES },
  wakeUp: [
    { when: "an interactive session", answer: "able", stated: "count an interactive session as able to wake itself while Pi stays open" },
    { when: "a print or JSON mode run, or a child agent", answer: "unable", stated: "Count a print or JSON mode run, or a child agent, as unable to wake itself" },
  ],
  checkModels: checkPiModels,
  manifest: "package.json",
  validate: ({ text, pathExists }) => validatePiPackage(text, { pathExists }),
  hookSources: (manifest) => manifest.pi.extensions.map(fromRepoRoot),
};
