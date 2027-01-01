#!/usr/bin/env bun
// Build the package that OpenBot installs pstack from.
//
//   bun tools/openbot-package.mjs --out <folder> [--commit <ref>]
//     Read the skills from the commit <ref> of this repository, by default
//     HEAD, give each one the name OpenBot installs it under, check the
//     result, and write it to <folder>. An uncommitted edit or an untracked
//     file stays out. A folder that is not empty is replaced only while it
//     holds exactly what this command wrote there.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, posix, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { parseFrontmatter } from "./markdown.mjs";
import { packageFaults, SKILL_ROOTS, sourceFile, sourceSkills } from "./openbot-check.mjs";
import { isMain, PLUGIN, SKILLS } from "./plugin.mjs";

const TOOL = "tools/openbot-package.mjs";
const USAGE = `usage: bun ${TOOL} --out <folder> [--commit <ref>]`;
const REPO_URL = "https://github.com/Electivus/pstack-claude";
const LICENSES = ["LICENSE", "LICENSE-cursor-team-kit", "LICENSE-thermos", "NOTICE-skills.md"];

// The copy of the package that the repository keeps, for installing from a link.
// The dot and the second level matter to tools that read the whole repository.
// `gh skill install --all` skips a hidden folder, and would otherwise install
// every skill twice. `npx skills add` takes any first-level folder with a
// SKILL.md, hidden or not. OpenBot knows a skill from a link by its repository
// and folder, so a bot that has it cannot update across a new name.
export const KEPT = ".openbot-package/pstack";

// OpenBot refuses more than 1,000 files, and this suite alone has hundreds.
const LEFT_OUT = ["statechart/scripts/test/"];

// Every path a package is built from, and the same without what it leaves out.
export const SOURCES = [...SKILL_ROOTS, `${PLUGIN}/agents`, ...LICENSES, "VERSION"];
export const isLeftOut = (path) => SKILL_ROOTS.some((root) => LEFT_OUT.some((prefix) => path.startsWith(`${root}/${prefix}`)));
export const PACKAGED = [...SOURCES, ...SKILL_ROOTS.flatMap((root) => LEFT_OUT.map((path) => `:(exclude)${root}/${path}`))];

// The license and notice files of a skill, which keep every word of their author.
const LICENSE_TEXT = /(?:^|\/)(?:licenses\/|(?:LICENSE|NOTICE)(?![a-z]))/;

// Text that is true only in the plugin. Each `from` must occur exactly once, or
// exactly `times`. An edit sees the text that the edits above it left.
const EDITS = [
  {
    file: `${PLUGIN}/agents/poteto-agent.md`,
    from:
      "With no path, before any other work, search `${CLAUDE_CODE_PLUGIN_CACHE_DIR:-${CLAUDE_CONFIG_DIR:-$HOME/.claude}/plugins}/` " +
      "for a file whose path ends in `skills/poteto-mode/SKILL.md`. If more than one file matches, use the copy whose " +
      "`.claude-plugin/plugin.json` has the highest `version`. Your skill catalog hides this skill, so a missing catalog entry " +
      "does not mean pstack is absent. If no such file exists, stop and tell your parent.",
    to: "With no path, load the `poteto-mode` skill from your skill catalog before any other work. If it is not there, stop and tell your parent.",
  },
  {
    file: `${SKILLS}/poteto-help/SKILL.md`,
    from: "https://github.com/michael-denyer/pstack-claude/",
    to: `${REPO_URL}/`,
    times: 5,
  },
  {
    file: `${SKILLS}/poteto-help/SKILL.md`,
    from: `The local links point into the installed plugin, so give the user the file's public copy: \`${REPO_URL}/blob/main/plugins/pstack/\` followed by its path relative to the plugin root.`,
    to:
      `The local links point to skills installed beside this one, so give the user the file's public copy: \`${REPO_URL}/blob/main/${KEPT}/skills/\` ` +
      "followed by the skill's folder and the file's path in it, as in `pstack-how/SKILL.md`.",
  },
];

// The same words as a skill's name, but plain English, a role of the model
// sheet, or another program's command.
const PROTECTED = [
  "technical-writing standard",
  "blast-radius writeup",
  "no-comments reviewer",
  "Cursor's built-in /babysit",
  "Cursor's built-in `/babysit`",
  "Cursor's public `/babysit`",
  "Cursor's `/babysit`",
];

