// The independent check of the package tools/openbot-package.mjs builds. It
// states what a correct package looks like in the layout OpenBot installs, and
// imports none of the builder's rename rules, so a wrong rule cannot approve
// its own output. The two share only the list of skill roots.
import { posix } from "node:path";

import { parseFrontmatter, proseLines } from "./markdown.mjs";
import { PLUGIN, SKILLS } from "./plugin.mjs";

// The folders whose subfolders are skills: the shared ones, and those that only
// the OpenBot package has.
export const SKILL_ROOTS = [SKILLS, `${PLUGIN}/openbot/skills`];

const REGULAR = ["100644", "100755"];

// One file of a source, { commit, files: Map<path, { mode, bytes }> }. A link or a submodule has no content to package.
export function sourceFile(source, path) {
  const file = source.files.get(path);
  if (!file) throw new Error(`the source has no ${path}`);
  if (!REGULAR.includes(file.mode)) throw new Error(`${path} is a symbolic link or a submodule; a package holds only regular files`);
  return file;
}

// The skills under the roots: Map<name, { dir, files }>, with `files` relative
// to `dir`. A file in a root that belongs to no skill folder is left out.
export function sourceSkills(source, roots = SKILL_ROOTS) {
  const skills = new Map();
  const paths = [...source.files.keys()].sort();
  for (const root of roots) {
    const inside = paths.filter((path) => path.startsWith(`${root}/`));
    // A linked skill folder is one entry, and would otherwise vanish as a loose file.
    for (const path of inside) if (!path.slice(root.length + 1).includes("/")) sourceFile(source, path);
    const names = inside.map((path) => path.slice(root.length + 1).match(/^([^/]+)\/SKILL\.md$/)?.[1]).filter(Boolean);
    if (!names.length) throw new Error(`the source has no skill in ${root}; package an older commit with the tool of that commit`);
    for (const name of names) {
      const dir = `${root}/${name}`;
      if (skills.has(name)) throw new Error(`two skills are named ${name}: ${skills.get(name).dir} and ${dir}`);
      skills.set(name, { dir, files: inside.filter((path) => path.startsWith(`${dir}/`)).map((path) => path.slice(dir.length + 1)) });
    }
  }
  return new Map([...skills].sort(([a], [b]) => (a < b ? -1 : 1)));
}

const MAX_FILES = 1000;
const MAX_BYTES = 50 * 1024 * 1024;
// The main SKILL.md of a skill that OpenBot installs from a GitHub link.
const MAX_INSTRUCTIONS = 128 * 1024;
const MAX_NAME = 80;
const MAX_DESCRIPTION = 1024;
const FOLDER = /^[a-z0-9][a-z0-9-]{0,63}$/;

const COPIES = ["LICENSE", "LICENSE-cursor-team-kit", "LICENSE-thermos", "NOTICE-skills.md"];
const WRITTEN = ["SKILL.md", "NOTICE.md"];
const MAP = "pstack-poteto-mode/references/openbot-tools.md";
const PLAYBOOKS = "pstack-poteto-mode/references/playbook-";
// A skill's license and notice files: a folder named licenses, or a file whose name starts with either word.
const isLicense = (file) => file.split("/").some((part, i, parts) => (i < parts.length - 1 ? part === "licenses" : /^(?:LICENSE|NOTICE)\b/.test(part)));
const untouched = (file) => !file.endsWith(".md") || isLicense(file);
const notPackaged = (skill, file) => skill === "statechart" && file.startsWith("scripts/test/");

// License text keeps every name as its author wrote it. The package's own notice does not.
const isExempt = (path) => path === "pstack/NOTICE-skills.md" || (!path.startsWith("pstack/") && isLicense(path));

// A skill's old name that is right where it stands: plain English, a role of
// the model sheet, or another program's command or folder.
const OLD_NAME_IS_RIGHT = [
  "technical-writing standard",
  "blast-radius writeup",
  "no-comments reviewer",
  "Cursor's built-in /babysit",
  "Cursor's built-in `/babysit`",
  "Cursor's public `/babysit`",
  "Cursor's `/babysit`",
  "~/.minimax/plugins/pstack/skills/poteto-mode/SKILL.md",
];

// pstack-<this> is not a skill: the model sheet and two parts of the Pi extension.
const NOT_A_SKILL = ["models", "wakeup", "agents"];

const kebab = (title) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9 -]/g, "")
    .trim()
    .replaceAll(" ", "-");

// The heading anchors of a Markdown file, as GitHub makes them.
function anchorsOf(text) {
  const seen = new Map();
  const anchors = new Set();
  for (const line of proseLines(text)) {
    const title = line.match(/^#{1,6} +(.+?) *#*$/)?.[1];
    if (title === undefined) continue;
    const slug = title
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_ -]/gu, "")
      .replaceAll(" ", "-");
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    anchors.add(count ? `${slug}-${count}` : slug);
  }
  return anchors;
}

