// Fork-only: the runtimes that cannot run the Claude Code SessionStart hook
// carry their own copy of the mandate. The generator stamps each copy's routing
// block from the mandate, with each skill named by `skill`. Upstream's generator
// stamps the criteria bullets of the hooks/ copies; this also keeps the
// direct-entry skill list and the paragraph on skills that load only when
// typed, and reaches the VS Code rule outside hooks/.
import { code, PLUGIN } from "../plugin.mjs";
import { VSCODE_ROUTING_RULE } from "./vscode-local.mjs";

export const ROUTING_COPIES = [
  { file: `${PLUGIN}/${VSCODE_ROUTING_RULE}`, skill: (name) => name },
  { file: `${PLUGIN}/hooks/session-start-muse.md`, skill: (name) => `plugin:pstack:${name}` },
  { file: `${PLUGIN}/hooks/session-start-minimax.md`, skill: (name) => `pstack:${name}` },
  { file: `${PLUGIN}/hooks/session-start-agy.md`, skill: (name) => name },
  { file: `${PLUGIN}/hooks/kimi-instructions.md`, skill: (name) => `pstack:${name}` },
  { file: `${PLUGIN}/hooks/session-start-opencode.md`, skill: (name) => `pstack-${name}` },
];

export const ROUTING_MANDATE = `${PLUGIN}/hooks/session-start-context.md`;
const ROUTING_OPEN = "when a task meets any of these:";
const ROUTING_DIRECT = "When the intent is already specific";
const ROUTING_CLOSE = "Most pstack skills load only when";

// The block every copy shares with the mandate: the lines after the one that
// ends with ROUTING_OPEN, through the line that starts with ROUTING_CLOSE.
function routingBlock(lines, file) {
  const open = lines.findIndex((line) => line.endsWith(ROUTING_OPEN));
  const close = lines.findIndex((line, i) => open !== -1 && i > open && line.startsWith(ROUTING_CLOSE));
  if (close === -1) {
    throw new Error(`${file}: no routing block from a line ending "${ROUTING_OPEN}" to a line starting "${ROUTING_CLOSE}"`);
  }
  return [open + 1, close + 1];
}

// Replace the routing block of a runtime's copy with the mandate's. The copy
// keeps its own words before the direct-entry skill list and names each skill
// through `skill`.
export function stampRouting(text, mandate, { file, skill }) {
  const source = mandate.split("\n");
  const lines = text.split("\n");
  const [start, end] = routingBlock(lines, file);
  const direct = lines.slice(start, end).find((line) => line.startsWith(ROUTING_DIRECT));
  const list = direct?.indexOf("`") ?? -1;
  if (list === -1) throw new Error(`${file}: no "${ROUTING_DIRECT}" line with a skill list in its routing block`);
  const block = source.slice(...routingBlock(source, ROUTING_MANDATE)).map((line) => {
    if (!line.startsWith(ROUTING_DIRECT)) return line;
    const names = [...line.matchAll(/`pstack:([a-z0-9-]+)`/g)].map(([, name]) => name);
    if (!names.length) throw new Error(`${ROUTING_MANDATE}: the "${ROUTING_DIRECT}" line names no pstack: skill`);
    return `${direct.slice(0, list)}${names.map((name) => code(skill(name))).join(", ")}.`;
  });
  lines.splice(start, end - start, ...block);
  return lines.join("\n");
}
