// The Hermes Agent plugin: when it injects the mandate, and
// the text tools/harnesses/hermes.mjs generates for it.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { hermesModelNamesSection } from "../tools/harnesses/hermes.mjs";
import { roleSkills } from "../tools/harnesses/shared.mjs";
import { loadModels } from "../tools/models.mjs";
import { RUNTIMES } from "../tools/runtimes.mjs";
import { hermesSection, hermesSections, pluginRoot } from "./hermes-plugin.mjs";
import { sheetCasesFor } from "./session-hook-sheets.mjs";

const mandate = readFileSync(join(pluginRoot, "hermes/routing.md"), "utf8");
const runtime = RUNTIMES.find((row) => row.name === "Hermes Agent");

describe("the Hermes plugin", () => {
  test("adds one prompt section, the mandate", () => {
    expect(hermesSections()).toEqual({ "pstack.routing": mandate });
  });

  test("leaves the mandate out of a subagent", () => {
    expect(hermesSection()).toBe(mandate);
    expect(hermesSection({ platform: "subagent" })).toBe("");
  });

  test.each(sheetCasesFor("Hermes Agent", "plugins/pstack/hermes/__init__.py", "tests/hermes.test.mjs"))("reads a sheet with $name", ({ sheet, off }) => {
    expect(hermesSection({ sheet })).toBe(off ? "" : mandate);
  });
});

test("the manifest carries VERSION and the first Hermes release with hermes_sdk", () => {
  const manifest = Bun.YAML.parse(readFileSync(join(pluginRoot, "hermes/plugin.yaml"), "utf8"));
  const version = readFileSync(new URL("../VERSION", import.meta.url), "utf8").trim();
  expect(manifest).toMatchObject({ name: "pstack", version, requires_hermes: ">=1.1.0" });
});

test("Model names come from the configured roles and say what delegate_task cannot do", () => {
  const models = loadModels();
  expect(runtime.modelNames).toBe(hermesModelNamesSection);
  const text = runtime.modelNames(models);
  for (const skill of roleSkills(models)) expect(text).toContain(`\`${skill}\``);
  expect(text).toContain("`delegate_task` has no model or effort field");
  expect(text).toContain("`${HERMES_HOME:-~/.hermes}/pstack-models.md`");
});
