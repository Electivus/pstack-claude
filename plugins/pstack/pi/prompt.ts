import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import type { BeforeAgentStartEvent, BeforeAgentStartEventResult, ExtensionAPI, ExtensionHandler } from "@earendil-works/pi-coding-agent";

import { readSheet, type Settings } from "./config.ts";

const MANDATE_SECTION = "pstack-session-start";
const SHEET_SECTION = "pstack-models";
const PARALLEL_SECTION = "pstack-parallel-calls";
const TOOLS_SECTION = "pstack-pi-tools";
const PRINCIPLES_SECTION = "pstack-principles";
const PRINCIPLE_PREFIX = "principle-";

// pstack skills name Claude Code tools and models. A session with the hook off,
// a child agent, or a skill invoked directly may never see the pointer in
// poteto-mode/SKILL.md, so every session gets it here.
function piToolsNote(pluginRoot: string): string {
  const file = join(pluginRoot, "skills", "poteto-mode", "references", "pi-tools.md");
  return `pstack skills are written for Claude Code. When one names a Claude Code tool (Agent, Skill, AskUserQuestion, Bash), a bundled skill, or a Claude model, read ${file} for the Pi equivalent before following it.`;
}
// Claude Code's system prompt, word for word but for its function_calls block.
// pstack skills that say "one message, N Agent calls" rely on it.
const PARALLEL_CALLS =
  "If you intend to call multiple tools and there are no dependencies between the calls, make all of the independent calls in the same response, otherwise you MUST wait for previous calls to finish first to determine the dependent values.";

// With pi skills: compact, pstack's principle-* skills leave the skill listing,
// which then costs about a third of what it did; poteto-mode reads each leaf by
// path, so the prompt says where the leaves are. A skill leaves only when its file
// is pstack's own copy, so a user's own principle-* skill stays listed, one that
// replaces a pstack principle of the same name included.
function principlesNote(pluginRoot: string): string {
  return `pstack's principle-* skills are left out of the skill listing. Read one at ${join(pluginRoot, "skills", "<name>", "SKILL.md")}, where <name> is the skill's name, such as principle-sequence-verifiable-units.`;
}
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}
function isPstackPrinciple(pluginRoot: string, skill: { name?: unknown; filePath?: unknown }): boolean {
  const name = typeof skill?.name === "string" ? skill.name : "";
  if (!name.startsWith(PRINCIPLE_PREFIX) || typeof skill.filePath !== "string") return false;
  const own = join(pluginRoot, "skills", name, "SKILL.md");
  return existsSync(own) && realPath(skill.filePath) === realPath(own);
}
function dropPrinciples(pluginRoot: string, skills: unknown): boolean {
  if (!Array.isArray(skills)) return false;
  const kept = skills.filter((skill: { name?: unknown; filePath?: unknown }) => !isPstackPrinciple(pluginRoot, skill));
  if (kept.length === skills.length) return false;
  skills.splice(0, skills.length, ...kept);
  return true;
}

// Pi lists skills by their bare names, so the shared mandate's pstack:<name> skills
// lose the prefix. A pstack:<name> that is no skill, such as an agent type, keeps it.
function piMandate(pluginRoot: string, text: string): string {
  return text.replace(/pstack:([a-z0-9-]+)/g, (token, name: string) => (existsSync(join(pluginRoot, "skills", name, "SKILL.md")) ? name : token));
}

// Claude Code runs the session hook and loads the sheet through a CLAUDE.md
// include; Pi has neither, so both ride as system prompt sections, set again
// on every agent start so compaction cannot drop them.
// A child gets the sheet, as a Claude Code subagent sees CLAUDE.md, but not
// the mandate: SessionStart does not run for subagents.
export function registerPromptSections(pi: ExtensionAPI, settings: Settings): void {
  const mandateFile = join(settings.pluginRoot, "hooks", "session-start-context.md");
  const addSections: ExtensionHandler<BeforeAgentStartEvent, BeforeAgentStartEventResult> = (event, ctx) => {
    const sheet = readSheet(settings.agentDir, ctx.cwd);
    const sections: Record<string, string> = {
      [PARALLEL_SECTION]: PARALLEL_CALLS,
      [TOOLS_SECTION]: piToolsNote(settings.pluginRoot),
    };
    if (settings.depth === 0 && !sheet?.hookOff) sections[MANDATE_SECTION] = piMandate(settings.pluginRoot, readFileSync(mandateFile, "utf8"));
    if (sheet) sections[SHEET_SECTION] = sheet.text;
    // Pi builds the listing from systemPromptOptions.skills after this handler. A
    // runtime that passes no skills list, or no sections map (omo), keeps the listing.
    const options = event.systemPromptOptions as typeof event.systemPromptOptions & { skills?: unknown };
    if (sheet?.skillsCompact && options.sections && dropPrinciples(settings.pluginRoot, options.skills)) sections[PRINCIPLES_SECTION] = principlesNote(settings.pluginRoot);
    // omo, a Pi fork, has no sections map; there they join the turn's system prompt.
    const target = event.systemPromptOptions.sections;
    if (!target) return { systemPrompt: [event.systemPrompt, ...Object.values(sections)].join("\n\n") };
    Object.assign(target, sections);
  };
  // omo composes the next turn's system prompt before it has a prompt, as a
  // preview, and calls only handlers registered previewSafe for it; while one
  // is not, it skips the preview, and with it --print-prompt-sizes and its
  // prompt-cache prewarm. This handler only reads the sheet and the mandate,
  // asking git for the project root once per directory, and returns what the
  // turn gets. Pi's on() takes no options and ignores the third argument.
  const on: (event: "before_agent_start", handler: typeof addSections, options: { previewSafe: boolean }) => unknown = pi.on;
  on.call(pi, "before_agent_start", addSections, { previewSafe: true });
}