const MAP = "pstack-poteto-mode/references/openbot-tools.md";
const MAP_LINK = `../${MAP}`;
const POINTER = `On OpenBot, read the [OpenBot mapping](${MAP_LINK}), including its per-skill notes, before following this skill, unless you already read it in this chat.`;

// A hook runs with variables that point git at the repository being committed.
const REPO_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "GIT_PREFIX"];

export function git(repo, args, input) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !REPO_VARIABLES.includes(name)));
  try {
    return execFileSync("git", ["-C", repo, ...args], { input, env, maxBuffer: Infinity, stdio: ["pipe", "pipe", "pipe"] });
  } catch (err) {
    throw new Error(`git ${args[0]} failed: ${err.stderr?.toString().trim() || err.message}`);
  }
}

// Every file of a commit: { commit, files: Map<path, { mode, bytes }> }, with
// git's modes. A submodule has no bytes.
export function readCommit(repo, ref) {
  let commit;
  try {
    commit = git(repo, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).toString().trim();
  } catch (err) {
    throw new Error(`cannot read the commit ${ref}: ${err.message}`);
  }
  const entries = git(repo, ["ls-tree", "-r", "-z", commit])
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .map((entry) => entry.match(/^(\d+) (\w+) (\w+)\t([\s\S]+)$/).slice(1));
  const files = new Map(entries.map(([mode, , , path]) => [path, { mode, bytes: Buffer.alloc(0) }]));
  const blobs = entries.filter(([, type]) => type === "blob");
  const out = git(repo, ["cat-file", "--batch"], blobs.map(([, , id]) => `${id}\n`).join(""));
  let at = 0;
  for (const [mode, , , path] of blobs) {
    const header = out.indexOf("\n", at);
    const size = Number(out.toString("utf8", at, header).split(" ")[2]);
    files.set(path, { mode, bytes: out.subarray(header + 1, header + 1 + size) });
    at = header + 1 + size + 1;
  }
  return { commit, files };
}

export const modeOf = (stat) => (stat.mode & 0o111 ? "100755" : "100644");

export function readFile(path) {
  const stat = lstatSync(path);
  return stat.isFile() ? { mode: modeOf(stat), bytes: readFileSync(path) } : { mode: "120000", bytes: Buffer.alloc(0) };
}

// Every path under a folder, relative to it, with slashes. A symbolic link is
// one path: Bun's recursive readdir follows it, and fails on one that loops.
const entriesOf = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => [entry.name, ...(entry.isDirectory() ? entriesOf(join(dir, entry.name)).map((path) => `${entry.name}/${path}`) : [])]);

// Every file under a folder, relative to it, with git's modes.
export function readFolder(dir) {
  const paths = entriesOf(dir).filter((path) => !lstatSync(join(dir, path)).isDirectory());
  return new Map(paths.map((path) => [path, readFile(join(dir, path))]));
}

// Where a source file goes in the package.
export function packagedPath(path, roots = SKILL_ROOTS) {
  const root = roots.find((folder) => path.startsWith(`${folder}/`));
  return root ? `skills/pstack-${path.slice(root.length + 1)}` : path.replace(`${PLUGIN}/agents/`, "agents/");
}

// The folders that hold the files of a package.
const foldersOf = (paths) => new Set([...paths].flatMap((path) => path.split("/").slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join("/"))));

