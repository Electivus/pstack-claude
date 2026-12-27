// Runs plugins/pstack/hermes/__init__.py under Python with a stand-in for
// hermes_sdk, for the tests that ask what it injects.
// tests/hermes-smoke.mjs runs the same plugin in a real Hermes.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { writeSheet } from "./session-hook-sheets.mjs";
import { scratch } from "./scratch.mjs";

export const pluginRoot = fileURLToPath(new URL("../plugins/pstack", import.meta.url));

const python = ["python3", "python"].find((bin) => spawnSync(bin, ["-c", "import sys; sys.exit(sys.version_info < (3, 9))"]).status === 0);

// The parts of hermes_sdk the plugin uses. A name missing here fails the import.
const SDK = `class Services: pass
class Plugin:
    def __init__(self): self.sections = {}
    def system_prompt_section(self, id, content): self.sections[id] = content
`;
const DRIVER = `import importlib.util, json, pathlib, sys, types
root, home, platform = sys.argv[1:]
spec = importlib.util.spec_from_file_location("pstack_plugin", pathlib.Path(root) / "__init__.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
session, services = types.SimpleNamespace(platform=platform), types.SimpleNamespace(profile_home=pathlib.Path(home))
sections = {id: render(session, services) for id, render in module.plugin.sections.items()}
print(json.dumps(sections))
`;

// The plugin's prompt sections, rendered for a session on `platform` with
// `sheet` as its pstack-models.md, or with no sheet for null.
export function hermesSections({ sheet = null, platform = "cli" } = {}) {
  const dir = scratch("pstack-hermes-");
  mkdirSync(join(dir, "hermes_sdk"));
  writeFileSync(join(dir, "hermes_sdk", "__init__.py"), SDK);
  writeFileSync(join(dir, "hermes_sdk", "surface.py"), "class PromptSession: pass\n");
  writeFileSync(join(dir, "driver.py"), DRIVER);
  const home = join(dir, "home");
  mkdirSync(home);
  if (sheet !== null) writeSheet(join(home, "pstack-models.md"), sheet);
  const result = spawnSync(python, ["-B", join(dir, "driver.py"), join(pluginRoot, "hermes"), home, platform], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || String(result.error));
  return JSON.parse(result.stdout);
}

export const hermesSection = (options) => hermesSections(options)["pstack.routing"];
