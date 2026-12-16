import { isDeepStrictEqual } from "node:util";
import { PLUGIN } from "../plugin.mjs";
import { MODEL_SHEET_JS, OFF_CASES } from "./shared.mjs";

export function validateOmpPackage(manifest, { marketplace, pathExists }) {
  const entry = marketplace.plugins?.find((plugin) => plugin.name === "pstack");
  if (manifest.name !== "pstack" || entry?.source !== "./plugins/pstack" || entry.version !== manifest.version) {
    throw new Error("OMP package must match the pstack marketplace entry and version");
  }
  if (!isDeepStrictEqual(manifest.omp?.extensions, ["./omp/index.mjs"])) {
    throw new Error("OMP package must load ./omp/index.mjs");
  }
  for (const path of ["omp/index.mjs", "skills/poteto-mode/SKILL.md", "hooks/session-start-context.md"]) {
    if (!pathExists(`${PLUGIN}/${path}`)) throw new Error(`OMP package missing ${path}`);
  }
}

export function ompModelNamesSection() {
  return (
    "OMP uses its own model selection; without a pstack sheet, use the runtime's defaults. " +
    "The global `~/.omp/pstack-models.md` is shared across OMP profiles; `session hook: off` there disables " +
    "main-session routing while retaining the subagent mapping. Configure models only when the user asks. " +
    "List available chat models with `omp models --kind chat` and inspect the active OMP configuration with " +
    "`omp config`. Ask which available models the user wants for routine, worker and demanding roles. Configure " +
    "OMP's own `modelRoles` and `task.agentModelOverrides` through its configuration interface, preserving unrelated " +
    "settings. Omit `model` unless both the operator and the active session enable `task.perCallModel`. " +
    "Omit it for an exact match on the item's agent name in `task.agentModelOverrides`. Otherwise use each " +
    "role or panel member's sheet entry. Omit `model` for `auto` or `inherit-parent`, even in a mixed panel. " +
    "For a concrete entry, pass one approved selector as `model`. Convert `provider/model-id @high` to " +
    "`provider/model-id:high` for a supported effort. Preserve any upstream pin. For an unlisted role, " +
    "pass the parent model only if approved. If operator and project restrictions leave no approved selector, " +
    "omit `model` to inherit. Each nonempty allowlist narrows existing grants. An empty list adds no restriction. " +
    "Use only models listed by the active installation; do not copy Claude model aliases into OMP. " +
    "If the available agent roster cannot select distinct models for a requested panel, report that limitation."
  );
}

export default {
  id: "omp",
  install: "omp",
  name: "OMP",
  routing: "module",
  envOptOut: "sheet-only",
  mapping: "omp-tools.md",
  modelNames: ompModelNamesSection,
  windowsHook: { form: "module", file: "omp/index.mjs" },
  sheetReaders: [{ file: `${PLUGIN}/omp/index.mjs`, through: [MODEL_SHEET_JS], cases: "tests/omp.test.mjs" }],
  reflect: { folder: "`.omp/skills/<skill>/`", stated: "copy the skill folder there: `.omp/skills/<skill>/` for a project copy" },
  sessionHookOff: { form: "drops-mandate", cases: OFF_CASES },
  wakeUp: [{ when: "any session", answer: "unable", stated: "Only the user can start it, so count the session as unable to wake itself" }],
  manifest: `${PLUGIN}/package.json`,
  validate: ({ manifest, read, pathExists }) =>
    validateOmpPackage(manifest, { marketplace: JSON.parse(read(".claude-plugin/marketplace.json")), pathExists }),
  hookSources: (manifest) => manifest.omp.extensions,
};