// Rewrites each skill's name to the one OpenBot installs it under. The order
// matters: a path becomes <skills>/pstack-<name>/ before the later rules could
// read its name as a mention.
function renamer(skills) {
  const any = (names) => [...names].sort((a, b) => b.length - a.length).join("|");
  const names = [...skills.keys()];
  const all = any(names);
  const compound = any(names.filter((name) => name.includes("-")));
  const principles = any(names.filter((name) => name.startsWith("principle-")).map((name) => name.slice("principle-".length)));
  const filePath = new RegExp(`(?<=\`)(${all})/([\\w./-]+)`, "g");
  const rules = [
    // Paths in the installed plugin.
    [`<(?:plugin|pstack)>/skills/(${all}|<name>)/`, "<skills>/pstack-$1/"],
    [`(?<![\\w/.~}-])skills/(${all})/`, "<skills>/pstack-$1/"],
    ["(`<skills>/[^`]*`) under the installed plugin(?!')", "$1"],
    ["under the installed plugin's (`<skills>/)", "under $1"],
    // Paths between skills.
    [`(?<=\\.\\./)(${all}|<name>|principle-<title>)(?=/)`, "pstack-$1"],
    // A command, a name in backticks, a name in bold.
    [`(?<![\\w./~>-])/(${all})(?![\\w/-])`, "$$pstack-$1"],
    [`(\`|\\*\\*)(${all}|principle-<title>|principle-\\*)\\1`, "$1pstack-$2$1"],
    [`(\`|\\*\\*)(${principles})\\1`, "$1pstack-principle-$2$1"],
    [`(?<![\\w\`*/$.:<-])(${principles})(?= principle\\b)`, "pstack-principle-$1"],
    // A name of two or more words, loose in the text. After a # it is an anchor.
    [`(?<![\\w\`*/$.:<#-])(${compound})(?![\\w\`*/-])(?!\\.\\w)`, "pstack-$1"],
  ].map(([from, to]) => [new RegExp(from, "g"), to]);
  return (text) => {
    PROTECTED.forEach((phrase, i) => (text = text.replaceAll(phrase, `\0${i}\0`)));
    text = text.replace(filePath, (match, name, file) => (skills.get(name).files.some((known) => known === file || (file.endsWith("/") && known.startsWith(file))) ? `pstack-${match}` : match));
    for (const [from, to] of rules) text = text.replace(from, to);
    return text.replace(/\0(\d+)\0/g, (_, i) => PROTECTED[i]);
  };
}

// Points a link at another skill's file to where OpenBot installs that file.
// The two folders can be in different skill roots, so a new prefix is not enough.
function relinker(skills) {
  const place = (path) => {
    for (const [name, { dir }] of skills) if (path === dir || path.startsWith(`${dir}/`)) return { skill: name, path: `pstack-${name}${path.slice(dir.length)}` };
    return { path: `pstack/${path.slice(PLUGIN.length + 1)}` };
  };
  return (text, file) =>
    text.replace(/(?<=\]\(<?)\.\.\/[^)\s>#]*/g, (url) => {
      const from = place(file);
      const to = place(posix.join(posix.dirname(file), url));
      return to.skill && to.skill !== from.skill ? posix.relative(posix.dirname(from.path), to.path) : url;
    });
}

// A paragraph under the title, or first in a skill that opens without one.
function withPointer(text) {
  if (text.includes(`](${MAP_LINK})`) || text.includes("](references/openbot-tools.md)")) return text;
  const { body } = parseFrontmatter(text);
  const title = body.match(/^\s*#{1,6} .*\n/)?.[0] ?? "";
  const head = text.slice(0, text.length - body.length) + title;
  return `${head}\n${POINTER}\n\n${body.slice(title.length).replace(/^\n+/, "")}`;
}

// The start of a top-level field in frontmatter: its key, bare or in quotes.
const FIELD = String.raw`(?:"[^"\n]*"|'[^'\n]*'|(?:[^\s#"'\[\]{},-]|-(?=\S))[^\n]*?)[ \t]*:(?=\s)`;
// The field `paths`, up to the next field or the end of the frontmatter.
const PATHS_FIELD = new RegExp(String.raw`^(?:paths|"paths"|'paths')[ \t]*:(?=\s).*\n(?:(?!---\n|${FIELD}).*\n)*`, "m");

// Claude Code lists a skill with `paths` only after it reads a matching file in
// the bot's own folder, and the repositories a bot works in are outside it.
function withoutPaths(text) {
  const head = text.slice(0, text.length - parseFrontmatter(text).body.length);
  return head.replace(PATHS_FIELD, "") + text.slice(head.length);
}

// Paths, not links: a link to another skill would work once installed, and be
// broken in the package itself.
const index = (skills) => `---
name: pstack
description: "Lauren Tan's pstack, in the Electivus fork's version for OpenBot: skills to plan, build, review, and prove code changes, with subagents for the larger ones. Adds every pstack skill to the bot. This one is the index. Start with $pstack-poteto-mode, or look here for the skill that fits a task."
---

# pstack

The package adds every skill in this list to the bot. To use a skill, type its name as it stands here, with the \`$\`. Its instructions are in \`<skills>/<name>/SKILL.md\`, where \`<skills>\` is the folder that holds this skill's folder. Before you follow one, read how OpenBot differs from Claude Code in \`<skills>/${MAP}\`, unless you already read it in this chat.

[NOTICE.md](NOTICE.md) names the version and the source.

${skills.map(({ name, description }) => `- \`$${name}\`: ${description}`).join("\n")}
`;

const notice = (version, commit) => `# Notice

