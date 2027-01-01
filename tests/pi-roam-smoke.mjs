#!/usr/bin/env node
// Install the checkout into a real Pi Roam with open-pstack, then run the
// installed plugin in a Pi Roam session on Pi Roam's own faux model. No model
// calls or sign-in, and nothing outside a throwaway home.
// Tested against Pi Roam 1.12.0 on macOS.
//
//   node tests/pi-roam-smoke.mjs
//   PI_ROAM=/path/to/pi-roam node tests/pi-roam-smoke.mjs
//   KEEP=1 node tests/pi-roam-smoke.mjs  # keep the temp dir; a failed run always keeps it
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { which } from "../installer/lib/detect.mjs";

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const found = process.env.PI_ROAM ?? which("pi-roam", { env: process.env, platform: process.platform });
if (!found) throw new Error("pi-roam is not on PATH; set PI_ROAM");
const binary = realpathSync(found);
const packageDir = dirname(dirname(binary));
assert.equal(JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")).name, "@earendil-works/pi-roam");

const root = realpathSync(mkdtempSync(join(tmpdir(), "pstack-pi-roam-smoke-")));
const home = join(root, "home");
const bin = join(root, "bin");
const checkout = join(root, "checkout");
for (const dir of [home, bin, checkout]) mkdirSync(dir);
symlinkSync(binary, join(bin, "pi-roam"));
const env = { PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter), HOME: home, TMPDIR: root, TERM: "dumb" };

function run(argv, options = {}) {
  const result = spawnSync(argv[0], argv.slice(1), { cwd: root, env, encoding: "utf8", timeout: 240_000, ...options });
  const out = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status !== 0) throw new Error(`${argv.join(" ")}: ${result.signal ?? result.status}\n${out.slice(-3000)}`);
  return out;
}
const piRoam = (...args) => run(["pi-roam", ...args]);
const install = () => run([process.execPath, join(checkout, "installer/bin/open-pstack.mjs"), "--only", "pi-roam"]);
const plugin = () => JSON.parse(piRoam("plugin", "list", "--json")).plugins.find(({ name }) => name === "pstack");

let ok = false;
let started = false;
try {
  const withoutModules = (src) => !/[\\/]node_modules(?:[\\/]|$)/.test(src.slice(repoRoot.length));
  for (const dir of ["installer", "plugins/pstack"]) cpSync(join(repoRoot, dir), join(checkout, dir), { recursive: true, filter: withoutModules });

  // Set first, so a start that times out is stopped too.
  started = true;
  piRoam("start", "--port", "0");
  install();
  assert.equal(plugin()?.state, "loaded");
  const skills = join(home, ".config", "pi", "skills");
  const shipped = readdirSync(join(repoRoot, "plugins/pstack/skills"), { withFileTypes: true }).filter((entry) => entry.isDirectory());
  assert.equal(readdirSync(skills).length, shipped.length);
  console.log(`ok: open-pstack installs the plugin and links ${shipped.length} skills`);

  const manifest = join(checkout, "plugins/pstack/pi-roam/plugin.json");
  writeFileSync(manifest, readFileSync(manifest, "utf8").replace(/"version": "[^"]+"/, '"version": "99.0.0"'));
  install();
  assert.equal(plugin()?.state, "loaded");
  assert.match(piRoam("plugin", "list"), /pstack .*99\.0\.0/);
  console.log("ok: a second run loads the new copy");
  piRoam("stop");
  started = false;

  // The session test resolves Pi Roam from a folder of its own, and loads the
  // plugin from the staged copy the installer made.
  const session = join(root, "session");
  mkdirSync(join(session, "node_modules", "@earendil-works"), { recursive: true });
  for (const name of readdirSync(dirname(packageDir))) symlinkSync(join(dirname(packageDir), name), join(session, "node_modules", "@earendil-works", name));
  const nested = join(packageDir, "node_modules", "@earendil-works");
  for (const name of readdirSync(nested)) {
    if (!readdirSync(join(session, "node_modules", "@earendil-works")).includes(name)) symlinkSync(join(nested, name), join(session, "node_modules", "@earendil-works", name));
  }
  writeFileSync(join(session, "package.json"), '{ "type": "module" }\n');
  cpSync(join(repoRoot, "tests/pi-roam-session.mjs"), join(session, "session.test.mjs"));
  const staged = join(home, ".local/share/open-pstack/pstack");
  const out = run(
    [process.execPath, "--import", "@earendil-works/pi-roam/v1/testing/register", "--test", "--test-timeout=120000", "session.test.mjs"],
    { cwd: session, env: { ...env, PSTACK_STAGED: staged } },
  );
  assert.match(out, /pass 5\b/);
  console.log("ok: a session lists the linked skills, and its main conversation gets the mandate, mapping, and sheet");
  console.log("ok: session hook: off drops only the mandate, and a subagent gets nothing");
  console.log("ok: Pi Roam has every tool the mapping names");
  ok = true;
} finally {
  if (started) spawnSync("pi-roam", ["stop"], { env });
  if (ok && !process.env.KEEP) rmSync(root, { recursive: true, force: true });
  else console.log(`kept ${root}`);
}
