// slash.ts copies pi's slash expansion, which pi does not export. Its helpers are checked here against the
// installed pi's own, so a pi release that changes them fails instead of drifting.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { expandSlash, parseCommandArgs, stripFrontmatter, substituteArgs } from "../../plugins/pstack/pi/slash.ts";
import { installedPi, PI_FLOOR } from "../../tools/pi-package.mjs";

const installed = installedPi();
const piDir = installed?.dir;
const piModule = (rel) => import(pathToFileURL(join(piDir, rel)).href);
// CI's pi-types job installs Pi and sets this, so there a missing Pi fails instead of skipping.
const required = process.env.PSTACK_PI_REQUIRE_RUNTIME === "1";
if (required && !piDir) throw new Error("The slash expansion checks require an installed Pi package.");
// slash.ts copies the code of Pi PI_FLOOR, and an older Pi's own code differs from it.
const tooOld = installed && !installed.supported;
// bun prints the names of skipped tests only in CI, so say why these did not run.
if (tooOld && !required) console.warn(`tests/pi/slash.test.mjs skips its checks against the installed pi ${installed.version}, which is older than ${PI_FLOOR}. Set PI_PACKAGE_DIR to a newer Pi package to run them.`);

const quoteRules = `--title="fix bug" it's "say \\"hi\\"" 'it\\'s' "a\\b" "open 'quote`;
const argLines = ["", "a b  c", ' --title="fix bug" 42', 'a"b c"d', "it's fine", `'single' "double"`, "tab\tsep\nnewline", 'open "quote here', `x 'a"b' y`, quoteRules, '"ends in an escape\\"'];
const templates = ["$1 $2 $3", "$@|$ARGUMENTS", "${1:-def} ${3:-none}", "${@:-empty}", "${ARGUMENTS:-empty}", "${@:2}", "${@:2:1}", "${@:0}", "$10", "$ARGUMENTS$1"];
const argSets = [[], ["a"], ["a", "b c", "d"]];
const files = ["no frontmatter\n", "---\nname: x\n---\nbody\n", "\uFEFF---\r\nname: x\r\n---\r\n  body  \r\n", "---\nunterminated", "---\na: 1\n----\nbody", "  ---\nx: 1\n---\ny\r"];