// Every link of a Markdown text, as { url, index }: inline, and the definition
// that a link by reference takes its address from.
function linksOf(text) {
  const inline = /\]\(\s*(?:<([^>\n]*)>|([^\s)]+))/g;
  const definition = /^ {0,3}\[(?!\^)[^\]\n]+\]:\s*(?:<([^>\n]*)>|(\S+))/gm;
  return [inline, definition].flatMap((form) => [...text.matchAll(form)].map((match) => ({ url: match[1] ?? match[2], index: match.index })));
}

// Where OpenBot installs a package file: each skills/pstack-<name>/ becomes a
// folder beside pstack/, which keeps the rest.
function installed(path) {
  const child = path.match(/^skills\/(pstack-[^/]+\/.+)$/)?.[1];
  return child ?? `pstack/${path}`;
}

const lineOf = (text, index) => text.slice(0, index).split("\n").length;

// Every fault of a package, and how much was checked. A package is a Map from
// its path to { mode, bytes }, with git's file modes. `source` is what it was
// built from; its `commit` is null when the package must not name one.
export function packageFaults(pkg, source, roots = SKILL_ROOTS) {
  const faults = [];
  const counts = { skills: 0, files: pkg.size, bytes: 0, links: 0, anchors: 0, mentions: 0, paths: 0, playbooks: 0, principles: 0, agents: 0 };
  const files = new Map([...pkg].map(([path, file]) => [installed(path), file]));
  const folders = new Set([...files.keys()].flatMap((path) => path.split("/").map((_, i, parts) => parts.slice(0, i).join("/"))));
  const exists = (path) => files.has(path) || folders.has(path);
  const skills = new Set([...folders].filter((folder) => folder && !folder.includes("/") && folder !== "pstack"));
  counts.skills = skills.size;

  checkLimits(pkg, faults, counts);
  checkCopies(pkg, source, roots, faults);

  const texts = new Map();
  for (const [path, { bytes }] of files) if (path.endsWith(".md")) texts.set(path, bytes.toString("utf8"));

  if (!texts.has(MAP)) faults.push(`${MAP}: the OpenBot mapping is missing`);
  for (const skill of ["pstack", ...skills]) {
    const text = texts.get(`${skill}/SKILL.md`);
    if (text === undefined) faults.push(`${skill}: no SKILL.md`);
    else checkSkill(skill, text, faults);
  }
  checkNotice(texts.get("pstack/NOTICE.md") ?? "", source, faults);

  const leftovers = oldNames([...skills].map((skill) => skill.slice("pstack-".length)));
  const phrases = new Set(OLD_NAME_IS_RIGHT);
  const notSkills = new Set(NOT_A_SKILL);
  for (const [path, whole] of texts) {
    if (isExempt(path)) continue;
    const owner = path.split("/")[0];
    const at = (match) => `${path}:${lineOf(whole, match.index)}`;

    for (const link of linksOf(whole)) {
      const { url } = link;
      if (/^[a-z][a-z0-9+.-]*:/.test(url)) continue;
      const [file, anchor] = url.split(/#(.*)/s);
      const target = file ? posix.join(posix.dirname(path), file) : path;
      counts.links++;
      if (!exists(target.replace(/\/$/, ""))) faults.push(`${at(link)}: broken link ${url}`);
      else if (anchor && texts.has(target)) {
        counts.anchors++;
        if (!anchorsOf(texts.get(target)).has(anchor)) faults.push(`${at(link)}: broken anchor ${url}`);
      }
    }

    let text = whole;
    for (const phrase of OLD_NAME_IS_RIGHT) {
      if (!text.includes(phrase)) continue;
      phrases.delete(phrase);
      text = text.replaceAll(phrase, " ".repeat(phrase.length));
    }
    for (const [kind, pattern] of leftovers) {
      for (const match of text.matchAll(pattern)) {
        const around = text.slice(Math.max(0, match.index - 25), match.index + match[0].length + 25);
        faults.push(`${at(match)}: ${kind} without pstack-: ${JSON.stringify(around)}`);
      }
    }
    // Not a name: pstack-principle-<title> and pstack-principle-*.
    for (const match of text.matchAll(/(?<![\w/-])\$?pstack-(\w[\w-]*)(?![\w-]|(?<=-)[<*])/g)) {
      if (notSkills.delete(match[1]) || NOT_A_SKILL.includes(match[1])) continue;
      counts.mentions++;
      if (!skills.has(`pstack-${match[1]}`)) faults.push(`${at(match)}: mentions a skill that does not exist: ${match[0]}`);
    }
    for (const match of text.matchAll(/<skills>\/(pstack(?:-[\w-]+)?(?:\/[\w.-]+)*)/g)) {
      counts.paths++;
      if (!exists(match[1].replace(/\.$/, ""))) faults.push(`${at(match)}: broken path ${match[0]}`);
    }
    for (const match of text.matchAll(/`((?:\.\.\/)*(?:pstack-[\w-]+\/|references\/|scripts\/)[\w./-]+)`/g)) {
      counts.paths++;
      // "find `pstack-poteto-mode` in the skill catalog and open `references/x.md` from its directory"
      const elsewhere = text.slice(Math.max(0, match.index - 60), match.index).includes("`pstack-poteto-mode` in the skill catalog and open");
      const bases = [posix.dirname(path), elsewhere ? "pstack-poteto-mode" : owner, "."];
      if (!bases.some((base) => exists(posix.join(base, match[1]).replace(/\/$/, "")))) faults.push(`${at(match)}: broken path ${match[1]}`);
    }
    for (const match of text.matchAll(/playbook-([a-z][a-z-]*[a-z])(?:\.md)?/g)) {
      counts.playbooks++;
      if (!files.has(`${PLAYBOOKS}${match[1]}.md`)) faults.push(`${at(match)}: names a playbook that does not exist: ${match[0]}`);
    }
    // Another runtime's mapping also writes pstack:<name> for a skill.
    for (const match of text.matchAll(/(?<![\w/-])pstack:([a-z][a-z0-9-]*)/g)) {
      counts.agents++;
      if (!files.has(`pstack/agents/${match[1]}.md`) && !skills.has(`pstack-${match[1]}`)) faults.push(`${at(match)}: names an agent that does not exist: ${match[0]}`);
    }
  }
  for (const phrase of phrases) faults.push(`"${phrase}" occurs nowhere; review OLD_NAME_IS_RIGHT in tools/openbot-check.mjs`);
  for (const name of notSkills) faults.push(`pstack-${name} occurs nowhere; review NOT_A_SKILL in tools/openbot-check.mjs`);

  checkTitles(texts.get("pstack-poteto-mode/SKILL.md") ?? "", files, skills, faults, counts);
  for (const [what, count] of Object.entries(counts)) {
    if (!count) faults.push(`checked no ${what}: the package lost them, or a pattern in tools/openbot-check.mjs no longer matches`);
  }
  return { faults, counts };
}

function checkLimits(pkg, faults, counts) {
  for (const [path, { mode, bytes }] of pkg) {
    counts.bytes += bytes.length;
    if (!REGULAR.includes(mode)) faults.push(`${path}: a symbolic link, or not a regular file`);
    const parts = path.split("/");
    const refusedPart = (part) => ["", ".", "..", ".git", "node_modules"].includes(part.toLowerCase());
    if (parts.some(refusedPart) || /^\.env|private.*key|\.(?:zip|tar|tgz|gz|7z|rar)$/i.test(parts.at(-1))) {
      faults.push(`${path}: a name OpenBot refuses`);
    }
  }
  if (pkg.size > MAX_FILES) faults.push(`over the limit: ${pkg.size} files, and OpenBot takes ${MAX_FILES}`);
  const main = pkg.get("SKILL.md")?.bytes.length ?? 0;
  if (main > MAX_INSTRUCTIONS) faults.push(`SKILL.md: ${main} bytes, and OpenBot takes ${MAX_INSTRUCTIONS} from a link`);
  if (counts.bytes > MAX_BYTES) faults.push(`over the limit: ${counts.bytes} bytes, and OpenBot takes ${MAX_BYTES}`);
}

// Every file comes from the source with its mode, none is missing, and only
// the text of the skills and agents differs.
function checkCopies(pkg, source, roots, faults) {
  const expected = new Map(COPIES.map((name) => [name, { from: name, exact: true }]));
  for (const [skill, { dir, files }] of sourceSkills(source, roots)) {
    if (!pkg.has(`skills/pstack-${skill}/SKILL.md`)) faults.push(`pstack-${skill}: the source has this skill, and the package does not`);
    for (const file of files) {
      if (!notPackaged(skill, file)) expected.set(`skills/pstack-${skill}/${file}`, { from: `${dir}/${file}`, exact: untouched(file) });
    }
  }
  for (const path of source.files.keys()) {
    const agent = path.match(new RegExp(`^${PLUGIN}/(agents/[^/]+\\.md)$`))?.[1];
    if (agent) expected.set(agent, { from: path, exact: false });
  }
  for (const [path, { from, exact }] of expected) {
    const file = pkg.get(path);
    const original = source.files.get(from);
    if (!file) faults.push(`${path}: missing from the package`);
    else if (!original) faults.push(`${path}: the source has no ${from}`);
    else {
      if (exact && !file.bytes.equals(original.bytes)) faults.push(`${path}: must be an exact copy of the source`);
      if (file.mode !== original.mode) faults.push(`${path}: mode ${file.mode}, and the source has ${original.mode}`);
    }
  }
  for (const path of WRITTEN) if (!pkg.has(path)) faults.push(`${path}: missing from the package`);
  for (const path of pkg.keys()) if (!expected.has(path) && !WRITTEN.includes(path)) faults.push(`${path}: not a file of the source`);
}

function checkSkill(skill, text, faults) {
  let data;
  try {
    ({ data } = parseFrontmatter(text));
  } catch (err) {
    faults.push(`${skill}: frontmatter is not YAML: ${err.message}`);
  }
  if (data === null) faults.push(`${skill}: no frontmatter`);
  if (data) {
    if (data.name !== skill) faults.push(`${skill}: the frontmatter name is ${JSON.stringify(data.name)}, not the folder's`);
    if (skill.length > MAX_NAME || !FOLDER.test(skill)) faults.push(`${skill}: a skill name OpenBot refuses`);
    const length = typeof data.description === "string" ? data.description.trim().length : 0;
    if (length < 1 || length > MAX_DESCRIPTION) faults.push(`${skill}: the description has ${length} characters, and OpenBot takes 1 to ${MAX_DESCRIPTION}`);
    if ("disable-model-invocation" in data) faults.push(`${skill}: disable-model-invocation keeps the agent from opening a skill the user names`);
    if ("paths" in data) faults.push(`${skill}: paths hides a skill until the bot reads a matching file in its own folder`);
  }
  const links = [...text.matchAll(/\]\(([^)\s#]+)/g)].map((match) => posix.join(skill, match[1]));
  const points = skill === "pstack" ? text.includes(`\`<skills>/${MAP}\``) : links.includes(MAP);
  if (!points) faults.push(`${skill}: does not point to the OpenBot mapping`);
}

function checkNotice(notice, source, faults) {
  const version = source.files.get("VERSION")?.bytes.toString("utf8").trim();
  const expected = [`- Version: ${version}`, ...(source.commit ? [`- Commit: \`${source.commit}\``] : [])];
  const found = notice.split("\n").filter((line) => /^\W*(?:version|commit)\b/i.test(line));
  if (found.join("\n") !== expected.join("\n")) faults.push(`NOTICE.md: the version and commit lines are ${JSON.stringify(found)}, not ${JSON.stringify(expected)}`);
}

// What a skill's name from the plugin looks like where the rename missed it.
function oldNames(names) {
  const any = (list) => (list.length ? [...list].sort((a, b) => b.length - a.length).join("|") : "(?!)");
  const all = any(names);
  const compound = any(names.filter((name) => name.includes("-")));
  const principles = any(names.filter((name) => name.startsWith("principle-")).map((name) => name.slice("principle-".length)));
  return [
    ["command", `(?<![\\w./~>-])[/$](?:${all})(?![\\w/-])`],
    ["mention", `(\`|\\*\\*)(?:${all}|${principles}|principle-<title>|principle-\\*)\\1`],
    ["loose name", `(?<![\\w/$.:<#-])(?:${compound})(?![\\w/-])`],
    ["principle", `(?<![\\w-])(?:${principles})(?= principle\\b)`],
    ["path", `(?:\\.\\./|skills/|\`)(?:${all}|<name>|principle-<title>)/(?=[\\w<.])`],
  ].map(([kind, pattern]) => [kind, new RegExp(pattern, "g")]);
}

// poteto-mode names its playbooks and principles by title, and says how a
// title gives the file or the skill.
function checkTitles(text, files, skills, faults, counts) {
  const playbooks = text.match(/^Investigation, .*\.$/m)?.[0];
  if (!playbooks) faults.push("pstack-poteto-mode: the list of playbooks was not found");
  for (const title of playbooks?.slice(0, -1).split(", ") ?? []) {
    counts.playbooks++;
    if (!files.has(`${PLAYBOOKS}${kebab(title)}.md`)) faults.push(`pstack-poteto-mode: the playbook ${title} has no file`);
  }
  const principles = text.match(/^## Principles\n([\s\S]*?)^## /m)?.[1] ?? "";
  for (const [, title, skill] of principles.matchAll(/^- \*\*(.+?)\*\*(?: \(\*\*([\w-]+)\*\*\))?/gm)) {
    counts.principles++;
    if (!skills.has(skill ?? `pstack-principle-${kebab(title)}`)) faults.push(`pstack-poteto-mode: the principle ${title} has no skill`);
  }
}
