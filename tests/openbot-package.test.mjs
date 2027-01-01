// The package OpenBot installs: what tools/openbot-package.mjs builds from the
// working tree's text, what tools/openbot-check.mjs refuses, and where the
// command agrees to write.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

import { packageFaults, SKILL_ROOTS } from "../tools/openbot-check.mjs";
import { buildPackage, readCommit, writePackage } from "../tools/openbot-package.mjs";
import { scratch } from "./scratch.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const TIMEOUT = 30_000;

// Git here must not read the user's configuration, or the repository a hook runs for.
const gitEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8", maxBuffer: Infinity }).trim();

// A repository whose one commit holds the working tree's text.
let fork;
let base;
let source;
let pkg;

beforeAll(() => {
  fork = mkdtempSync(join(tmpdir(), "pstack-openbot-fork-"));
  for (const path of git(repoRoot, "ls-files", "-z").split("\0").filter(Boolean)) {
    if (!existsSync(join(repoRoot, path))) continue;
    mkdirSync(join(fork, dirname(path)), { recursive: true });
    copyFileSync(join(repoRoot, path), join(fork, path));
  }
  git(fork, "init", "-q");
  git(fork, "add", "-A");
  git(fork, "commit", "-qm", "tree");
  base = git(fork, "rev-parse", "HEAD");
  source = readCommit(fork, "HEAD");
  pkg = buildPackage(source);
}, 60_000);
afterAll(() => rmSync(fork, { recursive: true, force: true }), 60_000);

// The command of the fixture repository, run with the variable a git hook sets.
function run(...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(fork, "tools/openbot-package.mjs"), ...args], {
    cwd: tmpdir(),
    env: { ...gitEnv, GIT_DIR: join(fork, "no-such-repository") },
    encoding: "utf8",
  });
  return { status, stdout, stderr };
}

// The id of a commit that holds one change, with the fixture back at its base.
function committed(change) {
  try {
    change();
    git(fork, "commit", "-qam", "change");
    return git(fork, "rev-parse", "HEAD");
  } finally {
    git(fork, "reset", "-q", "--hard", base);
    git(fork, "clean", "-qfd");
  }
}

// Every entry under a folder, with its type, its mode, and its content. Bun's
// recursive readdir fails on a link that loops, so this goes folder by folder.
function snapshot(dir, entries = {}, inside = "") {
  for (const name of readdirSync(join(dir, inside)).sort()) {
    const path = join(inside, name);
    const stat = lstatSync(join(dir, path));
    if (stat.isSymbolicLink()) entries[path] = `link ${readlinkSync(join(dir, path))}`;
    else entries[path] = stat.isFile() ? `${(stat.mode & 0o777).toString(8)} ${Bun.hash(readFileSync(join(dir, path)))}` : "folder";
    if (stat.isDirectory()) snapshot(dir, entries, path);
  }
  return entries;
}

const text = (file) => file.bytes.toString("utf8");
const file = (content, mode = "100644") => ({ mode, bytes: Buffer.isBuffer(content) ? content : Buffer.from(content) });
const faultsOf = (p, s = source, roots = SKILL_ROOTS) => packageFaults(p, s, roots).faults;

function edit(files, path, from, to) {
  const { mode, bytes } = files.get(path);
  if (!bytes.toString("utf8").includes(from)) throw new Error(`${path} does not hold ${JSON.stringify(from)}; the defect would not be planted`);
  files.set(path, file(bytes.toString("utf8").replace(from, () => to), mode));
}

const append = (files, path, more) => files.set(path, file(`${text(files.get(path))}\n${more}\n`, files.get(path).mode));

const removeFolder = (files, folder) => {
  const gone = [...files.keys()].filter((path) => path.startsWith(`${folder}/`));
  if (!gone.length) throw new Error(`${folder} is not in the package; the defect would not be planted`);
  for (const path of gone) files.delete(path);
};

const ARENA = "skills/pstack-arena/SKILL.md";
const PM = "skills/pstack-poteto-mode";
const PLUGIN_ARENA = "plugins/pstack/skills/arena";
const POINTER = /^On OpenBot, read the \[OpenBot mapping\]\(\.\.\/pstack-poteto-mode\/references\/openbot-tools\.md\).*$/m;

