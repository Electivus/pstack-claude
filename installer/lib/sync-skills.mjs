import { createHash } from "node:crypto";
import { cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";

import { entryExists, removeEarlierScratch } from "./bundle.mjs";

const MANIFEST = ".open-pstack.json";

// What running a skill's own scripts leaves behind. It is not an edit.
const CACHES = new Set(["node_modules", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".DS_Store"]);
const isCache = (path) => path.split("/").some((part) => CACHES.has(part)) || path.endsWith(".pyc");
const posix = (path) => path.split(sep).join("/");

// Each file below `dir`, as its path and the hash of its content. A link has
// null, which no installed file has, and what it points to is not read. A link
// or a file in place of `dir` gives no files.
function hashes(dir) {
  const found = {};
  if (!lstatSync(dir).isDirectory()) return found;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = join(entry.parentPath ?? entry.path, entry.name);
    const name = posix(relative(dir, path));
    if (!isCache(name)) found[name] = entry.isFile() ? createHash("sha256").update(readFileSync(path)).digest("hex") : null;
  }
  return found;
}

const skillNames = (dir) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entryExists(join(dir, entry.name, "SKILL.md")))
    .map((entry) => entry.name);

// What Hermes leaves out when it looks for skills: these folders anywhere, and
// the support folders inside a skill (agent/skill_utils.py in Hermes 1.1.1).
const UNREAD = new Set([
  ...CACHES,
  ...[".git", ".github", ".hub", ".archive", ".curator_backups", ".locks", ".hermes-dist", ".venv", "venv", "site-packages", ".tox", ".nox"],
]);
const SUPPORT = new Set(["references", "templates", "assets", "scripts"]);
const within = (path, dir) => path === dir || path.startsWith(dir + sep);

// The folder names of the skills under `root` that are not in `ours`. Hermes
// refuses a plain name that two skills share. Like Hermes, this follows links,
// except one that leads back to a folder above it.
function otherSkills(root, ours) {
  const names = new Set();
  const own = realpathSync(ours);
  const visit = (dir, above) => {
    let real, entries;
    try {
      real = realpathSync(dir);
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // A link to a file or to nothing, or a folder that cannot be read.
    }
    if (within(real, own) || above.some((parent) => within(parent, real))) return;
    const isSkill = entries.some((entry) => entry.name === "SKILL.md");
    if (isSkill) names.add(basename(dir));
    for (const entry of entries) {
      if (UNREAD.has(entry.name) || (isSkill && SUPPORT.has(entry.name))) continue;
      if (entry.isDirectory() || entry.isSymbolicLink()) visit(join(dir, entry.name), [...above, real]);
    }
  };
  visit(root, []);
  return names;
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
// it ships something else at their path: then the skill counts as changed, as it
// does with a link in it. A skill whose folder is gone is installed again.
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
  const others = otherSkills(root, to);
  const result = { written: [], kept: [], taken: [], clashing: [], removed: [] };
  const shippedNames = skillNames(from);
  const scratch = mkdtempSync(join(dirname(root), `.pstack-stage-${process.pid}-${basename(root)}-`));
  // Whether the skill's folder is gone, after removing one without local work.
  const removeUntouched = (name) => {
    const dest = join(to, name);
    if (!entryExists(dest)) return true;
    const before = installed[name];
    const local = hashes(dest);
    if (!before || !Object.keys({ ...local, ...before }).every((path) => local[path] === before[path])) return false;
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
        local[path] === null || (path in shipped ? local[path] !== shipped[path] : Object.keys(shipped).some((other) => other.startsWith(`${path}/`) || path.startsWith(`${other}/`)));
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
