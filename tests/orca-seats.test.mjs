import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const guide = readFileSync(new URL("../plugins/pstack/skills/poteto-mode/references/orca-seats.md", import.meta.url), "utf8");
const recipe = guide.match(/^```sh\n([\s\S]*?)^```$/m)?.[1];

function inRepo(check) {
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
    write("file[1]", "tip");
    git("commit", "-qam", "tip");
    const seat = join(root, "seat");
    git("clone", "-q", "--no-checkout", ".", seat);
    write("file[1]", "staged edit");
    git("--literal-pathspecs", "add", "file[1]");
    write("file[1]", "selected edit");
    write("file1", "private edit");
    git("add", "file1");
    write("new file", "selected");
    write("private", "unrelated");

    const capture = (scope, ...paths) => {
      const revision = scope === "revision" ? "HEAD~1" : "";
      const snapshot = mkdtempSync(join(root, "snapshot-"));
      const sha = execFileSync("sh", ["-ec", recipe, "snapshot", ...paths], {
        cwd, env: { ...process.env, revision, snapshot, scope }, encoding: "utf8", stdio: "pipe",
      }).trim();
      git("-C", seat, "checkout", "-q", "--detach", sha);
      if (revision) {
        expect(sha).toBe(base);
        expect(readdirSync(snapshot)).toEqual([]);
      } else {
        expect(sha).toBe(git("rev-parse", "HEAD"));
        const patch = join(snapshot, "tracked.patch");
        git("-C", seat, "apply", ...(scope === "staged" ? ["--index"] : []), patch);
        if (scope === "staged") expect(git("-C", seat, "show", ":file[1]")).toBe("staged edit");
        const untracked = readFileSync(join(snapshot, "untracked.z"), "utf8");
        expect(untracked).toBe(scope === "staged" ? "" : "new file\0");
      }
      expect(readFileSync(join(seat, "file1"), "utf8")).toBe("unrelated\n");
      return readFileSync(join(seat, "file[1]"), "utf8").trim();
    };
    check({ git, capture });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a revision checks out the requested commit, not HEAD or any local edits", () => {
  inRepo(({ capture }) => expect(capture("revision", "file[1]", "new file")).toBe("base"));
});

test("a staged review uses only selected index content, not later edits or untracked files", () => {
  inRepo(({ capture }) => expect(capture("staged", "file[1]", "new file")).toBe("staged edit"));
});

test.each(["color.ui=always", "diff.noprefix=true", "diff.srcPrefix=custom/src/", "diff.dstPrefix=custom/dst/"])(
  "a scoped working-tree patch applies despite %s", (setting) => {
    inRepo(({ git, capture }) => {
      git("config", ...setting.split("="));
      expect(() => capture("worktree")).toThrow("supply the paths in scope");
      expect(capture("worktree", "file[1]", "new file")).toBe("selected edit");
    });
  },
);