pstack by Lauren Tan, ported by Michael Denyer, from the Electivus fork. MIT License. [NOTICE-skills.md](NOTICE-skills.md) names each source with its copyright and its license: [LICENSE](LICENSE), [LICENSE-cursor-team-kit](LICENSE-cursor-team-kit), and [LICENSE-thermos](LICENSE-thermos). \`pstack-make-bot-ui\` is only in this package. It is adapted from Lauren Tan's Bot UI skill for Grok Bot, under the same MIT License, which is also in \`<skills>/pstack-make-bot-ui/references/LICENSE.md\`.

- Source: ${REPO_URL}
- Version: ${version}${commit ? `\n- Commit: \`${commit}\`` : ""}

This package is for OpenBot. It is not the pstack of OpenBot's Marketplace. These are its changes to the files of the fork:

- Each skill \`<name>\` is \`pstack-<name>\`, in links, commands, paths, and mentions. The command \`/<name>\` is \`$pstack-<name>\`.
- A path in the installed plugin, such as \`<plugin>/skills/<name>/\`, is \`<skills>/pstack-<name>/\`.
- Each \`SKILL.md\` links the OpenBot mapping.
- No \`SKILL.md\` has a \`paths\` field, which would hide the skill from a bot until it reads a matching file in its own folder.
- \`agents/poteto-agent.md\` looks for its skill in the skill catalog, not in the plugin folder, and \`pstack-poteto-help\` links to the files of this fork, not of the original.
- This notice and the index \`SKILL.md\` are added. Every script and license file is an exact copy.

Not included: the tests of the statechart tool, and what only a plugin uses, such as hooks, manifests, and the extensions for other agents.
`;

// The package of a source, as a Map from its path to { mode, bytes }. `source`
// has the shape readCommit returns. With `commit` null the notice names none,
// and no other byte differs.
export function buildPackage(source, roots = SKILL_ROOTS) {
  const skills = sourceSkills(source, roots);
  const rename = renamer(skills);
  const relink = relinker(skills);
  const pkg = new Map();
  const unused = new Set(PROTECTED);
  const edits = new Set(EDITS);
  const write = (path, text) => pkg.set(path, { mode: "100644", bytes: Buffer.from(text) });

  const translated = (path) => {
    const { mode, bytes } = sourceFile(source, path);
    let text = bytes.toString("utf8");
    for (const edit of EDITS.filter(({ file }) => file === path)) {
      if (text.split(edit.from).length - 1 !== (edit.times ?? 1)) continue;
      edits.delete(edit);
      text = text.replaceAll(edit.from, () => edit.to);
    }
    for (const phrase of unused) if (text.includes(phrase)) unused.delete(phrase);
    return { mode, text: rename(relink(text, path)) };
  };

  const listed = [];
  for (const [skill, { dir, files }] of skills) {
    const name = `pstack-${skill}`;
    for (const file of files) {
      const path = `${dir}/${file}`;
      if (isLeftOut(path)) continue;
      const target = packagedPath(path, roots);
      if (!file.endsWith(".md") || LICENSE_TEXT.test(file)) {
        pkg.set(target, sourceFile(source, path));
        continue;
      }
      let { mode, text } = translated(path);
      if (file === "SKILL.md") {
        text = withPointer(withoutPaths(text).replace(/^(---\nname: )(?:pstack-)?/, "$1pstack-"));
        listed.push({ name, description: parseFrontmatter(text).data?.description });
      }
      pkg.set(target, { mode, bytes: Buffer.from(text) });
    }
  }
  for (const path of source.files.keys()) {
    if (posix.dirname(path) !== `${PLUGIN}/agents` || !path.endsWith(".md")) continue;
    // An agent keeps its own name, because the skills call it by that name.
    const { mode, text } = translated(path);
    pkg.set(packagedPath(path), { mode, bytes: Buffer.from(text) });
  }
  for (const { file } of edits) throw new Error(`${file}: the text to edit is not there as often as expected; review EDITS in ${TOOL}`);
  for (const phrase of unused) throw new Error(`"${phrase}" is in no skill or agent now; review PROTECTED in ${TOOL}`);

  for (const license of LICENSES) pkg.set(license, sourceFile(source, license));
  write("SKILL.md", index(listed));
  write("NOTICE.md", notice(versionOf(source), source.commit));
  return new Map([...pkg].sort(([a], [b]) => (a < b ? -1 : 1)));
}

