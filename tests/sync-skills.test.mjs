// open-pstack's sync-skills step: editable skill copies that an update must
// not overwrite once the user or the agent has changed them.
import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

  test.each([
    ["the same path", "references/new.md", "references/new.md"],
    ["a folder where the added file is", "notes", "notes/a.md"],
    ["a file where the added folder is", "notes/a.md", "notes"],
  ])("an added file stays when the release ships %s", (_, added, shipped) => {
    sync();
    write(join(to, "how", added), "learned");
    release(2);
    write(join(from, "how", shipped), "shipped");
    for (let run = 0; run < 2; run++) expect(sync().detail).toContain("kept your changed how.");
    expect([read("how", "SKILL.md"), read("how", added), read("why", "SKILL.md")]).toEqual(["how 1", "learned", "why 2"]);
  });

  test("an added file that the release ships unchanged does not hold the update back", () => {
    sync();
    for (const dir of [from, to]) write(join(dir, "how", "references", "new.md"), "same");
    release(2);
    expect(sync().detail).toBe("2 installed or updated");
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

  test("an installed skill whose name another skill takes later goes, and returns once the name is free", () => {
    sync();
    const other = join(home, "skills", "research", "how");
    write(join(other, "SKILL.md"), "another how");
    expect(sync()).toEqual({ ok: true, skipped: false, detail: "0 installed or updated, 1 removed\n  left out how: another skill there has that name" });
    expect(existsSync(join(to, "how"))).toBe(false);
    rmSync(other, { recursive: true });
    expect(sync().detail).toBe("1 installed or updated");
    expect(read("how", "SKILL.md")).toBe("how 1");
  });

  test.each([
    ["changed file", "SKILL.md"],
    ["added file", "references/learned.md"],
  ])("an installed skill with a %s stays when another skill takes its name, and the run says so", (_, file) => {
    sync();
    write(join(to, "how", file), "mine");
    write(join(home, "skills", "research", "how", "SKILL.md"), "another how");
    release(2);
    for (let run = 0; run < 2; run++) expect(sync().detail).toContain("how has your changes, and another skill there has the same name");
    expect([read("how", file), read("why", "SKILL.md")]).toEqual(["mine", "why 2"]);
  });

  // Windows lets only some accounts create links.
  describe.skipIf(process.platform === "win32")("links", () => {
    const updatesOnlyWhy = () => {
      release(2);
      expect(sync().detail).toBe("1 installed or updated\n  kept your changed how. To take the new version of one, delete its folder and run again.");
      expect([read("how", "SKILL.md"), read("why", "SKILL.md")]).toEqual(["how 1", "why 2"]);
    };

    test.each([
      ["a folder", "shared"],
      ["a file", "shared/a.md"],
      ["nothing", "gone"],
    ])("a link to %s in a skill is a change, and the other skills update", (_, target) => {
      sync();
      write(join(from, "..", "shared", "a.md"), "shared");
      symlinkSync(join(from, "..", target), join(to, "how", "notes"));
      updatesOnlyWhy();
      expect(lstatSync(join(to, "how", "notes")).isSymbolicLink()).toBe(true);
    });

    test("a skill folder that was moved and linked back stays linked", () => {
      sync();
      renameSync(join(to, "how"), join(from, "..", "my-how"));
      symlinkSync(join(from, "..", "my-how"), join(to, "how"));
      updatesOnlyWhy();
      expect(lstatSync(join(to, "how")).isSymbolicLink()).toBe(true);
    });

    test("another skill's name counts through a link, and links in a circle end", () => {
      write(join(from, "..", "repo", "how", "SKILL.md"), "another how");
      mkdirSync(join(home, "skills", "mine"), { recursive: true });
      symlinkSync(join(from, "..", "repo", "how"), join(home, "skills", "mine", "how"));
      for (const [name, target] of [["loop", "mine"], ["up", "."], ["home", ".."]]) symlinkSync(join(home, "skills", target), join(home, "skills", "mine", name));
      expect(sync().detail).toBe("1 installed or updated\n  left out how: another skill there has that name");
    });

    test("a link to the installed skill is not another skill", () => {
      sync();
      symlinkSync(join(to, "how"), join(home, "skills", "how"));
      release(2);
      expect(sync().detail).toBe("2 installed or updated");
      expect(readFileSync(join(home, "skills", "how", "SKILL.md"), "utf8")).toBe("how 2");
    });
  });

  test("a file where a skill's folder was stays, and the other skills update", () => {
    sync();
    rmSync(join(to, "how"), { recursive: true });
    write(join(to, "how"), "mine");
    release(2);
    expect(sync().detail).toContain("kept your changed how.");
    expect([read("how"), read("why", "SKILL.md")]).toEqual(["mine", "why 2"]);
  });

  test.each([
    ["inside another skill's references", "research/foo/references/how", false],
    ["in node_modules", "research/node_modules/how", false],
    ["inside another skill", "research/foo/extra/how", true],
    ["in a hidden folder", ".team/how", true],
  ])("a skill %s takes the name only if Hermes reads it", (_, folder, taken) => {
    write(join(home, "skills", "research", "foo", "SKILL.md"), "foo");
    write(join(home, "skills", folder, "SKILL.md"), "another how");
    sync();
    expect(existsSync(join(to, "how"))).toBe(!taken);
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
