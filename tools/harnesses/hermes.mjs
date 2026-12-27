import { readFileSync } from "node:fs";
import { join } from "node:path";
import { code, PLUGIN } from "../plugin.mjs";
import { OFF_CASES, panelSkills, roleSkills, tierRoles } from "./shared.mjs";

// hermes_sdk, which the plugin imports, first shipped in Hermes Agent 1.1.0.
const HERMES_FLOOR = "1.1.0";

export const hermesManifest = (version) =>
  [
    "# Generated from VERSION by tools/generate.mjs.",
    "name: pstack",
    `version: "${version}"`,
    "description: Routes engineering work to pstack's poteto-mode skill, which open-pstack installs.",
    "author: Michael Denyer",
    "license: MIT",
    "homepage: https://github.com/michael-denyer/pstack-claude",
    `requires_hermes: ">=${HERMES_FLOOR}"`,
    "",
  ].join("\n");

export function hermesModelNamesSection(models) {
  return (
    "Claude Code model aliases are not Hermes model names, and `delegate_task` has no model or effort field of its own. " +
    "A child runs on the parent's model, or on the one route that `delegation.provider` and `delegation.model` in " +
    "`config.yaml` set for every child.\n\n" +
    "- The model sheet is `${HERMES_HOME:-~/.hermes}/pstack-models.md`. Hermes loads no sheet by itself. Before a skill " +
    `that needs a role model (${roleSkills(models).map(code).join(", ")}), read it.\n` +
    "- A model per task needs Hermes's `advanced-delegation` plugin with `delegation.backend` set to `model_map`. Each " +
    "`delegate_task` task then also takes one of the options the user named. Pick the option that runs the role's model. " +
    "Without that plugin, dispatch on the inherited route and say which role lines you could not apply.\n" +
    `- Roles that default to the worker model (${tierRoles(models, "worker")}): the worker model the user chose.\n` +
    `- Roles that default to the strongest model (${tierRoles(models, "strongest")}): the strongest model the user chose.\n` +
    `- Diverse-model panels (${panelSkills(models)}): the adversarial signal comes from model diversity, so give each ` +
    "panel member an option on a different model. If every child runs on one model, report that diversity was reduced.\n\n" +
    "`/setup-pstack` writes the sheet. On Hermes, write only models the user confirms from `/model`."
  );
}

export default {
  id: "hermes",
  install: "hermes",
  name: "Hermes Agent",
  routing: "module",
  envOptOut: "sheet-only",
  mapping: "hermes-tools.md",
  modelNames: hermesModelNamesSection,
  skillPreambles: true,
  windowsHook: { form: "module", file: "hermes/__init__.py" },
  sheetReaders: [{ file: `${PLUGIN}/hermes/__init__.py`, cases: "tests/hermes.test.mjs" }],
  reflect: {
    folder: ".hermes/skills/<skill>/",
    stated: "Put an edited copy in `.hermes/skills/<skill>/` for the project",
  },
  sessionHookOff: { form: "silent", cases: OFF_CASES },
  wakeUp: [
    {
      when: "an interactive session",
      answer: "able",
      stated: "Count an interactive session as able to wake itself while it stays open",
    },
    {
      when: "a one-shot run or a subagent",
      answer: "unable",
      stated: "Count a one-shot `hermes chat -q` run or a subagent as unable",
    },
  ],
  hookSources: () => ["hermes/__init__.py"],
  mandate: "hermes/routing.md",
  planFiles({ root, put }) {
    put(`${PLUGIN}/hermes/plugin.yaml`, hermesManifest(readFileSync(join(root, "VERSION"), "utf8").trim()));
  },
};
