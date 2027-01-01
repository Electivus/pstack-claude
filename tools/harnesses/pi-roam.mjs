import { readFileSync } from "node:fs";
import { join } from "node:path";
import { code, PLUGIN } from "../plugin.mjs";
import { MODEL_SHEET_JS, OFF_CASES, panelSkills } from "./shared.mjs";

const DIR = "pi-roam";

export const piRoamManifest = (version) =>
  `${JSON.stringify(
    {
      $schema: "https://pi.dev/schemas/pi-roam-plugin.schema.json",
      name: "pstack",
      version,
      title: "pstack",
      description: "Routes engineering work to pstack's poteto-mode skill and gives the agents your pstack model sheet. open-pstack installs the skills.",
      icon: "layers",
      requires: ["pi.harness"],
    },
    null,
    2,
  )}\n`;

// `pi-roam plugin install <plugins/pstack>` reads package.json's `chord` key to
// find the plugin's folder. Pi Roam refuses a plugin folder with no README.
export function validatePiRoamPackage(manifest, { pathExists }) {
  const listed = manifest.chord?.plugins;
  if (listed?.length !== 1 || listed[0] !== DIR) throw new Error(`${PLUGIN}/package.json: chord.plugins must be ["${DIR}"]`);
  for (const file of ["plugin.json", "plugin.ts", "worker.ts", "prompt.mjs", "routing.md", "README.md"]) {
    const path = `${PLUGIN}/${DIR}/${file}`;
    if (!pathExists(path)) throw new Error(`Pi Roam plugin is missing ${path}`);
  }
}

export function piRoamModelNamesSection(models) {
  return (
    "`spawn` takes `model: { provider, model, thinking }`, which needs all three, and refuses a model no provider here " +
    "offers. List them with `pi__providers__model_provider__models`, and pass a `query` such as `opus` to shorten the " +
    "list: `provider` is a row's `provider` ID, `model` is a model's `model`, and `thinking` is one of its " +
    "`thinkingLevels`. A level the model lacks is not refused. It runs at the nearest one.\n\n" +
    `- A Claude family name (${models.available.map(code).join(", ")}) means the newest model of that family in the list, ` +
    "and not a variant such as `-fast`. Prefer the provider this session runs on. When only another one lists it, use " +
    "that one and say which, since it may bill you separately.\n" +
    "- Any other value is `<provider name>/<model>`, as in `Anthropic/claude-opus-5-6`. The part before the first `/` is " +
    "the provider's `name`, since its ID differs on each Pi.\n" +
    "- A value's `@<level>`, else the sheet's `default effort`, is `thinking`. For `session`, or with neither, pass the " +
    "level that `pi__sessions__session__config({})` answers for this conversation.\n" +
    "- `inherit-parent`, `auto`, or a family no provider lists: leave `model` out, and the subagent runs on this " +
    "conversation's model and level. To give it another level, pass the `provider` and `model` that " +
    "`pi__sessions__session__config({})` answers, with that `thinking`. For a family that is missing, say so.\n" +
    `- Diverse-model panels (${panelSkills(models)}): the adversarial signal comes from model diversity, so keep the ` +
    "members on different models. If one model is all you can reach, vary `thinking` and report that diversity was reduced.\n\n" +
    "The sheet is `~/.config/pi/pstack-models.md`. The plugin adds it to the main conversation's prompt, so there is no " +
    "include line. The `setup-pstack` skill writes it."
  );
}

export default {
  id: "pi-roam",
  install: "pi-roam",
  name: "Pi Roam",
  routing: "module",
  envOptOut: "sheet-only",
  mapping: "pi-roam-tools.md",
  modelNames: piRoamModelNamesSection,
  windowsHook: { form: "module", file: `${DIR}/worker.ts` },
  sheetReaders: [{ file: `${PLUGIN}/${DIR}/prompt.mjs`, through: [MODEL_SHEET_JS], cases: "tests/pi-roam.test.mjs" }],
  reflect: { folder: "`.pi/skills/<skill>/`", stated: "copy the skill folder to `.pi/skills/<skill>/` for a project copy" },
  sessionHookOff: { form: "keeps-roles", cases: OFF_CASES },
  wakeUp: [
    { when: "a main conversation", answer: "able", stated: "Count a main conversation as able to wake itself" },
    { when: "a subagent", answer: "unable", stated: "Count a subagent as unable" },
  ],
  manifest: `${PLUGIN}/package.json`,
  validate: ({ manifest, pathExists }) => validatePiRoamPackage(manifest, { pathExists }),
  hookSources: () => [`${DIR}/worker.ts`],
  mandate: `${DIR}/routing.md`,
  planFiles({ root, put }) {
    put(`${PLUGIN}/${DIR}/plugin.json`, piRoamManifest(readFileSync(join(root, "VERSION"), "utf8").trim()));
  },
};
