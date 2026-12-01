import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { agentSkills, publicSkills } from "../tools/generate.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const guideDir = join(repoRoot, "docs/guide");
const skillsDir = join(repoRoot, "plugins/pstack/skills");
const skills = new Set(publicSkills(skillsDir));
const principleCount = agentSkills(skillsDir).filter(({ name }) => name.startsWith("principle-")).length;
const playbookCount = readdirSync(join(skillsDir, "poteto-mode/playbooks")).filter((file) => file.endsWith(".md")).length;

const BUILTINS = new Set(["plugin", "loop", "clear", "compact", "model", "config", "verify", "run"]);

const CURSOR_ONLY = [/\/add-plugin\b/, /\.mdc\b/, /Custom Mode/i, /\/in-cloud\b/, /\.cursor\//, /cursor\.com\/(?:docs|blog)/, /Agents Window/, /cloud subagent/i, /Cursor Project/];

const LOCAL_PATHS = [/\/(?:Users|home)\/[A-Za-z]/, /\/private\/(?:tmp|var)\//];

const FENCE = /^```[^\n]*\n([\s\S]*?)^```/gm;

function codeLines(markdown) {
  const blocks = [...markdown.matchAll(FENCE)].flatMap((m) => m[1].split("\n"));
  const spans = [...markdown.replace(FENCE, "").matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
  return [...blocks, ...spans];
}

function slashNames(markdown) {
  return codeLines(markdown).flatMap((line) =>
    [...line.matchAll(/(?:^|[\s"'])\/(?!pstack:<)(?:pstack:)?([a-z][a-z0-9-]*)(?=[\s.,;:)"']|$)/g)].map((m) => m[1]),
  );
}

function unknownSlashNames(markdown) {
  return slashNames(markdown).filter((name) => !skills.has(name) && !BUILTINS.has(name));
}

function forbidden(markdown, patterns) {
  return patterns.filter((pattern) => pattern.test(markdown)).map(String);
}

function brokenLinks(markdown, fromFile) {
  const prose = markdown.replace(FENCE, "");
  return [...prose.matchAll(/\]\(([^)\s]+)\)/g)]
    .map((m) => m[1])
    .filter((target) => !/^(?:[a-z]+:|#)/.test(target))
    .filter((target) => !existsSync(resolve(dirname(fromFile), decodeURIComponent(target.split("#")[0]))));
}

function principleCounts(markdown) {
  return [...markdown.matchAll(/(\d+) principle(?: names|s)\b/g)].map((m) => Number(m[1]));
}

function playbookCounts(markdown) {
  return [...markdown.matchAll(/(\d+) playbooks\b/g)].map((m) => Number(m[1]));
}

function orcaCommands(markdown) {
  return codeLines(markdown).flatMap((line) =>
    [...line.matchAll(/(?:^|[\s$(])orca((?:\s+[a-z][a-z0-9-]*)+)([^|;&]*)/g)].map((m) => ({
      words: m[1].trim().split(/\s+/).slice(0, 3),
      flags: [...m[2].matchAll(/(?:^|\s)(--[a-z][a-z0-9-]*)/g)].map((f) => f[1]),
      line: line.trim(),
    })),
  );
}

function hasFlag(help, flag) {
  return new RegExp(`${flag}(?![a-z0-9-])`).test(help);
}

function takesArgumentAfter(help, path) {
  const rest = (help.match(/^Usage: orca (.*)$/m)?.[1] ?? "").slice(path.length).trim();
  return rest.startsWith("<") && !rest.startsWith("<command>");
}

function orcaHelp(words) {
  for (let n = words.length; n > 0; n--) {
    const path = words.slice(0, n).join(" ");
    const run = spawnSync("orca", [...words.slice(0, n), "--help"], { encoding: "utf8" });
    if (run.status !== 0 || run.stdout.split("\n")[0].trim() !== `orca ${path}`) continue;
    return n === words.length || takesArgumentAfter(run.stdout, path) ? run.stdout : null;
  }
  return null;
}

const pages = readdirSync(guideDir)
  .filter((file) => file.endsWith(".md"))
  .sort()
  .map((file) => ({ file, path: join(guideDir, file), text: readFileSync(join(guideDir, file), "utf8") }));

describe("the checks catch what they claim to", () => {
  const bad = [
    "Run `/not-a-skill` first.",
    "```text",
    "/add-plugin pstack then /pstack:also-missing please",
    "orca worktree create --name x",
    "```",
    "See [the pack](../missing/README.md) and /Users/someone/repo. All 3 principles and 9 playbooks.",
  ].join("\n");

  test("flags slash commands that name no skill", () => {
    expect(unknownSlashNames(bad)).toEqual(["add-plugin", "also-missing", "not-a-skill"]);
  });

  test("reads skills inside quoted prompts and flags a misspelled one before a colon", () => {
    expect(unknownSlashNames('```sh\norca automations create --prompt "/not-a-skill now"\n```')).toEqual(["not-a-skill"]);
    expect(unknownSlashNames("`/poteto-mod: fix it`")).toEqual(["poteto-mod"]);
  });

  test("matches whole flags only", () => {
    expect(hasFlag("  --once   Run once", "--on")).toBe(false);
    expect(hasFlag("  --on <event>", "--on")).toBe(true);
  });

  test("passes real skills, prefixed skills, and paths", () => {
    expect(unknownSlashNames("```text\n/poteto-mode fix it\n```\nUse `/pstack:how`, `/pstack:<name>`, or `/tmp/out`.")).toEqual([]);
  });

  test("flags Cursor-only instructions and local paths", () => {
    expect(forbidden(bad, CURSOR_ONLY)).toEqual([String(CURSOR_ONLY[0])]);
    expect(forbidden(bad, LOCAL_PATHS)).toEqual([String(LOCAL_PATHS[0])]);
  });

  test("flags relative links to missing files", () => {
    expect(brokenLinks(bad, join(guideDir, "README.md"))).toEqual(["../missing/README.md"]);
  });

  test("reads principle and playbook counts and orca commands", () => {
    expect(principleCounts(bad)).toEqual([3]);
    expect(playbookCounts(bad)).toEqual([9]);
    expect(orcaCommands(bad)).toEqual([{ words: ["worktree", "create"], flags: ["--name"], line: "orca worktree create --name x" }]);
  });
});

describe("the guide matches the tree", () => {
  test("has a README and ten chapters", () => {
    expect(pages.map(({ file }) => file)).toEqual([
      "01-setup.md",
      "02-poteto-mode.md",
      "03-understand.md",
      "04-design.md",
      "05-build-and-clean.md",
      "06-verify-and-ship.md",
      "07-overnight.md",
      "08-principles.md",
      "09-make-it-yours.md",
      "10-recipes-and-pitfalls.md",
      "README.md",
    ]);
  });

  for (const { file, path, text } of pages) {
    test(`${file} names only real skills`, () => expect(unknownSlashNames(text)).toEqual([]));
    test(`${file} has no Cursor-only instruction`, () => expect(forbidden(text, CURSOR_ONLY)).toEqual([]));
    test(`${file} has no local path`, () => expect(forbidden(text, LOCAL_PATHS)).toEqual([]));
    test(`${file} links only to files that exist`, () => expect(brokenLinks(text, path)).toEqual([]));
    test(`${file} counts the principles and playbooks right`, () => {
      for (const n of principleCounts(text)) expect(n).toBe(principleCount);
      for (const n of playbookCounts(text)) expect(n).toBe(playbookCount);
    });
  }

  test("01-setup.md states the model defaults that models.json sets", () => {
    const { tiers, roles, defaultEffort } = JSON.parse(readFileSync(join(repoRoot, "plugins/pstack/models.json"), "utf8"));
    const tierOf = (role) => tiers[roles.find((r) => r.role === role).models];
    const code = (family) => `\`${family}\``;
    const list = (families) => `${families.slice(0, -1).map(code).join(", ")}, and ${code(families.at(-1))}`;
    const setup = pages.find(({ file }) => file === "01-setup.md").text;
    expect(setup).toContain(`Feature and refactoring delegates run on ${code(tierOf("feature, refactoring"))}.`);
    for (const role of ["bug-fix", "perf-issue", "hillclimb", "judgment and prose"]) expect(tierOf(role)).toBe(tiers.default);
    expect(setup).toContain(`hillclimbing, and judgment and prose run on ${code(tiers.default)}`);
    expect(setup).toContain(`the strongest judgment runs on ${code(tierOf("strongest judgment"))}.`);
    for (const role of ["arena runners", "interrogate reviewers"]) expect(roles.find((r) => r.role === role).models).toBe("panel");
    expect(setup).toContain(`panels list ${list(tiers.panel)}`);
    expect(setup).toContain(`workers run on ${code(tierOf("swarm workers"))}.`);
    expect(setup).toContain(`Its default, ${code(defaultEffort)},`);
  });
});

const orcaRequested = process.env.PSTACK_GUIDE_ORCA === "1";

describe.skipIf(!orcaRequested)("the guide matches the installed Orca CLI", () => {
  test("orca is on PATH", () => expect(spawnSync("orca", ["--help"]).status).toBe(0));

  test("the command lookup refuses a made-up subcommand and keeps a positional argument", () => {
    expect(orcaHelp(["worktree", "definitely-missing"])).toBeNull();
    expect(orcaHelp(["skills", "get", "orchestration"])).not.toBeNull();
  });

  for (const { file, text } of pages) {
    test(`${file} shows only Orca commands and flags that exist`, () => {
      const wrong = [];
      for (const { words, flags, line } of orcaCommands(text)) {
        const help = orcaHelp(words);
        if (!help) wrong.push(`no command: ${line}`);
        else for (const flag of flags) if (!hasFlag(help, flag)) wrong.push(`no ${flag}: ${line}`);
      }
      expect(wrong).toEqual([]);
    });
  }
});
