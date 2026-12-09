import { SKILLS } from "../plugin.mjs";
import { OFF_CASES, SESSION_START_MJS, SHEET_CASES, SHEET_MJS, WINDOWS_SHEET_CASES } from "./shared.mjs";

// Claude Code is not a RUNTIMES row: the skills are written for it, so it has
// no mapping file, Model names section, or packaging validator. Its hooks file
// and sheet reader carry the same obligations, declared here.
export const CLAUDE_CODE = {
  id: "claude",
  install: "claude",
  name: "Claude Code",
  routing: "hook",
  envOptOut: "always",
  // Claude Code runs the command through Git Bash on Windows. The hooks file's
  // `powershell` field is for VS Code's Local agent, which runs it instead.
  windowsHook: { form: "node", file: "hooks/hooks.json" },
  hookSources: () => ["hooks/hooks.json"],
  sheetReaders: [{ file: SESSION_START_MJS, through: [SHEET_MJS], cases: SHEET_CASES, windowsCases: WINDOWS_SHEET_CASES }],
  reflect: {
    folder: "`.claude/skills/<skill>/`",
    stated: "show its destination, `.claude/skills/<skill>/` or",
    doc: `${SKILLS}/reflect/SKILL.md`,
  },
  sessionHookOff: { form: "silent", cases: OFF_CASES },
  wakeUp: [
    {
      when: "a session running `/loop` in dynamic mode",
      answer: "able",
      stated: "a real `/loop` in dynamic mode, which schedules its own wake-up",
      doc: `${SKILLS}/poteto-mode/playbooks/autopilot-full.md`,
    },
  ],
};
