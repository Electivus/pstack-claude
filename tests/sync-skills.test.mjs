// open-pstack's sync-skills step: editable skill copies that an update must
// not overwrite once the user or the agent has changed them.
import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { execute } from "../installer/lib/steps.mjs";
import { scratch } from "./scratch.mjs";

let from, home, to;
const write = (path, text) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const read = (...path) => readFileSync(join(to, ...path), "utf8");
const sync = () => {
  const outcome = execute({ kind: "sync-skills", from, to }, {});
  expect(outcome.ok).toBe(true);
  expect(readdirSync(home).sort()).toEqual(["skills"]);
  return outcome;
};

beforeEach(() => {
  const root = scratch("open-pstack-sync-");
  from = join(root, "bundle");
  home = join(root, "home");
  to = join(home, "skills", "pstack");
  for (const name of ["how", "why"]) {
    write(join(from, name, "SKILL.md"), `${name} 1`);
    write(join(from, name, "references", "a.md"), `${name} a 1`);
  }
});

const release = (version) => {
  for (const name of ["how", "why"]) write(join(from, name, "SKILL.md"), `${name} ${version}`);
};

describe("sync-skills", () => {
  test("installs, then has nothing to do", () => {
    expect(sync()).toEqual({ ok: true, skipped: false, detail: "2 installed or updated" });
    expect(read("how", "references", "a.md")).toBe("how a 1");
    expect(sync()).toEqual({ ok: true, skipped: true, detail: "0 installed or updated" });
  });

  test("an update replaces an unchanged skill and drops a file the release dropped", () => {
    sync();
    release(2);
    rmSync(join(from, "how", "references"), { recursive: true });
    expect(sync().detail).toBe("2 installed or updated");
    expect(read("how", "SKILL.md")).toBe("how 2");
    expect(existsSync(join(to, "how", "references"))).toBe(false);
  });

  test("an update keeps a changed skill whole, names it, and updates the rest", () => {
    sync();
    write(join(to, "how", "SKILL.md"), "how 1, improved");
    release(2);
    write(join(from, "how", "references", "a.md"), "how a 2");
    for (let run = 0; run < 2; run++) expect(sync().detail).toContain("kept your changed how.");
    expect([read("how", "SKILL.md"), read("how", "references", "a.md"), read("why", "SKILL.md")]).toEqual(["how 1, improved", "how a 1", "why 2"]);
  });

  test("a deleted installed file is a change too", () => {
    sync();
    rmSync(join(to, "how", "references", "a.md"));
    release(2);
    expect(sync().detail).toContain("kept your changed how.");
    expect(read("how", "SKILL.md")).toBe("how 1");
  });

  test("a file added beside the installed ones moves to the new version", () => {
    sync();
    write(join(to, "how", "references", "learned.md"), "learned");
    release(2);
    expect(sync().detail).toBe("2 installed or updated");
    expect([read("how", "SKILL.md"), read("how", "references", "learned.md")]).toEqual(["how 2", "learned"]);
    release(3);
    sync();
    expect([read("how", "SKILL.md"), read("how", "references", "learned.md")]).toEqual(["how 3", "learned"]);
  });

  test("a change that is undone, or a folder that is deleted, takes updates again", () => {
    sync();
    write(join(to, "how", "SKILL.md"), "edited");
    write(join(to, "why", "SKILL.md"), "edited");
    release(2);
    sync();
    write(join(to, "how", "SKILL.md"), "how 1");
    rmSync(join(to, "why"), { recursive: true });
    expect(sync().detail).toBe("2 installed or updated");
    expect([read("how", "SKILL.md"), read("why", "SKILL.md")]).toEqual(["how 2", "why 2"]);
  });

  test("what a skill's scripts leave behind is not a change", () => {
    sync();
    write(join(to, "how", "scripts", "node_modules", "x", "index.js"), "x");
    write(join(to, "how", "scripts", "__pycache__", "y.pyc"), "y");
    release(2);
    expect(sync().detail).toBe("2 installed or updated");
  });

  test("a skill this installer did not write is kept, unless it is the shipped one", () => {
    write(join(to, "how", "SKILL.md"), "mine");
    for (const file of ["SKILL.md", join("references", "a.md")]) write(join(to, "why", file), readFileSync(join(from, "why", file)));
    expect(sync().detail).toContain("kept your changed how.");
    expect(read("how", "SKILL.md")).toBe("mine");
    release(2);
    sync();
    expect([read("how", "SKILL.md"), read("why", "SKILL.md")]).toEqual(["mine", "why 2"]);
  });

  test("a name another skill has is left out", () => {
    write(join(home, "skills", "research", "how", "SKILL.md"), "another how");
    write(join(home, "skills", ".archive", "why", "SKILL.md"), "archived why");
    expect(sync().detail).toBe("1 installed or updated\n  left out how: another skill there has that name");
    expect(existsSync(join(to, "how"))).toBe(false);
    expect(read("why", "SKILL.md")).toBe("why 1");
  });

  test("a skill the release dropped goes only when it holds no local work", () => {
    write(join(from, "tdd", "SKILL.md"), "tdd 1");
    sync();
    write(join(to, "why", "references", "learned.md"), "learned");
    for (const name of ["why", "tdd"]) rmSync(join(from, name), { recursive: true });
    expect(sync().detail).toBe("0 installed or updated, 1 removed");
    expect(readdirSync(to).sort()).toEqual([".open-pstack.json", "how", "why"]);
  });
});
