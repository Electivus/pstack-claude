import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SlashCommandInfo } from "@earendil-works/pi-coding-agent";

import { stripFrontmatter } from "./slash.ts";

const POTETO_AGENT = "pstack:poteto-agent";
const POTETO_MODE = "poteto-mode";

const INTRO = `# Poteto subagent

You are operating as poteto-mode's full agent style. The chat that receives \`/poteto-mode\` owns the playbook, the todo list, and every Task spawn. You are one of its delegates. The blocks below hold, in full, the files a delegate reads before any work, and the \`poteto-mode\` skill's \`SKILL.md\`, with its inline Principles index, is one of them. Do not read a file a block holds, even when your kickoff tells you to read it or gives its path. Read the skill's other files, such as a playbook, by path from the folder its block names. Navigate to a leaf \`principle-*\` skill whenever you apply that principle.`;

// Pi lists a project or personal skill in place of a package skill of the same name.
function potetoModeFile(commands: readonly SlashCommandInfo[], pluginRoot: string): string {
  const listed = commands.find((c) => c.source === "skill" && c.name === `skill:${POTETO_MODE}`);
  return listed?.sourceInfo.path ?? join(pluginRoot, "skills", POTETO_MODE, "SKILL.md");
}

// A provider's prompt cache serves only an identical prefix, so no text here is particular to one child.
function potetoAgentPrompt(skillFile: string): string {
  const dir = dirname(skillFile);
  const worker = join(dir, "worker.md");
  const blocks = [INTRO];
  if (existsSync(worker)) blocks.push(`<file path="${worker}">\n${readFileSync(worker, "utf8").trim()}\n</file>`);
  // The block Pi puts a skill in when it expands /skill:<name>.
  blocks.push(`<skill name="${POTETO_MODE}" location="${skillFile}">\nReferences are relative to ${dir}.\n\n${stripFrontmatter(readFileSync(skillFile, "utf8")).trim()}\n</skill>`);
  return blocks.join("\n\n");
}

// A pstack:poteto-agent's agent file orders the child to read the skill, and names Claude Code's
// plugin directory as the place to look. Its child gets the skill itself instead.
export function systemPromptOf(agent: { type: string; body: string }, commands: readonly SlashCommandInfo[], pluginRoot: string): string {
  return agent.type === POTETO_AGENT ? potetoAgentPrompt(potetoModeFile(commands, pluginRoot)) : agent.body;
}
