import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const guide = readFileSync(new URL("../plugins/pstack/skills/poteto-mode/references/orca-seats.md", import.meta.url), "utf8");
const recipe = guide.match(/^```sh\n([\s\S]*?)^```$/m)?.[1];

test("Orca review snapshots include only selected paths and no worktree edits for a commit", () => {
  expect(recipe).toBeDefined();
  const root = mkdtempSync(join(tmpdir(), "pstack-orca-scope-"));
  try {
    const cwd = join(root, "repo");
    mkdirSync(cwd);
    const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    const write = (name, text) => writeFileSync(join(cwd, name), text + "\n");
    git("init", "-q");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.org");
    write("file[1]", "base");
    write("file1", "unrelated");
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    git("commit", "-qm", "tip", "--allow-empty");
    write("file[1]", "selected edit");
    write("file1", "private edit");
    git("add", "file1");
    write("new file", "selected");
    write("private", "unrelated");

    const capture = (revision, ...paths) => {
      const snapshot = mkdtempSync(join(root, "snapshot-"));
      const sha = execFileSync("sh", ["-ec", recipe, "snapshot", ...paths], {
        cwd, env: { ...process.env, revision, snapshot }, encoding: "utf8", stdio: "pipe",
      }).trim();
      return { snapshot, sha };
    };
    const files = capture("", "file[1]", "new file");
    expect(files.sha).toBe(git("rev-parse", "HEAD"));
    const patch = readFileSync(join(files.snapshot, "tracked.patch"), "utf8");
    expect(patch).toContain("+selected edit");
    expect(patch).not.toContain("private edit");
    expect(readFileSync(join(files.snapshot, "untracked.z"), "utf8")).toBe("new file\0");

    const commit = capture("HEAD~1", "file[1]", "new file");
    expect(commit.sha).toBe(base);
    expect(readdirSync(commit.snapshot)).toEqual([]);
    expect(() => capture("")).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
