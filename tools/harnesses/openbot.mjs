import { keptFaults, keptNotes, OWNED, planKept } from "../openbot-kept.mjs";
import { code, codeList } from "../plugin.mjs";
import { roleSkills } from "./shared.mjs";

const PANEL_OPEN = "On a Claude bot, a panel runs on the bot's own account.";

// How many subagents each panel skill starts, from the sheet's defaults. Arena
// runs one judge, whatever the length of its pool.
export function openbotPanelSentence(models) {
  const list = (role) => models.roles.find((r) => r.role === role).models;
  const reviewers = list("interrogate reviewers");
  const runners = list("arena runners");
  return (
    `${PANEL_OPEN} With the default models, \`interrogate\` starts ${reviewers.length} subagents (${codeList(reviewers)}), and ` +
    `\`arena\` starts ${runners.length} (${codeList(runners)}) and then one judge. Each one spends that account's quota.`
  );
}

export function openbotModelNamesSection(models) {
  return (
    "On a bot that runs Claude, the native `Agent` tool takes the model names the skills use. OpenBot does not restrict them. " +
    `Before a skill that needs a role model (${roleSkills(models).map(code).join(", ")}), read [the model sheet](#the-model-sheet). ` +
    "With no sheet, use the skill's own defaults.\n\n" +
    `${openbotPanelSentence(models)}\n\n` +
    "On a bot with another provider, those names mean nothing. Omit `model` and the effort, so each subagent keeps the bot's own " +
    "model, unless the user names a model for this task. A panel there runs on one model. Say that its diversity was reduced."
  );
}

const NO_HOOK = "a skill package installs no session hook, and OpenBot offers it none";

export default {
  id: "openbot",
  install: "openbot",
  name: "OpenBot",
  routing: "none",
  envOptOut: "none",
  mapping: "openbot-tools.md",
  modelNames: openbotModelNamesSection,
  windowsHook: { form: "none", why: NO_HOOK },
  hookSources: () => [],
  sheetReaders: { none: "no code reads the sheet: openbot-tools.md tells the agent which sheet to read before a role-model skill" },
  reflect: {
    unknown:
      "openbot-tools.md sends an edited skill through OpenBot's local skill library, and nothing here shows that a bot loads a " +
      "skill folder from the repository it works in",
  },
  sessionHookOff: { form: "none", why: NO_HOOK },
  wakeUp: [
    {
      when: "a bot's chat or one of its background tasks",
      answer: "able",
      stated: "Count a bot's chat or background task as able to wake itself through such a wait",
      evidence: "the wait and routine tools in OpenBot 0.98.0, read and not run",
    },
    {
      when: "a subagent or a delegated job",
      answer: "unable",
      stated: "Count a subagent or an `openbot.delegate_task` job as unable",
      evidence: "the same source, read and not run: a delegated job gets no OpenBot tools",
    },
  ],
  ownedDirs: [OWNED],
  planPackage: planKept,
  packageFaults: keptFaults,
  packageNotes: keptNotes,
  extraRegions: (models, { lineStartingWith }) => [
    {
      file: "README.md",
      name: "OpenBot panel size",
      locate: lineStartingWith(PANEL_OPEN),
      render: () => [openbotPanelSentence(models)],
    },
  ],
};
