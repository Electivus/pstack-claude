import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const guide = readFileSync(new URL("../plugins/pstack/skills/poteto-mode/references/orca-seats.md", import.meta.url), "utf8");
const capture = guide.match(/^```sh\n([\s\S]*?)^```/m)[1];
const apply = `if [ -s "$snapshot/tracked.patch" ]; then
  if [ "$scope" = staged ]; then git apply --index "$snapshot/tracked.patch"; else git apply "$snapshot/tracked.patch"; fi
fi`;

function inRepo(check) {
  const root = mkdtempSync(join(tmpdir(), "pstack-orca-scope-"));
  try {
    const cwd = join(root, "repo");
    const seat = join(root, "seat");
    mkdirSync(cwd);
    const env = {
      ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "file",
      GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.org",
      GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.org",
    };
    const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trimEnd();
    const write = (name, text) => writeFileSync(join(cwd, name), text + "\n");
    git("init", "-q");
    write("file[1].md", "base");
    write("file1.md", "unrelated");
    git("add", ".");
    git("commit", "-qm", "base");
    write("file[1].md", "tip");
    git("commit", "-qam", "tip");
    git("worktree", "add", "-q", "--detach", seat, "HEAD");

    const review = (scope, ...paths) => {
      const revision = scope === "revision" ? "HEAD~1" : "";
      const snapshot = mkdtempSync(join(root, "snapshot-"));
      const options = { env: { ...env, revision, snapshot, scope }, encoding: "utf8", stdio: "pipe" };
      const run = (dir, script, args = []) => {
        try {
          return execFileSync("bash", ["-ec", script, "snapshot", ...args], { ...options, cwd: dir }).trim();
        } catch (error) {
          throw new Error(error.stderr || error.message);
        }
      };
      const sha = run(cwd, capture, paths);
      expect(sha).toBe(git("rev-parse", revision || "HEAD"));
      if (revision) expect(readdirSync(snapshot)).toEqual([]);
      git("-C", seat, "checkout", "-q", "--no-recurse-submodules", "--detach", sha);
      run(seat, apply);
      return snapshot;
    };
    check({ cwd, seat, git, write, review });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function edits({ git, write }) {
  write("file[1].md", "staged edit  ");
  write("file1.md", "private edit");
  git("add", ".");
  write("file[1].md", "selected edit  ");
  write("new file", "selected");
  write("private", "unrelated");
}

test("a revision checks out the requested commit, not HEAD or any local edits", () => {
  inRepo((repo) => {
    edits(repo);
    repo.review("revision", "file[1].md", "new file");
    expect(readFileSync(join(repo.seat, "file[1].md"), "utf8")).toBe("base\n");
  });
});

test.each(["staged", "unstaged", "worktree"])("%s preserves the comparison and Markdown hard breaks with apply.whitespace=fix", (scope) => {
  inRepo((repo) => {
    const { git, seat, review } = repo;
    edits(repo);
    git("config", "apply.whitespace", "fix");
    const snapshot = review(scope, "file[1].md", "new file");
    expect(readFileSync(join(seat, "file[1].md"), "utf8")).toBe(scope === "staged" ? "staged edit  \n" : "selected edit  \n");
    expect(readFileSync(join(seat, "file1.md"), "utf8")).toBe("unrelated\n");
    expect(readFileSync(join(snapshot, "untracked.z"), "utf8")).toBe(scope === "worktree" ? "new file\0" : "");
    const diff = scope === "staged" ? ["diff", "--cached"] : ["diff"];
    expect(git("-C", seat, ...diff)).toBe(git("--literal-pathspecs", ...diff, ...(scope === "worktree" ? ["HEAD"] : []), "--", "file[1].md"));
    if (scope !== "worktree") expect(git("-C", seat, "rev-parse", ":file[1].md")).toBe(git("rev-parse", ":file[1].md"));
  });
});

test("an unstaged directory review sends no staged-only files or untracked paths", () => {
  inRepo((repo) => {
    edits(repo);
    const { git, seat, review } = repo;
    const snapshot = review("unstaged", ".");
    expect(git("-C", seat, "diff")).toBe(git("diff"));
    expect(git("-C", seat, "status", "--porcelain")).not.toContain("file1.md");
    for (const file of readdirSync(snapshot)) {
      expect(readFileSync(join(snapshot, file), "utf8")).not.toMatch(/private|new file/);
    }
  });
});

test.each(["color.ui=always", "diff.noprefix=true", "diff.srcPrefix=custom/src/", "diff.dstPrefix=custom/dst/"])(
  "a scoped working-tree patch applies despite %s", (setting) => {
    inRepo((repo) => {
      edits(repo);
      const { git, seat, review } = repo;
      git("config", ...setting.split("="));
      expect(() => review("worktree")).toThrow("supply the paths in scope");
      review("worktree", "file[1].md", "new file");
      expect(readFileSync(join(seat, "file[1].md"), "utf8")).toBe("selected edit  \n");
    });
  },
);

test.each(["staged", "unstaged", "worktree", "revision"])("%s refuses a stale submodule before reproduction", (scope) => {
  inRepo(({ cwd, seat, git, write, review }) => {
    const local = join(cwd, "..", "local");
    git("init", "-q", local);
    for (const value of ["one", "two"]) {
      write("../local/version", value);
      git("-C", local, "add", "version");
      git("-C", local, "commit", "-qm", value);
    }
    git("submodule", "add", "-q", local, "dep");
    git("-C", "dep", "checkout", "-q", "--detach", "HEAD~1");
    git("commit", "-qam", "pin one");
    git("-C", seat, "checkout", "-q", "--detach", git("rev-parse", "HEAD"));
    git("-C", seat, "clone", "--local", "-q", local, "dep");
    git("-C", join(seat, "dep"), "checkout", "-q", "--detach", "HEAD~1");
    git("-C", "dep", "checkout", "-q", "--detach", git("-C", local, "rev-parse", "HEAD"));
    if (scope !== "unstaged") git("add", "dep");
    if (scope === "revision") {
      git("commit", "-qm", "pin two");
      git("commit", "--allow-empty", "-qm", "head");
    }
    const before = git("status", "--porcelain");
    expect(() => review(scope, "dep")).toThrow("submodule reproduction unavailable");
    expect(readFileSync(join(seat, "dep/version"), "utf8")).toBe("one\n");
    expect(readFileSync(join(cwd, "dep/version"), "utf8")).toBe("two\n");
    expect(git("status", "--porcelain")).toBe(before);
  });
});
