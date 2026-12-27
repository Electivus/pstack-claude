import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";

import { entryExists, removeEarlierScratch } from "./bundle.mjs";

const MANIFEST = ".open-pstack.json";

// What running a skill's own scripts leaves behind. It is not an edit.
const CACHES = new Set(["node_modules", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".DS_Store"]);
const isCache = (path) => path.split("/").some((part) => CACHES.has(part)) || path.endsWith(".pyc");
const posix = (path) => path.split(sep).join("/");

// Each file below `dir`, as its path and the hash of its content.
function hashes(dir) {
  const found = {};
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = join(entry.parentPath ?? entry.path, entry.name);
    const name = posix(relative(dir, path));
    if (!isCache(name)) found[name] = createHash("sha256").update(readFileSync(path)).digest("hex");
  }
  return found;
}

const skillNames = (dir) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entryExists(join(dir, entry.name, "SKILL.md")))
    .map((entry) => entry.name);

// Skills elsewhere under the runtime's skills folder. The runtime refuses a
// plain name that two of them share.
function otherSkills(root, ours) {
  const others = new Set();
  for (const path of readdirSync(root, { recursive: true })) {
    const parts = String(path).split(sep);
    if (parts.at(-1) === "SKILL.md" && parts.length > 1 && parts[0] !== ours && !parts.some((part) => part.startsWith("."))) others.add(parts.at(-2));
  }
  return others;
}

function readManifest(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8")).skills ?? {};
  } catch {
    return {};
  }
}

// Copy each skill in `from` into `to`, a folder of the runtime's skills
// directory, where the user and the agent may edit it. The manifest holds the
// hash of each file as installed. A skill whose installed files changed or went
// missing since then is left as it is, and so is one this installer did not
// write. Files added beside the installed ones move to the new version, unless
// it ships something else at their path: then the skill counts as changed. A
// skill whose folder is gone is installed again.
//
// A skill goes when another one has its name or the release dropped it, but only
// if its folder is exactly as installed.
//
// The scratch directory goes beside the skills directory, not inside it, so an
// interrupted run leaves nothing there that loads as a second copy of a skill.
export function syncSkills(from, to) {
  const root = dirname(to);
  const manifest = join(to, MANIFEST);
  const installed = readManifest(manifest);
  mkdirSync(to, { recursive: true });
  const others = otherSkills(root, basename(to));
  const result = { written: [], kept: [], taken: [], clashing: [], removed: [] };
  const shippedNames = skillNames(from);
  const scratch = mkdtempSync(join(dirname(root), `.pstack-stage-${process.pid}-${basename(root)}-`));
  // Whether the skill's folder is gone, after removing one without local work.
  const removeUntouched = (name) => {
    const dest = join(to, name);
    if (!entryExists(dest)) return true;
    const local = hashes(dest);
    const before = installed[name] ?? {};
    if (!Object.keys({ ...local, ...before }).every((path) => local[path] === before[path])) return false;
    rmSync(dest, { recursive: true, force: true });
    delete installed[name];
    result.removed.push(name);
    return true;
  };
  try {
    for (const name of shippedNames) {
      if (others.has(name)) {
        (removeUntouched(name) ? result.taken : result.clashing).push(name);
        continue;
      }
      const dest = join(to, name);
      const shipped = hashes(join(from, name));
      const before = installed[name];
      const present = entryExists(dest);
      const local = present ? hashes(dest) : {};
      const added = Object.keys(local).filter((path) => !(path in (before ?? {})));
      const collides = (path) =>
        path in shipped ? local[path] !== shipped[path] : Object.keys(shipped).some((other) => other.startsWith(`${path}/`) || path.startsWith(`${other}/`));
      const matches = (files) => Object.entries(files).every(([path, hash]) => local[path] === hash);
      if (present && matches(shipped) && Object.keys(before ?? {}).every((path) => path in shipped)) {
        installed[name] = shipped;
        continue;
      }
      if (present && !(before && matches(before) && !added.some(collides))) {
        result.kept.push(name);
        continue;
      }
      const fresh = join(scratch, name);
      cpSync(join(from, name), fresh, { recursive: true, filter: (src) => !isCache(posix(relative(join(from, name), src))) });
      for (const path of added.filter((path) => !(path in shipped))) {
        mkdirSync(dirname(join(fresh, path)), { recursive: true });
        cpSync(join(dest, path), join(fresh, path));
      }
      const old = join(scratch, `${name}.old`);
      if (present) renameSync(dest, old);
      try {
        renameSync(fresh, dest);
      } catch (error) {
        if (present) renameSync(old, dest);
        throw error;
      }
      installed[name] = shipped;
      result.written.push(name);
    }
    for (const name of Object.keys(installed).filter((name) => !shippedNames.includes(name))) {
      removeUntouched(name);
      delete installed[name];
    }
  } finally {
    writeFileSync(manifest, `${JSON.stringify({ skills: installed }, null, 1)}\n`);
    rmSync(scratch, { recursive: true, force: true });
  }
  return { ...result, warnings: removeEarlierScratch(root) };
}
