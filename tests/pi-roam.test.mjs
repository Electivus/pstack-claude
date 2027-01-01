// The Pi Roam plugin: the prompt text it builds from the sheet, and the
// packaging and mapping text tools/harnesses/pi-roam.mjs owns.
// tests/pi-roam-smoke.mjs runs the same plugin in a real Pi Roam.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { piRoamModelNamesSection, validatePiRoamPackage } from "../tools/harnesses/pi-roam.mjs";
import { loadModels } from "../tools/models.mjs";
import { piRoamMandate, piRoamPrompt } from "./pi-roam-prompt.mjs";
import { sheetCasesFor } from "./session-hook-sheets.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const pluginRoot = join(repoRoot, "plugins/pstack");
const read = (file) => readFileSync(join(pluginRoot, file), "utf8");
const MAPPING = "`references/pi-roam-tools.md`";

describe("the Pi Roam plugin's prompt text", () => {
  test("is the mandate and the mapping pointer when there is no sheet", () => {
    const text = piRoamPrompt(null);
    expect(text).toStartWith(piRoamMandate);
    expect(text.slice(piRoamMandate.length)).toContain(MAPPING);
  });

  test("carries the whole sheet, without its byte-order mark", () => {
    expect(piRoamPrompt("\ufeffswarm workers: opus @high\n\ndefault effort: session\n")).toEndWith("\n\nswarm workers: opus @high\n\ndefault effort: session");
  });

  test.each(sheetCasesFor("Pi Roam", "plugins/pstack/pi-roam/prompt.mjs", "tests/pi-roam.test.mjs"))("reads a sheet with $name", ({ sheet, off }) => {
    const text = piRoamPrompt(sheet);
    expect(text.includes(piRoamMandate)).toBe(!off);
    expect(text).toContain(MAPPING);
  });
});

describe("the Pi Roam package", () => {
  const pathExists = (path) => existsSync(join(repoRoot, path));

  test("package.json leads pi-roam plugin install to the plugin folder", () => {
    const manifest = JSON.parse(read("package.json"));
    expect(() => validatePiRoamPackage(manifest, { pathExists })).not.toThrow();
    expect(() => validatePiRoamPackage({}, { pathExists })).toThrow("chord.plugins");
    expect(() => validatePiRoamPackage(manifest, { pathExists: (path) => path !== "plugins/pstack/pi-roam/README.md" })).toThrow("pi-roam/README.md");
  });

  test("plugin.json carries VERSION and the name plugin.ts gives", () => {
    const version = readFileSync(new URL("../VERSION", import.meta.url), "utf8").trim();
    expect(JSON.parse(read("pi-roam/plugin.json"))).toMatchObject({ name: "pstack", version, requires: ["pi.harness"] });
    expect(read("pi-roam/plugin.ts")).toContain('plugin("pstack")');
  });
});

test("Model names say how each kind of sheet value becomes a spawn's model", () => {
  const models = loadModels();
  const text = piRoamModelNamesSection(models);
  for (const alias of models.available) expect(text).toContain(`\`${alias}\``);
  for (const word of ["provider", "model", "thinking"]) expect(text).toContain(word);
  expect(text).toContain("`~/.config/pi/pstack-models.md`");
});