describe.skipIf(!installed || (tooOld && !required))(`slash expansion matches the installed pi${tooOld ? ` (pi ${installed.version} is older than the supported ${PI_FLOOR})` : ""}`, () => {
  test("parseCommandArgs", async () => {
    const pi = await piModule("dist/core/prompt-templates.js");
    for (const line of argLines) expect([line, parseCommandArgs(line)]).toEqual([line, pi.parseCommandArgs(line)]);
  });

  test("substituteArgs", async () => {
    const pi = await piModule("dist/core/prompt-templates.js");
    for (const t of templates) for (const args of argSets) expect([t, args, substituteArgs(t, args)]).toEqual([t, args, pi.substituteArgs(t, args)]);
  });

  test("stripFrontmatter", async () => {
    const pi = await piModule("dist/utils/frontmatter.js");
    for (const file of files) expect([file, stripFrontmatter(file)]).toEqual([file, pi.stripFrontmatter(file)]);
  });

  test("a prompt template, read from the file getCommands names", async () => {
    const pi = await piModule("dist/core/prompt-templates.js");
    const dir = mkdtempSync(join(tmpdir(), "pstack-slash-"));
    try {
      const content = "---\ndescription: t\n---\nfirst=$1 rest=${@:2}\n";
      writeFileSync(join(dir, "review.md"), content);
      const commands = [{ name: "review", source: "prompt", sourceInfo: { path: join(dir, "review.md") } }];
      const loaded = [{ name: "review", content: stripFrontmatter(content) }];
      for (const text of ["/review a 'b c' d", "/review", "/review\ta", "/reviewx a", "review a", "/other a"]) {
        expect([text, expandSlash(commands, text)]).toEqual([text, pi.expandPromptTemplate(text, loaded)]);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Pi's own skill expansion is a method of its session, so this starts a session of each Pi in an agent directory
// of its own, with one skill in an installed package and one in the agent directory.
const sessionPis = { "the copy of pi in plugins/": () => Bun.resolveSync("@earendil-works/pi-coding-agent", join(import.meta.dir, "../../plugins/pstack/pi")) };
if (installed && (!tooOld || required)) sessionPis[`the installed pi ${installed.version}`] = () => join(piDir, "dist/index.js");

describe("a skill expands as a pi session expands it, from a package and from the agent directory", () => {
  for (const [label, entry] of Object.entries(sessionPis)) {
    test(label, async () => {
      const pi = await import(pathToFileURL(entry()).href);
      const root = mkdtempSync(join(tmpdir(), "pstack-slash-"));
      let session;
      try {
        const [agentDir, cwd, pkg] = ["agent", "work", "package"].map((name) => join(root, name));
        const skill = (dir, name) => {
          mkdirSync(join(dir, name), { recursive: true });
          writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: A test skill.\n---\n# ${name}\n\nRead references/notes.md.\n`);
        };
        mkdirSync(cwd);
        skill(join(pkg, "skills"), "packaged");
        skill(join(agentDir, "skills"), "personal");
        writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "demo-package", pi: { skills: ["./skills"] } }));
        writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [pkg] }));
        let api;
        const resourceLoader = new pi.DefaultResourceLoader({ cwd, agentDir, noExtensions: true, noContextFiles: true, extensionFactories: [(extensionApi) => void (api = extensionApi)] });
        await resourceLoader.reload();
        ({ session } = await pi.createAgentSession({ cwd, agentDir, resourceLoader, sessionManager: pi.SessionManager.inMemory() }));
        for (const text of ["/skill:packaged", "/skill:packaged with  arguments ", "/skill:personal", "/skill:absent a"]) {
          expect([text, expandSlash(api.getCommands(), text)]).toEqual([text, session._expandSkillCommand(text)]);
        }
      } finally {
        session?.dispose();
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

describe("pstack skill invocation", () => {
  for (const [label, entry] of Object.entries(sessionPis)) {
    test(`${label} lists the routing and unflagged skills but expands every slash command`, async () => {
      const pi = await import(pathToFileURL(entry()).href);
      const root = mkdtempSync(join(tmpdir(), "pstack-policy-"));
      let session;
      try {
        const agentDir = join(root, "agent");
        const skillsDir = join(import.meta.dir, "../../plugins/pstack/skills");
        const resourceLoader = new pi.DefaultResourceLoader({
          cwd: root, agentDir, noExtensions: true, noContextFiles: true, noSkills: true, additionalSkillPaths: [skillsDir],
        });
        await resourceLoader.reload();
        ({ session } = await pi.createAgentSession({ cwd: root, agentDir, resourceLoader, sessionManager: pi.SessionManager.inMemory() }));
        const listed = [...session.systemPrompt.matchAll(/<name>([^<]+)<\/name>/g)].map((m) => m[1]).sort();
        expect(listed).toEqual([
          "architect", "arena", "deslop", "fix-ci", "fix-merge-conflicts", "get-pr-comments", "how", "interrogate",
          "make-pr-easy-to-review", "poteto-mode", "setup-pstack", "tdd", "what-did-i-get-done", "why",
        ]);
        for (const file of new Bun.Glob("*/SKILL.md").scanSync(skillsDir)) {
          const name = basename(dirname(file));
          const body = stripFrontmatter(readFileSync(join(skillsDir, file), "utf8")).trim();
          expect(session._expandSkillCommand(`/skill:${name}`)).toContain(body);
        }
      } finally {
        session?.dispose();
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

test("an empty quoted argument is kept, as in pi 1.4.0", () => {
  expect(parseCommandArgs(`a "" '' b`)).toEqual(["a", "", "", "b"]);
});

test("a quote opens only at the start of an argument, takes a backslash escape, and is text when it never closes, as in pi 1.5.1", () => {
  expect(parseCommandArgs(quoteRules)).toEqual(['--title="fix', 'bug"', "it's", 'say "hi"', "it's", "a\\b", '"open', "'quote"]);
});
