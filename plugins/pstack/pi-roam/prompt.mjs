// The text pstack adds to the prompt of a session's main conversation. It
// imports nothing from Pi Roam, so the tests can load it by itself.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { isSessionHookOff, readSheetText } from "../lib/model-sheet.mjs";

const MAPPING_NOTE =
  "This session runs on Pi Roam, which is not the Pi coding agent. pstack skills name Claude Code tools and models. " +
  "Before you follow one, read `references/pi-roam-tools.md` in the folder of the `poteto-mode` skill, which gives the " +
  "Pi Roam equivalent of each.";

export function promptText({ routingFile, sheetFile = join(homedir(), ".config", "pi", "pstack-models.md") }) {
  const sheet = readSheetText(sheetFile);
  const mandate = isSessionHookOff(sheet) ? undefined : readFileSync(routingFile, "utf8").trimEnd();
  return [mandate, MAPPING_NOTE, sheet?.replace(/^\uFEFF/, "").trim()].filter(Boolean).join("\n\n");
}