describe("the package of the working tree", () => {
  test("has no faults", () => {
    expect(faultsOf(pkg)).toEqual([]);
  });

  test("names the version and the commit on lines of their own", () => {
    const lines = text(pkg.get("NOTICE.md")).split("\n");
    const version = readFileSync(join(repoRoot, "VERSION"), "utf8").trim();
    expect(lines.filter((line) => /version|commit/i.test(line))).toEqual([`- Version: ${version}`, `- Commit: \`${base}\``]);
  });

  test("differs only in the commit line when the source names no commit", () => {
    const nameless = { ...source, commit: null };
    const without = buildPackage(nameless);
    expect(faultsOf(without, nameless)).toEqual([]);
    const strip = (p) => [...p].map(([path, { mode, bytes }]) => [path, mode, path === "NOTICE.md" ? text({ bytes }).replace(`- Commit: \`${base}\`\n`, "") : bytes]);
    expect(strip(without)).toEqual(strip(pkg));
    expect(text(without.get("NOTICE.md"))).not.toContain("Commit:");
  });

  test("copies scripts, licenses, and modes exactly", () => {
    const originals = {
      [`${PM}/scripts/watch-pr/watch-pr`]: "plugins/pstack/skills/poteto-mode/scripts/watch-pr/watch-pr",
      [`${PM}/scripts/resume.mjs`]: "plugins/pstack/skills/poteto-mode/scripts/resume.mjs",
      "skills/pstack-statechart/scripts/ir.ts": "plugins/pstack/skills/statechart/scripts/ir.ts",
      LICENSE: "LICENSE",
      "LICENSE-cursor-team-kit": "LICENSE-cursor-team-kit",
      "LICENSE-thermos": "LICENSE-thermos",
      "NOTICE-skills.md": "NOTICE-skills.md",
      "skills/pstack-make-bot-ui/references/LICENSE.md": "plugins/pstack/openbot/skills/make-bot-ui/references/LICENSE.md",
    };
    for (const [path, original] of Object.entries(originals)) {
      expect({ path, same: pkg.get(path).bytes.equals(readFileSync(join(fork, original))) }).toEqual({ path, same: true });
    }
    expect(pkg.get(`${PM}/scripts/watch-pr/watch-pr`).mode).toBe("100755");
    const licenses = [...pkg.keys()].filter((path) => path.startsWith(`${PM}/references/licenses/`));
    expect(licenses).not.toEqual([]);
    for (const path of licenses) expect(pkg.get(path).bytes.equals(readFileSync(join(fork, path.replace(PM, "plugins/pstack/skills/poteto-mode"))))).toBe(true);
  });

  // With `paths`, a Claude bot does not know the skill until it reads such a file.
  test.each([
    ["on one line", 'paths: ["**/*.ts"]\n'],
    ["as a list", "paths:\n  - '**/*.ts'\n\n# and\n  - '**/*.tsx'\n"],
    ["as a list that is not indented", "paths:\n- '**/*.ts'\n- '**/*.tsx'\n"],
    ["with the key in double quotes", '"paths": ["**/*.ts"]\n'],
    ["with the key in single quotes", "'paths':\n  - '**/*.ts'\n"],
    ["with a space before the colon", 'paths : ["**/*.ts"]\n'],
    ["in brackets over several lines", 'paths: [\n  "**/*.ts",\n  # note: more\n  "**/*.tsx"\n]\n'],
  ])("leaves out a skill's paths, %s, and keeps the rest", (_, field) => {
    const path = `${PLUGIN_ARENA}/SKILL.md`;
    const body = "\npaths: in the body\n";
    const withText = (more) => ({ ...source, files: new Map(source.files).set(path, file(more(text(source.files.get(path))) + body)) });
    // The field can come before a plain key, before a quoted one, or last.
    const withNote = (skill) => skill.replace(/^(?=---\n\n)/m, () => '"x-note" : kept\n');
    const plain = withText(withNote);
    for (const place of [/^(?=description: )/m, /^(?="x-note" : )/m, /^(?=---\n\n)/m]) {
      const added = withText((skill) => withNote(skill).replace(place, () => field));
      expect(text(added.files.get(path))).not.toBe(text(plain.files.get(path)));
      const built = buildPackage(added);
      expect(text(built.get(ARENA))).toBe(text(buildPackage(plain).get(ARENA)));
      expect(faultsOf(built, added)).toEqual([]);
    }
  });

  test("puts the pointer to the mapping under the title, or first when there is none", () => {
    const lines = (path) => text(pkg.get(path)).split("\n").filter(Boolean);
    const arena = lines(ARENA);
    expect(arena[arena.indexOf("# Arena") + 1]).toMatch(POINTER);
    const bro = lines("skills/pstack-bro/SKILL.md");
    expect(bro[bro.indexOf("---", 1) + 1]).toMatch(POINTER);
  });

  test("keeps another program's command and a role of the model sheet as they are", () => {
    expect(text(pkg.get("skills/pstack-babysit/SKILL.md"))).toContain("Cursor's `/babysit`");
    expect(text(pkg.get("skills/pstack-setup-pstack/SKILL.md"))).toMatch(/^no-comments reviewer: /m);
  });

  test("sends a question about pstack to files of this fork, not of the original", () => {
    const help = [...pkg].filter(([path]) => path.startsWith("skills/pstack-poteto-help/")).map(([, entry]) => text(entry)).join("\n");
    expect(help).not.toContain("michael-denyer");
    const paths = [...help.matchAll(/https:\/\/github\.com\/Electivus\/pstack-claude\/blob\/main\/([^#`)\s]+)/g)].map(([, path]) => path);
    expect(paths).toContain("README.md");
    expect(paths.filter((path) => !existsSync(join(fork, path)))).toEqual([]);
    // The rule it gives for a file's public copy holds for every skill here.
    const [, folder] = help.match(/public copy: `https:\/\/github\.com\/Electivus\/pstack-claude\/blob\/main\/(\S+\/)` followed by the skill's folder/);
    const copies = [...pkg.keys()].filter((path) => path.startsWith("skills/")).map((path) => folder + path.slice("skills/".length));
    expect(copies.filter((path) => !existsSync(join(fork, path)))).toEqual([]);
  });

  test("has links that work before it is installed too, where a reader opens them on GitHub", () => {
    const folders = new Set([...pkg.keys()].flatMap((path) => path.split("/").map((_, i, parts) => parts.slice(0, i).join("/"))));
    const broken = [...pkg.keys()]
      .filter((path) => path.endsWith(".md"))
      .flatMap((path) =>
        [...text(pkg.get(path)).matchAll(/\]\(([^)\s#]+)[^)]*\)/g)]
          .filter(([, url]) => !/^[a-z]+:/.test(url))
          .map(([, url]) => posix.join(posix.dirname(path), url).replace(/\/$/, ""))
          .filter((target) => !pkg.has(target) && !folders.has(target))
          .map((target) => `${path}: ${target}`),
      );
    expect(broken).toEqual([]);
  });

  test("lists every skill in the main one", () => {
    const listed = [...text(pkg.get("SKILL.md")).matchAll(/^- `\$(.+?)`: \S/gm)].map(([, command]) => command);
    const skills = [...pkg.keys()].map((path) => path.match(/^skills\/([^/]+)\/SKILL\.md$/)?.[1]).filter(Boolean);
    expect(listed.sort()).toEqual(skills.sort());
  });
});

// setup-pstack drops a line of the sheet that it takes for a retired role.
// Without the Orca lines, Claude Code's check of Orca worker starts is off.
describe("the lines of the sheet that only Claude Code reads", () => {
  const read = (path) => readFileSync(join(repoRoot, "plugins/pstack/skills", path), "utf8");
  const lines = ["session hook", ...new Set([...read("setup-pstack/scripts/check-seats.mjs").matchAll(/"([a-z0-9]+ [a-z]+):"/g)].map(([, name]) => name))];
  const missing = (paragraph) => lines.filter((name) => !paragraph.includes(`\`${name}\``));
  const steps = read("setup-pstack/references/runtimes.md").match(/^## OpenBot\n([^]*?)^## /m)[1];
  const step = (number) => steps.match(new RegExp(`^- \\*\\*Step ${number} .*$`, "m"))[0];

  test("are the ones the scripts name", () => {
    expect(lines.sort()).toEqual(["orca seats", "orca workers", "session hook", "t3 seats"]);
  });

  test("survive a change that a bot makes to the user's sheet", () => {
    expect(missing(step(2).match(/[^.]*are not retired roles, so do not drop them[^.]*\./)[0])).toEqual([]);
    expect(missing(step(6).match(/^.*?In the user's sheet, copy each of them unchanged/)[0])).toEqual([]);
  });

  test("have no effect on a bot, as the mapping says", () => {
    const paragraph = read("poteto-mode/references/openbot-tools.md").match(/^.* lines of a sheet have no effect here\..*$/m)[0];
    expect(missing(paragraph)).toEqual([]);
    expect(paragraph).toContain("start an agent through Orca only when the user asks for it");
  });
});

describe("a second skill root", () => {
  const ROOT = "plugins/pstack/for-one-app/skills";
  const roots = [...SKILL_ROOTS, ROOT];
  const withFiles = (files) => ({ ...source, files: new Map([...source.files, ...Object.entries(files).map(([path, content]) => [`${ROOT}/${path}`, file(content)])]) });
  const SKILL = "---\nname: only-here\ndescription: Use for /only-here.\n---\n\n# Only here\n\nRun **how** first, then read [its steps](../../../skills/how/SKILL.md) and [more](references/more.md).\n";

  test("adds its skills, whose links reach the skills of the first root", () => {
    const added = withFiles({ "only-here/SKILL.md": SKILL, "only-here/references/more.md": "See [the start](../SKILL.md#only-here) and [arena](../../../../skills/arena/SKILL.md).\n", LICENSE: "beside the skills\n" });
    const built = buildPackage(added, roots);
    expect(faultsOf(built, added, roots)).toEqual([]);
    const skill = text(built.get("skills/pstack-only-here/SKILL.md"));
    expect(skill).toContain("name: pstack-only-here\ndescription: Use for $pstack-only-here.");
    expect(skill).toContain("Run **pstack-how** first, then read [its steps](../pstack-how/SKILL.md) and [more](references/more.md).");
    expect(text(built.get("skills/pstack-only-here/references/more.md"))).toContain("[the start](../SKILL.md#only-here) and [arena](../../pstack-arena/SKILL.md)");
    expect(text(built.get("SKILL.md"))).toContain("- `$pstack-only-here`: Use for $pstack-only-here.");
    expect([...built.keys()].filter((path) => !pkg.has(path))).toEqual(["skills/pstack-only-here/SKILL.md", "skills/pstack-only-here/references/more.md"]);
  });

  test("copies a skill's license and notice byte by byte, whatever names they hold", () => {
    const license = "Copyright technical-writing, /how, **arena**\n";
    const names = ["references/LICENSE.md", "references/licenses/other.md", "NOTICE.md"];
    const added = withFiles({ "only-here/SKILL.md": SKILL.replace(" and [more](references/more.md)", ""), ...Object.fromEntries(names.map((name) => [`only-here/${name}`, license])) });
    const built = buildPackage(added, roots);
    expect(names.map((name) => text(built.get(`skills/pstack-only-here/${name}`)))).toEqual(names.map(() => license));
    expect(faultsOf(built, added, roots)).toEqual([]);
    for (const name of names) {
      const emptied = new Map(built).set(`skills/pstack-only-here/${name}`, file(""));
      expect(faultsOf(emptied, added, roots)).toEqual([`skills/pstack-only-here/${name}: must be an exact copy of the source`]);
    }
  });

  test("fails on a name that the first root has", () => {
    expect(() => buildPackage(withFiles({ "how/SKILL.md": SKILL }), roots)).toThrow(`two skills are named how: plugins/pstack/skills/how and ${ROOT}/how`);
  });

  test("fails when it holds no skill", () => {
    expect(() => buildPackage(withFiles({ LICENSE: "alone\n" }), roots)).toThrow(`no skill in ${ROOT}`);
  });
});

describe("the builder stops", () => {
  const changed = (path, change) => ({ ...source, files: new Map([...source.files, [path, file(change(text(source.files.get(path))))]]) });

  test("when a text it edits by hand is there twice", () => {
    const twice = changed("plugins/pstack/agents/poteto-agent.md", (agent) => agent + agent);
    expect(() => buildPackage(twice)).toThrow(/agents\/poteto-agent\.md: .* review EDITS/);
  });

  test("when a text it edits everywhere is there once more", () => {
    const more = changed("plugins/pstack/skills/poteto-help/SKILL.md", (help) => `${help}\nhttps://github.com/michael-denyer/pstack-claude/issues\n`);
    expect(() => buildPackage(more)).toThrow(/poteto-help\/SKILL\.md: .* review EDITS/);
  });

  test("when a phrase it protects is gone", () => {
    const gone = changed("plugins/pstack/skills/technical-writing/SKILL.md", (skill) => skill.replace("technical-writing standard", "standard"));
    expect(() => buildPackage(gone)).toThrow(/"technical-writing standard" .* review PROTECTED/);
  });

  test("on a symbolic link and on a submodule in a skill", () => {
    for (const mode of ["120000", "160000"]) {
      const linked = { ...source, files: new Map([...source.files, [`${PLUGIN_ARENA}/other`, file("../how", mode)]]) };
      expect(() => buildPackage(linked)).toThrow(`${PLUGIN_ARENA}/other is a symbolic link or a submodule`);
    }
    const folder = { ...source, files: new Map([...source.files, ["plugins/pstack/skills/other", file("how", "120000")]]) };
    expect(() => buildPackage(folder)).toThrow("plugins/pstack/skills/other is a symbolic link or a submodule");
  });
});

// Each defect names the fault it must raise first. The other patterns are the
// faults that follow from it; any fault outside the list fails the test.
const both = (files, commit, path, content, mode) => {
  files.set(`skills/pstack-arena/${path}`, file(content, mode));
  commit.files.set(`${PLUGIN_ARENA}/${path}`, file(content, mode));
};
const describeAs = (value) => (files) => edit(files, ARENA, text(files.get(ARENA)).match(/^description: .*$/m)[0], `description: ${value}`);
const DEFECTS = [
  ["a broken relative link", (p) => edit(p, ARENA, "../pstack-poteto-mode/references/codex-tools.md", "../pstack-poteto-mode/references/nothing.md"), /broken link .*nothing\.md/],
  ["a link without the prefix", (p) => edit(p, ARENA, "../pstack-poteto-mode/references/codex-tools.md", "../poteto-mode/references/codex-tools.md"), /broken link \.\.\/poteto-mode/, /path without pstack-/],
  ["a link by reference to a file that is not there", (p) => append(p, ARENA, "[x][a]\n\n[a]: ausente.md"), /broken link ausente\.md/],
  ["a link by reference in angle brackets", (p) => append(p, ARENA, "[a]\n\n   [a]: <not there.md> 'title'"), /broken link not there\.md/],
  ["a link whose title has single quotes", (p) => append(p, ARENA, "[x](ausente.md 'title')"), /broken link ausente\.md/],
  ["an anchor with a second #", (p) => append(p, ARENA, "[x](#models#x)"), /broken anchor #models#x/],
  ["an anchor with a second # in another file", (p) => append(p, ARENA, "[x][a]\n\n[a]: ../pstack-poteto-mode/SKILL.md#models#x"), /broken anchor \S+#models#x/],
  ["a broken anchor", (p) => edit(p, ARENA, "](#models)", "](#modelos)"), /broken anchor #modelos/],
  ["a bold mention without the prefix", (p) => edit(p, ARENA, "**pstack-poteto-mode**", "**poteto-mode**"), /mention without pstack-/, /loose name without pstack-/],
  ["a principle without the prefix", (p) => edit(p, ARENA, "**pstack-principle-prove-it-works**", "**prove-it-works**"), /mention without pstack-/],
  ["a principle named in plain text", (p) => edit(p, ARENA, "**pstack-principle-prove-it-works** principle", "prove-it-works principle"), /principle without pstack-/],
  ["an old command", (p) => edit(p, ARENA, "$pstack-arena", "/arena"), /command without pstack-/],
  ["a loose name", (p) => edit(p, `${PM}/references/playbook-bug-fix.md`, "pstack-poteto-mode's", "poteto-mode's"), /loose name without pstack-/],
  ["a mention of a skill that does not exist", (p) => edit(p, ARENA, "$pstack-arena", "$pstack-arenas"), /a skill that does not exist: \$pstack-arenas/],
  ["a mention with a name of one letter", (p) => append(p, ARENA, "Use `$pstack-x`."), /a skill that does not exist: \$pstack-x$/],
  ["a mention whose name ends in a hyphen", (p) => append(p, ARENA, "Use `$pstack-arena-`."), /a skill that does not exist: \$pstack-arena-$/],
  ["a cited skill that is gone", (p) => removeFolder(p, "skills/pstack-swarm"), /pstack-swarm: the source has this skill/, /does not exist: \S*pstack-swarm/, /pstack-swarm\/\S+: missing/, /broken link .*pstack-swarm/],
  ["a playbook that is gone", (p) => p.delete(`${PM}/references/playbook-prototype.md`), /the playbook Prototype has no file/, /playbook-prototype/],
  ["a principle that is gone", (p) => removeFolder(p, "skills/pstack-principle-attack-the-premise"), /the principle Attack the Premise\. has no skill/, /pstack-principle-attack-the-premise/],
  ["a broken script path", (p) => edit(p, "skills/pstack-reflect/SKILL.md", "<skills>/pstack-reflect/scripts/index-transcript.mjs", "<skills>/pstack-reflect/scripts/x.mjs"), /broken path <skills>\/pstack-reflect\/scripts\/x\.mjs/],
  ["a broken path in a skill's own folder", (p) => edit(p, `${PM}/SKILL.md`, "[`references/pi-tools.md`]", "[`references/nothing.md`]"), /broken path references\/nothing\.md/],
  ["an agent that is gone", (p) => p.delete("agents/thermo-nuclear-review-subagent.md"), /an agent that does not exist: pstack:thermo-nuclear-review-subagent/, /agents\/thermo-nuclear-review-subagent\.md: missing/],
  ["an altered script", (p) => p.set(`${PM}/scripts/resume.mjs`, file("x")), /resume\.mjs: must be an exact copy/],
  ["an altered license", (p) => edit(p, "LICENSE", "MIT", "ISC"), /LICENSE: must be an exact copy/],
  ["an emptied license of one skill", (p) => p.set("skills/pstack-make-bot-ui/references/LICENSE.md", file("")), /pstack-make-bot-ui\/references\/LICENSE\.md: must be an exact copy/],
  ["a license that is gone", (p) => p.delete("LICENSE-thermos"), /LICENSE-thermos: missing/, /broken link LICENSE-thermos/],
  ["a notice that is gone", (p) => p.delete("NOTICE.md"), /^NOTICE\.md: missing/, /broken link NOTICE\.md/, /version and commit lines/],
  ["a file the source does not have", (p) => p.set("skills/pstack-arena/more.txt", file("x")), /more\.txt: not a file of the source/],
  ["a skill with no pointer to the mapping", (p) => edit(p, ARENA, text(p.get(ARENA)).match(POINTER)[0], ""), /pstack-arena: does not point to the OpenBot mapping/],
  ["a main skill with no pointer to the mapping", (p) => edit(p, "SKILL.md", "`<skills>/pstack-poteto-mode/references/openbot-tools.md`", "the mapping"), /^pstack: does not point to the OpenBot mapping/],
  ["the mapping gone", (p) => p.delete(`${PM}/references/openbot-tools.md`), /openbot-tools\.md: the OpenBot mapping is missing/, /openbot-tools\.md/],
  ["a wrong name in the frontmatter", (p) => edit(p, ARENA, "name: pstack-arena", "name: arena"), /pstack-arena: the frontmatter name is "arena"/],
  ["frontmatter that is not YAML", (p) => edit(p, ARENA, "name: pstack-arena", "name: [pstack-arena"), /pstack-arena: frontmatter is not YAML/],
  ["no frontmatter", (p) => edit(p, ARENA, "---\n", ""), /pstack-arena: no frontmatter/],
  ["disable-model-invocation", (p) => edit(p, ARENA, "name: pstack-arena", "name: pstack-arena\ndisable-model-invocation: true"), /pstack-arena: disable-model-invocation/],
  ["paths", (p) => edit(p, ARENA, "name: pstack-arena", "name: pstack-arena\n\"paths\": ['**/*.ts']"), /pstack-arena: paths hides a skill/],
  ["a description over the limit", describeAs("x".repeat(1025)), /the description has 1025 characters/],
  ["an empty description", describeAs('""'), /the description has 0 characters/],
  ["a description of spaces", describeAs('"   "'), /the description has 0 characters/],
  ["a skill folder that OpenBot refuses", (p, s) => { both(p, s, "x", "x"); for (const [files, dir] of [[p, "skills/pstack-Up_per"], [s.files, "plugins/pstack/skills/Up_per"]]) files.set(`${dir}/SKILL.md`, file(text(p.get(ARENA)).replace("name: pstack-arena", "name: pstack-Up_per"))); }, /pstack-Up_per: a skill name OpenBot refuses/],
  ["a symbolic link", (p, s) => both(p, s, "x", "SKILL.md", "120000"), /pstack-arena\/x: a symbolic link/],
  ["too many files", (p, s) => { for (let i = p.size; i <= 1000; i++) both(p, s, `${i}.txt`, "x"); }, /over the limit: 1001 files/],
  ["too many bytes", (p, s) => both(p, s, "x.bin", Buffer.alloc(50 * 1024 * 1024)), /over the limit: \d+ bytes/],
  ["a main skill too long for a link", (p) => p.set("SKILL.md", file(`${text(p.get("SKILL.md"))}${"x".repeat(128 * 1024)}`)), /^SKILL\.md: \d+ bytes, and OpenBot takes 131072 from a link/],
  ["a lost exec bit", (p) => (p.get(`${PM}/scripts/watch-pr/watch-pr`).mode = "100644"), /watch-pr: mode 100644, and the source has 100755/],
  ["a wrong version in the notice", (p) => edit(p, "NOTICE.md", "- Version: ", "- Version: 9"), /version and commit lines/],
  ["a wrong commit in the notice", (p) => edit(p, "NOTICE.md", "- Commit: `", "- Commit: `0"), /version and commit lines/],
  ["a version line in another format", (p) => edit(p, "NOTICE.md", "- Version: ", "- **Version:** "), /version and commit lines/],
  ["a commit line in another format", (p) => edit(p, "NOTICE.md", "- Commit:", "  - Commit:"), /version and commit lines/],
  ["no commit line for a source that has one", (p) => edit(p, "NOTICE.md", `- Commit: \`${base}\`\n`, ""), /version and commit lines/],
  ["a commit line for a source that has none", (p, s) => (s.commit = null), /version and commit lines/],
  ["another program's command renamed", (p) => { const path = "skills/pstack-babysit/SKILL.md"; edit(p, path, "Cursor's `/babysit`", "Cursor's `$pstack-babysit`"); }, /"Cursor's `\/babysit`" occurs nowhere/],
  ["a list the checker no longer finds", (p) => edit(p, `${PM}/SKILL.md`, "## Principles", "## Rules"), /checked no principles/, /principles/],
  ...[".env", ".env.local", "my-Private.Key", "private_key.pem", "a.zip", "a.tar", "a.tgz", "a.tar.gz", "a.7z", "a.RAR", ".git/config", "node_modules/x.js", "./x", "../pstack-arena/x", "a//x"].map((name) => [
    `the refused name ${name}`,
    (p, s) => both(p, s, name, "x"),
    /: a name OpenBot refuses/,
  ]),
];

describe("the checker refuses", () => {
  test.each(DEFECTS)("%s", (_, plant, ...patterns) => {
    const files = new Map([...pkg].map(([path, entry]) => [path, { ...entry }]));
    const commit = { ...source, files: new Map(source.files) };
    plant(files, commit);
    const faults = faultsOf(files, commit);
    expect(faults.filter((fault) => patterns[0].test(fault))).not.toEqual([]);
    expect(faults.filter((fault) => !patterns.some((pattern) => pattern.test(fault)))).toEqual([]);
  });

  test("nothing in a sound link by reference, a footnote, or a placeholder", () => {
    const files = new Map(pkg);
    append(files, ARENA, "[x][a], [b], and a note[^1].\n\n[a]: ../pstack-how/SKILL.md 'How'\n[b]: <#models>\n[^1]: Text of the note, on `pstack-principle-<title>` and `pstack-principle-*`.");
    expect(faultsOf(files)).toEqual([]);
  });

  test("nothing at the limits themselves", () => {
    const files = new Map(pkg);
    const commit = { ...source, files: new Map(source.files) };
    describeAs("x".repeat(1024))(files);
    for (let i = files.size; i < 999; i++) both(files, commit, `${i}.txt`, "x");
    const size = [...files.values()].reduce((sum, { bytes }) => sum + bytes.length, 0);
    both(files, commit, "x.bin", Buffer.alloc(50 * 1024 * 1024 - size));
    const { faults, counts } = packageFaults(files, commit);
    expect({ faults, files: counts.files, bytes: counts.bytes }).toEqual({ faults: [], files: 1000, bytes: 50 * 1024 * 1024 });
  });
});

describe("the command", () => {
  test("writes the same folder twice, and says what it holds", () => {
    const dir = scratch("pstack-openbot-");
    const first = run("--out", join(dir, "a"));
    expect(first).toMatchObject({ status: 0, stderr: "" });
    expect(first.stdout).toContain(`commit ${base}`);
    expect(first.stdout).toContain(`${pkg.size} files`);
    expect(run("--out", join(dir, "b")).status).toBe(0);
    expect(snapshot(join(dir, "b"))).toEqual(snapshot(join(dir, "a")));
    expect(Object.values(snapshot(join(dir, "a"))).filter((entry) => entry !== "folder")).toHaveLength(pkg.size);
    // What was checked is what was written, with the seal as the last line of the notice.
    const written = [...pkg.keys()].map((path) => [path, readFileSync(join(dir, "a", path), "utf8")]);
    const notice = text(pkg.get("NOTICE.md"));
    expect(written.filter(([path, content]) => content !== text(pkg.get(path)))).toEqual([["NOTICE.md", expect.stringMatching(/\nSeal: `[0-9a-f]{64}`\. .*\n$/)]]);
    expect(readFileSync(join(dir, "a/NOTICE.md"), "utf8")).toStartWith(notice);
    expect(snapshot(join(dir, "a"))[`${PM}/scripts/watch-pr/watch-pr`]).toStartWith("755 ");
    expect(readdirSync(dir).sort()).toEqual(["a", "b"]);
  }, TIMEOUT);

  test("packages the commit, and warns about what is not in it", () => {
    const dir = scratch("pstack-openbot-");
    const loose = join(fork, PLUGIN_ARENA, "loose.md");
    const skill = join(fork, PLUGIN_ARENA, "SKILL.md");
    const packaged = () => {
      const { status, stderr } = run("--out", join(dir, "out"));
      expect(status).toBe(0);
      expect(existsSync(join(dir, "out/skills/pstack-arena/loose.md"))).toBe(false);
      expect(readFileSync(join(dir, "out", ARENA), "utf8")).toBe(text(pkg.get(ARENA)));
      return stderr.trim().split("\n");
    };
    try {
      writeFileSync(loose, "loose\n");
      expect(packaged()).toEqual([expect.stringMatching(/^WARN: .*loose\.md$/)]);
      rmSync(loose);
      writeFileSync(skill, `${readFileSync(skill, "utf8")}\nuncommitted\n`);
      expect(packaged()).toEqual([expect.stringMatching(/^WARN: .*arena\/SKILL\.md$/)]);
    } finally {
      rmSync(loose, { force: true });
      git(fork, "checkout", "-q", "--", ".");
    }
  }, TIMEOUT);

  test("replaces an earlier package, and leaves none of its old files", () => {
    const out = join(scratch("pstack-openbot-"), "out");
    expect(run("--out", out).status).toBe(0);
    const clean = snapshot(out);
    rmSync(out, { recursive: true });
    const older = new Map([...pkg, ["skills/pstack-gone/SKILL.md", file("from an older version\n")]]);
    writePackage(older, out);
    expect(existsSync(join(out, "skills/pstack-gone/SKILL.md"))).toBe(true);
    expect(run("--out", out)).toMatchObject({ status: 0, stderr: "" });
    expect(snapshot(out)).toEqual(clean);
  }, TIMEOUT);

  test("writes into an empty folder, and makes the folders above a new one", () => {
    const dir = scratch("pstack-openbot-");
    mkdirSync(join(dir, "empty"));
    for (const out of ["empty", "new/deep"]) {
      expect(run("--out", join(dir, out))).toMatchObject({ status: 0, stderr: "" });
      expect(existsSync(join(dir, out, "SKILL.md"))).toBe(true);
    }
    expect(readdirSync(join(dir, "new"))).toEqual(["deep"]);
  }, TIMEOUT);

  test("keeps the old package when it cannot build or check the new one", () => {
    const dir = scratch("pstack-openbot-");
    const out = join(dir, "out");
    expect(run("--out", out).status).toBe(0);
    const before = snapshot(dir);
    const agent = join(fork, "plugins/pstack/agents/poteto-agent.md");
    const stale = committed(() => writeFileSync(agent, readFileSync(agent, "utf8").replace("With no path,", "Without a path,")));
    const linked = committed(() => writeFileSync(join(fork, PLUGIN_ARENA, "SKILL.md"), `${readFileSync(join(fork, PLUGIN_ARENA, "SKILL.md"), "utf8")}\n[x](nothing.md)\n`));
    const submodule = committed(() => {
      mkdirSync(join(fork, PLUGIN_ARENA, "other"));
      git(fork, "update-index", "--add", "--cacheinfo", `160000,${base},${PLUGIN_ARENA}/other`);
    });
    for (const [commit, message] of [
      [stale, /plugins\/pstack\/agents\/poteto-agent\.md: .* EDITS/],
      [linked, /FAIL: pstack-arena\/SKILL\.md:\d+: broken link nothing\.md\n/],
      [submodule, /arena\/other is a symbolic link or a submodule/],
      ["no-such-ref", /cannot read the commit no-such-ref/],
    ]) {
      const { status, stdout, stderr } = run("--out", out, "--commit", commit);
      expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
      expect(stderr).toMatch(message);
      expect(snapshot(dir)).toEqual(before);
    }
  }, TIMEOUT);

  test("prints its usage on arguments it does not know", () => {
    for (const args of [[], ["--out"], ["--out", ""], ["--commit", "HEAD"], ["--out", "x", "--force"], ["--out", "x", "y"]]) {
      const { status, stdout, stderr } = run(...args);
      expect({ args, status, stdout }).toEqual({ args, status: 2, stdout: "" });
      expect(stderr).toContain("usage: bun tools/openbot-package.mjs --out <folder>");
    }
  }, TIMEOUT);
});

describe("--out is refused, and nothing changes, for", () => {
  const install = (dir) => writePackage(pkg, dir);
  const NOT_WRITTEN = "is not empty, and does not hold exactly what this command wrote";
  const BOT = "is where a bot keeps its installed skills";

  // Each case prepares a folder and returns the path to pass.
  test.each([
    ["a folder with something else in it", (dir) => { mkdirSync(join(dir, "out")); writeFileSync(join(dir, "out/README.md"), "mine\n"); return "out"; }, NOT_WRITTEN],
    ["another skill", (dir) => { mkdirSync(join(dir, "out")); writeFileSync(join(dir, "out/SKILL.md"), "---\nname: other\n---\n"); writeFileSync(join(dir, "out/NOTICE.md"), "- Version: 1.0.0\n"); return "out"; }, NOT_WRITTEN],
    ["a pstack whose notice names no version", (dir) => { mkdirSync(join(dir, "out")); writeFileSync(join(dir, "out/SKILL.md"), "---\nname: pstack\n---\n"); return "out"; }, NOT_WRITTEN],
    ["a pstack that somebody else made", (dir) => { mkdirSync(join(dir, "out")); writeFileSync(join(dir, "out/SKILL.md"), "---\nname: pstack\n---\n"); writeFileSync(join(dir, "out/NOTICE.md"), "- Version: draft\n"); writeFileSync(join(dir, "out/mine"), "mine\n"); return "out"; }, NOT_WRITTEN],
    ["a package with one more file", (dir) => { install(join(dir, "out")); writeFileSync(join(dir, "out/skills/pstack-arena/mine"), ""); return "out"; }, NOT_WRITTEN],
    ["a package with one more folder", (dir) => { install(join(dir, "out")); mkdirSync(join(dir, "out/mine")); return "out"; }, NOT_WRITTEN],
    ["a package with one more link", (dir) => { install(join(dir, "out")); symlinkSync("SKILL.md", join(dir, "out/mine")); return "out"; }, NOT_WRITTEN],
    ["a package with a link to itself", (dir) => { install(join(dir, "out")); symlinkSync("mine", join(dir, "out/mine")); return "out"; }, NOT_WRITTEN],
    ["a package with a link to its own folder", (dir) => { install(join(dir, "out")); symlinkSync("..", join(dir, "out/skills/mine")); return "out"; }, NOT_WRITTEN],
    ["a work folder with a link to itself", (dir) => { mkdirSync(join(dir, ".out.openbot-package")); writeFileSync(join(dir, ".out.openbot-package/plan.json"), ""); symlinkSync("mine", join(dir, ".out.openbot-package/mine")); return "out"; }, "/mine is in the way, and this command did not write it"],
    ["a package with an edited file", (dir) => { install(join(dir, "out")); appendFileSync(join(dir, "out", ARENA), "mine\n"); return "out"; }, NOT_WRITTEN],
    ["a package with an edited notice", (dir) => { install(join(dir, "out")); writeFileSync(join(dir, "out/NOTICE.md"), readFileSync(join(dir, "out/NOTICE.md"), "utf8").replace("# Notice", "# Notice\n\nmine")); return "out"; }, NOT_WRITTEN],
    ["a package with a renamed file", (dir) => { install(join(dir, "out")); renameSync(join(dir, "out", ARENA), join(dir, "out/skills/pstack-arena/mine.md")); return "out"; }, NOT_WRITTEN],
    ["a file", (dir) => { writeFileSync(join(dir, "out"), "mine\n"); return "out"; }, "is a file"],
    ["a symbolic link to a package", (dir) => { install(join(dir, "real")); symlinkSync("real", join(dir, "out")); return "out"; }, "is a symbolic link"],
    ["a symbolic link to nothing", (dir) => { symlinkSync("nothing", join(dir, "out")); return "out"; }, "is a symbolic link"],
    ["an installed pstack", (dir) => { install(join(dir, "bot/.agents/skills/pstack")); return "bot/.agents/skills/pstack"; }, BOT],
    ["a new folder among a bot's skills", (dir) => { mkdirSync(join(dir, "bot/.claude/skills"), { recursive: true }); return "bot/.claude/skills/new/deep"; }, BOT],
    ["a bot's skills folder itself, in another case", (dir) => { mkdirSync(join(dir, "bot/.agents/skills"), { recursive: true }); return "bot/.Agents/Skills"; }, BOT],
    ["a bot's skills through a linked parent", (dir) => { mkdirSync(join(dir, "bot/.agents/skills"), { recursive: true }); symlinkSync("bot/.agents/skills", join(dir, "link")); return "link/pstack"; }, BOT],
    // The package has a skills/ folder of its own, which would land in .agents/skills.
    ["the folder above a bot's skills", () => "bot/.agents", BOT],
    ["a folder that contains a bot's skills", (dir) => { install(join(dir, "bot")); mkdirSync(join(dir, "bot/.agents/skills/mine"), { recursive: true }); return "bot"; }, NOT_WRITTEN],
  ])("%s", (_, prepare, message) => {
    const dir = scratch("pstack-openbot-");
    const out = join(dir, prepare(dir));
    const before = snapshot(dir);
    const { status, stdout, stderr } = run("--out", out);
    expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
    expect(stderr).toContain(message);
    expect(snapshot(dir)).toEqual(before);
  }, TIMEOUT);

  test("a folder inside this repository, in any case", () => {
    for (const out of [join(fork, "out"), join(dirname(fork), fork.slice(dirname(fork).length + 1).toUpperCase(), "plugins/out")]) {
      const { status, stderr } = run("--out", out);
      expect(status).toBe(1);
      expect(stderr).toContain("is inside this repository");
      expect(existsSync(out)).toBe(false);
    }
    expect(git(fork, "status", "--porcelain")).toBe("");
  }, TIMEOUT);
});

// Kills a run of the command's own code just before it writes the file at `path`.
function kill(target, path) {
  const script = `
    const { buildPackage, readCommit, writePackage } = await import(${JSON.stringify(join(fork, "tools/openbot-package.mjs"))});
    const pkg = buildPackage(readCommit(${JSON.stringify(fork)}, "HEAD"));
    const { bytes, mode } = pkg.get(${JSON.stringify(path)});
    // writePackage first asks for a file's mode when its turn to be written comes.
    pkg.set(${JSON.stringify(path)}, { bytes, get mode() { process.kill(process.pid, "SIGKILL"); return mode; } });
    writePackage(pkg, ${JSON.stringify(target)});`;
  const { signal, status, stderr } = spawnSync(process.execPath, ["-e", script], { env: gitEnv, encoding: "utf8" });
  if (process.platform === "win32") expect(status).not.toBe(0);
  else expect({ signal, stderr }).toEqual({ signal: "SIGKILL", stderr: "" });
}

describe("after an interrupted run", () => {
  const WORK = ".out.openbot-package";
  const older = () => new Map([...pkg, ["skills/pstack-arena/older.md", file("older\n")]]);
  const stopWhileWriting = (dir) => {
    writePackage(older(), join(dir, "out"));
    kill(join(dir, "out"), `${PM}/SKILL.md`);
  };
  const stopBetweenRenames = (dir) => {
    stopWhileWriting(dir);
    rmSync(join(dir, WORK, "new"), { recursive: true });
    writePackage(pkg, join(dir, "whole"));
    renameSync(join(dir, "whole"), join(dir, WORK, "new"));
    renameSync(join(dir, "out"), join(dir, WORK, "old"));
  };
  const stopAfterSwap = (dir) => {
    stopBetweenRenames(dir);
    renameSync(join(dir, WORK, "new"), join(dir, "out"));
  };

  test.each([
    ["while writing", stopWhileWriting],
    ["in the middle of a file", (dir) => { stopWhileWriting(dir); writeFileSync(join(dir, WORK, JSON.parse(readFileSync(join(dir, WORK, "plan.json"), "utf8")).files[`${PM}/SKILL.md`]), "---\nname: ps"); }],
    ["in the middle of the plan", (dir) => { stopWhileWriting(dir); rmSync(join(dir, WORK), { recursive: true }); mkdirSync(join(dir, WORK)); writeFileSync(join(dir, WORK, "plan.json"), '{"tool":"tools/openbot-package.mjs","files":{"SKILL.md":"12'); }],
    ["between the renames", stopBetweenRenames],
    ["after the swap", stopAfterSwap],
  ])("%s, a run that fails touches nothing, and the next good one finishes", (_, interrupt) => {
    const dir = scratch("pstack-openbot-");
    interrupt(dir);
    const before = snapshot(dir);
    expect(before).toHaveProperty([`${WORK}/plan.json`]);
    expect(run("--out", join(dir, "out"), "--commit", "no-such-ref").status).toBe(1);
    expect(snapshot(dir)).toEqual(before);
    expect(run("--out", join(dir, "out"))).toMatchObject({ status: 0, stderr: "" });
    expect(readdirSync(dir)).toEqual(["out"]);
    expect(Object.values(snapshot(join(dir, "out"))).filter((entry) => entry !== "folder")).toHaveLength(pkg.size);
  }, TIMEOUT);

  // Each case leaves something in the work folder that the command did not.
  const notes = (path) => (dir) => {
    mkdirSync(join(dir, WORK, dirname(path)), { recursive: true });
    writeFileSync(join(dir, WORK, path), "");
  };
  test.each([
    ["notes in a folder of that name", notes("notes.md")],
    ["notes in its new", notes("new/notes")],
    ["notes in its old", notes("old/notes")],
    ["an empty new", (dir) => mkdirSync(join(dir, WORK, "new"), { recursive: true })],
    ["a plan that is not the command's", notes("plan.json"), (dir) => writeFileSync(join(dir, WORK, "plan.json"), "{}")],
    ["notes in what a real run left", stopWhileWriting, notes("new/skills/notes")],
    ["notes beside what a real run left", stopWhileWriting, notes("notes")],
    ["an empty folder in what a real run left", stopWhileWriting, (dir) => mkdirSync(join(dir, WORK, "new/mine"))],
    ["a link in what a real run left", stopWhileWriting, (dir) => symlinkSync("SKILL.md", join(dir, WORK, "new/mine"))],
    ["an edit in what a real run left", stopWhileWriting, (dir) => appendFileSync(join(dir, WORK, "new/SKILL.md"), "mine\n")],
    ["an edit in the old package a real run left", stopAfterSwap, (dir) => appendFileSync(join(dir, WORK, "old/SKILL.md"), "mine\n")],
    ["a file where the folder goes", (dir) => writeFileSync(join(dir, WORK), "mine\n")],
  ])("%s: stays, whether the run is good or not", (_, ...prepare) => {
    const dir = scratch("pstack-openbot-");
    for (const step of prepare) step(dir);
    const before = snapshot(dir);
    expect(run("--out", join(dir, "out"), "--commit", "no-such-ref")).toMatchObject({ status: 1, stderr: expect.stringContaining("cannot read the commit") });
    expect(snapshot(dir)).toEqual(before);
    expect(run("--out", join(dir, "out"))).toMatchObject({ status: 1, stdout: "", stderr: expect.stringContaining("is in the way, and this command did not write it") });
    expect(snapshot(dir)).toEqual(before);
  }, TIMEOUT);

  test("a write that fails leaves the old package and nothing beside it", () => {
    const dir = scratch("pstack-openbot-");
    writePackage(older(), join(dir, "out"));
    const before = snapshot(dir);
    expect(() => writePackage(new Map([...pkg, ["LICENSE/below-a-file", file("x")]]), join(dir, "out"))).toThrow();
    expect(snapshot(dir)).toEqual(before);
  }, TIMEOUT);
});