const versionOf = (source) => sourceFile(source, "VERSION").bytes.toString("utf8").trim();

export const lstat = (path) => lstatSync(path, { throwIfNoEntry: false });

// The real path of a file or folder that may not exist yet.
function realPath(path) {
  const parent = dirname(path);
  return existsSync(path) || parent === path ? realpathSync(path) : join(realPath(parent), basename(path));
}

// macOS and Windows open a path in any case.
const folded = (path) => path.normalize("NFC").toLowerCase().split(sep).join("/");
const BOT_SKILLS = /\/\.(?:agents|claude)\/skills(?:\/|$)/;

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// The last line of a written NOTICE.md. Its hash covers the path and the bytes
// of every file in the folder, with the notice as it was before this line.
const SEAL = /\nSeal: `([0-9a-f]{64})`.*\n$/;
const contentHash = (files) => sha256([...files].map(([path, { bytes }]) => `${sha256(bytes)} ${path}\n`).sort().join(""));
const withNotice = (files, text) => new Map([...files, ["NOTICE.md", { mode: "100644", bytes: Buffer.from(text) }]]);

function sealed(pkg) {
  const seal = `\nSeal: \`${contentHash(pkg)}\`. It is a SHA-256 of all the files here. \`${TOOL}\` replaces this folder only while the seal matches them.\n`;
  return withNotice(pkg, pkg.get("NOTICE.md").bytes + seal);
}

// Whether a folder holds exactly what this command wrote. Any other entry in
// it, a changed file, and a missing one all break the seal.
function isWritten(folder) {
  const path = join(folder, "NOTICE.md");
  const notice = lstat(folder)?.isDirectory() && lstat(path)?.isFile() ? readFileSync(path, "utf8") : "";
  const seal = notice.match(SEAL)?.[1];
  // Before the rest is read, because it can be any folder.
  if (!seal) return false;
  const files = readFolder(folder);
  const onlyFiles = [...files.values()].every(({ mode }) => mode !== "120000") && entriesOf(folder).length === files.size + foldersOf(files.keys()).size;
  return onlyFiles && contentHash(withNotice(files, notice.replace(SEAL, ""))) === seal;
}

// The real path to write to, or an error that names why the command must not.
function safeTarget(out, repo) {
  const given = resolve(out);
  const stat = lstat(given);
  if (stat?.isSymbolicLink()) throw new Error(`${given} is a symbolic link; name the folder itself`);
  if (stat && !stat.isDirectory()) throw new Error(`${given} is a file; name a folder`);
  const target = realPath(given);
  // The package has a skills/ folder, so .agents itself would become an installed tree.
  if (BOT_SKILLS.test(folded(target)) || /\/\.(?:agents|claude)$/.test(folded(target))) {
    throw new Error(`${target} is where a bot keeps its installed skills; write the package elsewhere and ask the bot to install it`);
  }
  if (`${folded(target)}/`.startsWith(`${folded(realpathSync(repo))}/`)) throw new Error(`${target} is inside this repository; name a folder outside it`);
  if (stat && readdirSync(target).length) {
    if (!isWritten(target)) throw new Error(`${target} is not empty, and does not hold exactly what this command wrote; name another folder, or delete this one yourself`);
  }
  return target;
}

// The folder beside the target that a run works in. It holds:
//   plan.json  the hash of each file of the package, written before the rest
//   <hash>     a file while it is written, under the hash it will have
//   new/       the package so far, each file whole
//   old/       the earlier package, while the two change places
// A run that was interrupted leaves it, and the plan proves which files are its own.
const workFolder = (target) => join(dirname(target), `.${basename(target)}.openbot-package`);
const PLAN = "plan.json";
const PLAN_START = `{"tool":"${TOOL}",`;

