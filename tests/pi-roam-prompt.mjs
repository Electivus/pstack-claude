// The Pi Roam plugin's prompt text for a sheet, for the tests that ask what it
// injects. It needs no Pi Roam.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { promptText } from "../plugins/pstack/pi-roam/prompt.mjs";
import { scratch } from "./scratch.mjs";
import { writeSheet } from "./session-hook-sheets.mjs";

const routingFile = fileURLToPath(new URL("../plugins/pstack/pi-roam/routing.md", import.meta.url));

export const piRoamMandate = readFileSync(routingFile, "utf8").trimEnd();

export function piRoamPrompt(sheet) {
  const sheetFile = join(scratch("pstack-pi-roam-"), "pstack-models.md");
  if (sheet !== null) writeSheet(sheetFile, sheet);
  return promptText({ routingFile, sheetFile });
}
