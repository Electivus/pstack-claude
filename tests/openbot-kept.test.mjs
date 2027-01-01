// The OpenBot package the repository keeps for installing from a link: what the
// generator writes, and what it and CI refuse to leave behind.
import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { changes, plan, problems } from "../tools/generate.mjs";
import { SKILL_ROOTS } from "../tools/openbot-check.mjs";
import { readTree } from "../tools/openbot-kept.mjs";
import { readFolder } from "../tools/openbot-package.mjs";
import { scratchCheckout } from "./scratch.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const TIMEOUT = 60_000;
const FOLDER = ".openbot-package/pstack";
const LINK = "https://github.com/Electivus/pstack-claude/tree/main/.openbot-package/pstack";
const ARENA = "plugins/pstack/skills/arena/SKILL.md";
const KEPT_ARENA = `${FOLDER}/skills/pstack-arena/SKILL.md`;
const WATCH_PR = `${FOLDER}/skills/pstack-poteto-mode/scripts/watch-pr/watch-pr`;

const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: "1",
};
const git = (root, ...args) => execFileSync("git", args, { cwd: root, env, encoding: "utf8", maxBuffer: Infinity });
const generate = (root, ...args) => spawnSync(process.execPath, [join(root, "tools/generate.mjs"), ...args], { env, encoding: "utf8" });
// A copy of this checkout, without git, or as a repository that tracks every file.
const archive = () => scratchCheckout("pstack-kept-");
const repository = () => {
  const root = archive();
  git(root, "init", "-q");
  git(root, "add", "-A");
  return root;
};
const packageProblem = (root) => problems(root).find((problem) => problem.startsWith("OpenBot package:")) ?? "";

const edit = (root, path, from, to) => {
  const text = readFileSync(join(root, path), "utf8");
  expect(text).toContain(from);
  writeFileSync(join(root, path), text.replace(from, () => to));
};

describe("the kept OpenBot package", () => {
  test("is what the generator writes from this tree, and OpenBot takes it", () => {
    expect(changes(repoRoot, plan(repoRoot)).filter(({ path }) => path.startsWith(FOLDER))).toEqual([]);
    expect(packageProblem(repoRoot)).toBe("");
  });

  test("has every file in git, because a link gives a bot only what git has", () => {
    const tracked = git(repoRoot, "ls-files", "-z", "--", FOLDER).split("\0").filter(Boolean);
    const written = [...readFolder(join(repoRoot, FOLDER)).keys()].map((path) => `${FOLDER}/${path}`);
    expect(tracked.sort()).toEqual(written.sort());
  });

  test("names the version and no commit, since a commit cannot hold its own id", () => {
    const lines = readFileSync(join(repoRoot, FOLDER, "NOTICE.md"), "utf8").split("\n");
    const version = readFileSync(join(repoRoot, "VERSION"), "utf8").trim();
    expect(lines.filter((line) => /version|commit/i.test(line))).toEqual([`- Version: ${version}`]);
  });

  test("is the folder that the README and the installer link to, which bots know the skill by", () => {
    expect(existsSync(join(repoRoot, FOLDER, "SKILL.md"))).toBe(true);
    expect(readFileSync(join(repoRoot, "README.md"), "utf8").split("\n")).toContain(LINK);
  });

  // `gh skill install --all` skips a hidden folder, and `npx skills add` reads
  // every first-level one. Either would install pstack's skills a second time.
  test("is where tools that read the whole repository for skills do not look", () => {
    const skills = git(repoRoot, "ls-files", "-z", "--", ":(glob)**/SKILL.md").split("\0").filter((path) => path && !path.startsWith("plugins/pstack/"));
    expect(skills).toContain(`${FOLDER}/SKILL.md`);
    expect(skills.filter((path) => !path.startsWith(".") || path.split("/").length < 3)).toEqual([]);
  });

  test("is collapsed in a pull request", () => {
    expect(git(repoRoot, "check-attr", "linguist-generated", "--", KEPT_ARENA)).toContain("linguist-generated: set");
  });
});