// The plan in a work folder, or null when no run of this command wrote it. A
// run that stopped in the middle of the plan wrote nothing else.
function readPlan(work) {
  const text = lstat(join(work, PLAN))?.isFile() ? readFileSync(join(work, PLAN), "utf8") : null;
  if (text === null || !(text.startsWith(PLAN_START) || PLAN_START.startsWith(text))) return null;
  try {
    return new Map(Object.entries(JSON.parse(text).files));
  } catch {
    return new Map();
  }
}

// The first path in a work folder that no run of this command left there.
function foreignPath(work) {
  const plan = lstat(work).isDirectory() ? readPlan(work) : null;
  if (!plan) return work;
  const folders = foldersOf([...plan.keys()].map((path) => `new/${path}`));
  const hashes = new Set(plan.values());
  const own = (path) => {
    if (path === "old") return isWritten(join(work, path));
    if (path === PLAN || path.startsWith("old/")) return true;
    const stat = lstat(join(work, path));
    if (stat.isDirectory()) return folders.has(path);
    if (!stat.isFile()) return false;
    return hashes.has(path) || (path.startsWith("new/") && plan.get(path.slice("new/".length)) === sha256(readFileSync(join(work, path))));
  };
  const foreign = entriesOf(work).sort().find((path) => !own(path));
  return foreign && join(work, foreign);
}

// Undo what an interrupted run left, from what is there: with no target, `old`
// is the only package the user had.
function recover(target) {
  const work = workFolder(target);
  if (!lstat(work)) return;
  const foreign = foreignPath(work);
  if (foreign) throw new Error(`${foreign} is in the way, and this command did not write it; move it`);
  if (!lstat(target) && lstat(join(work, "old"))) renameSync(join(work, "old"), target);
  rmSync(work, { recursive: true });
}

// Write a package beside the target, then swap the two. `target` comes from
// safeTarget.
export function writePackage(pkg, target) {
  const files = sealed(pkg);
  const plan = new Map([...files].map(([path, { bytes }]) => [path, sha256(bytes)]));
  const work = workFolder(target);
  recover(target);
  mkdirSync(dirname(work), { recursive: true });
  mkdirSync(work);
  try {
    writeFileSync(join(work, PLAN), `${PLAN_START}"files":${JSON.stringify(Object.fromEntries(plan))}}`);
    for (const [path, { mode, bytes }] of files) {
      const [part, file] = [join(work, plan.get(path)), join(work, "new", path)];
      writeFileSync(part, bytes);
      chmodSync(part, mode === "100755" ? 0o755 : 0o644);
      mkdirSync(dirname(file), { recursive: true });
      renameSync(part, file);
    }
    if (lstat(target) && !readdirSync(target).length) rmdirSync(target);
    if (lstat(target)) renameSync(target, join(work, "old"));
    renameSync(join(work, "new"), target);
  } finally {
    recover(target);
  }
}

function warnUncommitted(repo) {
  const changes = git(repo, ["status", "--porcelain", "--untracked-files=normal", "--", ...PACKAGED]).toString().split("\n").filter(Boolean);
  if (changes.length) console.error(`WARN: the package leaves out uncommitted changes in the working tree, such as ${changes[0].slice(3)}`);
}

function main(argv) {
  let options;
  try {
    options = parseArgs({ args: argv, options: { out: { type: "string" }, commit: { type: "string", default: "HEAD" } } }).values;
    if (!options.out) throw new Error("--out is missing");
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`);
    process.exit(2);
  }
  const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
  const target = safeTarget(options.out, repo);
  const source = readCommit(repo, options.commit);
  const pkg = buildPackage(source);
  const { faults, counts } = packageFaults(pkg, source);
  if (faults.length) {
    for (const fault of faults) console.error(`FAIL: ${fault}`);
    throw new Error(`the package has ${faults.length} faults, and nothing was written`);
  }
  warnUncommitted(repo);
  writePackage(pkg, target);
  const { skills, files, bytes, ...checked } = counts;
  console.log(`pstack ${versionOf(source)}, commit ${source.commit}`);
  console.log(`${skills} skills, ${files} files, ${(bytes / 1024 / 1024).toFixed(1)} MB`);
  console.log(`checked ${Object.entries(checked).map(([what, count]) => `${count} ${what}`).join(", ")}`);
  console.log(`wrote ${target}`);
}

if (isMain(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`FAIL: ${err.message}`);
    process.exit(1);
  }
}
