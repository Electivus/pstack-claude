// The copy of the OpenBot package that the repository keeps, so that OpenBot can
// install pstack from a link. tools/generate.mjs writes it and checks it.
import { existsSync, statSync } from "node:fs";
import { join, posix } from "node:path";

import { packageFaults, SKILL_ROOTS } from "./openbot-check.mjs";
import { buildPackage, git, isLeftOut, KEPT, lstat, modeOf, packagedPath, PACKAGED, readFile, readFolder, SOURCES } from "./openbot-package.mjs";

export const OWNED = posix.dirname(KEPT);

const isCheckout = (root) => existsSync(join(root, ".git"));
const isIn = (folders) => (path) => folders.some((folder) => path === folder || path.startsWith(`${folder}/`));

const listed = (root, ...options) => git(root, ["ls-files", "-z", ...options, "--", ...PACKAGED]).toString("utf8").split("\0").filter(Boolean);

// Git lists a submodule as one path. On disk that is a folder, or nothing yet.
const submodules = (root) => listed(root, "--stage").filter((entry) => entry.startsWith("160000 ")).map((entry) => entry.slice(entry.indexOf("\t") + 1));

// Whether another skill root has the skill that this path would be a file of,
// and this path's own root does not. Both have the same place in the package.
function isMisplaced(root, path) {
  const from = SKILL_ROOTS.find((folder) => path.startsWith(`${folder}/`));
  const skill = from && path.slice(from.length + 1).split("/")[0];
  const has = (folder) => existsSync(join(root, folder, skill, "SKILL.md"));
  return Boolean(from) && !has(from) && SKILL_ROOTS.some(has);
}

// A tree without git, such as an unpacked archive, has no list of its files but
// the kept package, which was written from git's. So a file that is not in it is
// loose, unless the generator plans to write it.
function archived(root, planned = []) {
  if (!existsSync(join(root, KEPT))) throw new Error(`${KEPT} is missing, and without git nothing else says which files belong in it`);
  const kept = readFolder(join(root, KEPT));
  const folders = SOURCES.filter((path) => statSync(join(root, path)).isDirectory());
  const inFolders = folders.flatMap((folder) => [...readFolder(join(root, folder)).keys()].map((path) => `${folder}/${path}`)).filter((path) => !isLeftOut(path));
  const written = planned.filter(isIn(SOURCES));
  const belongs = (path) => (kept.has(packagedPath(path)) && !isMisplaced(root, path)) || written.includes(path);
  return {
    paths: [...new Set([...SOURCES.filter((path) => !folders.includes(path)), ...inFolders.filter(belongs), ...written])],
    loose: inFolders.filter((path) => !belongs(path)),
  };
}

// The working tree in readCommit's shape, with no commit, as the generator is
// about to leave it: with the text it plans to write, and without the orphans
// it removes from the directories it owns. Git lists the files, so a loose one
// stays out.
export function readTree(root, { files: planned = {}, ownedDirs = [] } = {}) {
  const files = new Map();
  const linked = new Set(isCheckout(root) ? submodules(root) : []);
  for (const path of isCheckout(root) ? listed(root) : archived(root, Object.keys(planned)).paths) {
    const onDisk = lstat(join(root, path));
    if (linked.has(path)) files.set(path, { mode: "160000", bytes: Buffer.alloc(0) });
    else if (Object.hasOwn(planned, path)) files.set(path, { mode: onDisk?.isFile() ? modeOf(onDisk) : "100644", bytes: Buffer.from(planned[path]) });
    else if (onDisk && !onDisk.isDirectory() && !isIn(ownedDirs)(path)) files.set(path, readFile(join(root, path)));
  }
  return { commit: null, files };
}

// The folder's files by repo-relative path, from the tree as `intended`, a plan
// of the generator, leaves it.
export const planKept = (root, intended) => [...buildPackage(readTree(root, intended))].map(([path, file]) => [`${KEPT}/${path}`, file]);

export function keptFaults(root) {
  if (!existsSync(join(root, KEPT))) return [`${KEPT} is missing; run bun tools/generate.mjs`];
  return packageFaults(readFolder(join(root, KEPT)), readTree(root)).faults;
}

export function keptNotes(root) {
  const [loose, why] = isCheckout(root) ? [listed(root, "--others", "--exclude-standard"), "git does not track"] : [archived(root).loose, "there is no git here to list"];
  return loose.map((path) => `${why} ${path}, so ${KEPT} leaves it out`);
}