describe("the generator", () => {
  test("--check names each kept file that is stale, missing, extra, or without its execute bit, and a run repairs them", () => {
    const root = archive();
    edit(root, KEPT_ARENA, "# Arena", "# Old arena");
    rmSync(join(root, FOLDER, "LICENSE"));
    chmodSync(join(root, WATCH_PR), 0o644);
    mkdirSync(join(root, FOLDER, "skills/pstack-gone"));
    writeFileSync(join(root, FOLDER, "skills/pstack-gone/SKILL.md"), "from an older version\n");
    writeFileSync(join(root, FOLDER, "skills/pstack-arena/extra.md"), "extra\n");
    writeFileSync(join(root, FOLDER, "../SKILL.md"), "beside the package\n");

    const stale = generate(root, "--check");
    expect(stale.status).toBe(1);
    const lines = stale.stderr.split("\n").filter((line) => /^ {2}(?:write|remove): /.test(line));
    const executeBit = process.platform === "win32" ? [] : [`  write: ${WATCH_PR}`];
    expect(lines.sort()).toEqual(
      [
        "  remove: .openbot-package/SKILL.md",
        `  remove: ${FOLDER}/skills/pstack-arena/extra.md`,
        `  remove: ${FOLDER}/skills/pstack-gone`,
        `  write: ${FOLDER}/LICENSE`,
        `  write: ${KEPT_ARENA}`,
        ...executeBit,
      ].sort(),
    );

    const repaired = generate(root);
    expect(repaired.stderr).toBe("");
    expect(repaired.status).toBe(0);
    expect(changes(root, plan(root))).toEqual([]);
    expect(readFolder(join(root, FOLDER))).toEqual(readFolder(join(repoRoot, FOLDER)));
  }, TIMEOUT);

  test("one run carries a shared skill's edit, and what it stamps there, into the package", () => {
    const root = archive();
    edit(root, ARENA, "# Arena", "# Arena\n\nA new sentence.");
    const licenses = "plugins/pstack/skills/poteto-mode/references/licenses/LICENSE";
    edit(root, "LICENSE", "MIT License", "MIT License, edited");
    expect(generate(root).status).toBe(0);
    expect(readFileSync(join(root, KEPT_ARENA), "utf8")).toContain("A new sentence.");
    for (const path of [licenses, `${FOLDER}/LICENSE`, `${FOLDER}/skills/pstack-poteto-mode/references/licenses/LICENSE`]) {
      expect(readFileSync(join(root, path), "utf8")).toStartWith("MIT License, edited");
    }
    expect(generate(root, "--check").status).toBe(0);
  }, TIMEOUT);

  test("takes only files that git tracks, and names the ones it leaves out", () => {
    const root = repository();
    const loose = "plugins/pstack/skills/arena/loose.md";
    writeFileSync(join(root, loose), "loose\n");
    const left = generate(root);
    expect(left.status).toBe(0);
    expect(left.stdout).toContain(`note: git does not track ${loose}, so ${FOLDER} leaves it out\n`);
    expect(left.stdout).not.toContain("write: ");
    git(root, "add", loose);
    expect(generate(root).stdout).toContain(`write: ${FOLDER}/skills/pstack-arena/loose.md\n`);
    git(root, "add", "-A");
    expect(generate(root, "--check").stdout).not.toContain("note: ");
  }, TIMEOUT);

  // An unpacked archive has no list from git, so the kept package is the list.
  test("without git, takes only what the package already has, and names the rest", () => {
    const root = archive();
    const loose = ["plugins/pstack/skills/arena/pessoal.txt", "plugins/pstack/skills/arena/references/mine.md", "plugins/pstack/agents/mine.md"];
    mkdirSync(join(root, "plugins/pstack/skills/arena/references"), { recursive: true });
    for (const path of loose) writeFileSync(join(root, path), "---\nname: mine\ndescription: Mine.\n---\n");
    edit(root, ARENA, "# Arena", "# Arena\n\nA new sentence.");
    for (const args of [[], ["--check"]]) {
      const { status, stdout, stderr } = generate(root, ...args);
      expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
      for (const path of loose) expect(stdout).toContain(`note: there is no git here to list ${path}, so ${FOLDER} leaves it out\n`);
    }
    expect([...readFolder(join(root, FOLDER)).keys()]).toEqual([...readFolder(join(repoRoot, FOLDER)).keys()]);
    expect(readFileSync(join(root, KEPT_ARENA), "utf8")).toContain("A new sentence.");
  }, TIMEOUT);

  // Files of two roots can have one place in the package. Only the root that has
  // the skill's SKILL.md holds the skill.
  test.each(SKILL_ROOTS.slice(1))("without git, names a loose file that stands for one of a skill in %s", (own) => {
    const root = archive();
    const inSkill = [...readFolder(join(root, own)).keys()].filter((path) => path.includes("/"));
    const loose = inSkill.filter((path) => !path.endsWith("/SKILL.md")).map((path) => `${SKILL_ROOTS[0]}/${path}`);
    expect(loose).not.toEqual([]);
    for (const path of loose) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), "loose\n");
    }
    const { status, stdout, stderr } = generate(root, "--check");
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    for (const path of loose) expect(stdout).toContain(`note: there is no git here to list ${path}, so ${FOLDER} leaves it out\n`);
    expect(stdout.split("\n").filter((line) => line.startsWith("note: ") && line.includes(own))).toEqual([]);
  }, TIMEOUT);

  test("without git and without the package, stops", () => {
    const root = archive();
    rmSync(join(root, FOLDER), { recursive: true });
    const { status, stderr } = generate(root);
    expect(status).toBe(1);
    expect(stderr).toContain(`${FOLDER} is missing, and without git nothing else says which files belong in it`);
    expect(existsSync(join(root, FOLDER))).toBe(false);
  }, TIMEOUT);

  test("fails on a fault that a shared skill puts in the package", () => {
    const root = repository();
    edit(root, ARENA, "# Arena", "# Arena\n\nSee `$pstack-nothing`.");
    // A name OpenBot drops without a word when it installs from a link.
    writeFileSync(join(root, "plugins/pstack/skills/arena/private-key.md"), "x\n");
    git(root, "add", "-A");
    const failed = generate(root);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("FAIL: OpenBot package:\n");
    expect(failed.stderr).toContain("mentions a skill that does not exist: $pstack-nothing");
    expect(failed.stderr).toContain("skills/pstack-arena/private-key.md: a name OpenBot refuses");
  }, TIMEOUT);

  test("refuses a submodule in a skill, as the package command does, whether or not it is checked out", () => {
    const root = repository();
    const path = "plugins/pstack/skills/arena/other";
    git(root, "-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qm", "base");
    git(root, "update-index", "--add", "--cacheinfo", `160000,${git(root, "rev-parse", "HEAD").trim()},${path}`);
    for (const prepare of [() => {}, () => mkdirSync(join(root, path))]) {
      prepare();
      for (const args of [["--check"], []]) {
        const { status, stderr } = generate(root, ...args);
        expect(status).toBe(1);
        expect(stderr).toContain(`${path} is a symbolic link or a submodule; a package holds only regular files`);
      }
    }
    expect(git(root, "diff", "--name-only", "--", FOLDER)).toBe("");
  }, TIMEOUT);

  test("asks for a run when the folder is gone", () => {
    const root = repository();
    rmSync(join(root, FOLDER), { recursive: true });
    expect(packageProblem(root)).toContain(`${FOLDER} is missing; run bun tools/generate.mjs`);
    expect(changes(root, plan(root)).length).toBe(readFolder(join(repoRoot, FOLDER)).size);
  }, TIMEOUT);
});

test("a tree without git gives the same package source as the checkout", () => {
  const names = (root) => [...readTree(root).files.keys()].sort();
  expect(names(archive())).toEqual(names(repoRoot));
}, TIMEOUT);
