import { splitSheetLines } from "../lib/model-sheet.mjs";
import models from "../models.json" with { type: "json" };

const roles = new Set(models.roles.map(({ role }) => role));
const agents = ["poteto-agent", "pstack:poteto-agent"];

export function modelRefusal(input, sheetText, task) {
  if (!input || typeof input !== "object" || typeof sheetText !== "string") return;
  const overrides = task?.agentModelOverrides;
  if (task?.perCallModel !== true || !overrides || typeof overrides !== "object") return;

  const roleLines = [];
  for (const line of splitSheetLines(sheetText)) {
    const match = /^(.*?):\s*(.*?)\s*$/.exec(line);
    if (!match || !match[2] || !roles.has(match[1])) continue;
    const entries = match[2].split(",").map((value) => value.trim());
    if (entries.some((value) => /^(auto|inherit-parent)(\s+@\w+)?$/.test(value))) return;
    const selectors = entries.map((value) => value.replace(/\s+@(\w+)$/, ":$1"));
    roleLines.push(`${match[1]}: ${selectors.join(", ")}`);
  }
  if (!roleLines.length) return;
  const items = Array.isArray(input.tasks) ? input.tasks : [input];
  const missing = items.flatMap((item, index) => {
    if (!agents.includes(item?.agent) || Object.hasOwn(overrides, item.agent)) return [];
    if (typeof item.model === "string" && item.model.trim()) return [];
    return [item.name || `#${index + 1}`];
  });
  if (!missing.length) return undefined;
  return [
    `pstack model check: poteto-agent item${missing.length === 1 ? "" : "s"} ${missing.join(", ")} dispatched without model.`,
    "Use one selector after the colon on each role's line below. Sheet effort is shown in OMP's :level syntax.",
    "For a role with no line, use this session's own model. Report unapproved or unavailable choices instead of substituting.",
    ...roleLines,
  ].join("\n");
}
