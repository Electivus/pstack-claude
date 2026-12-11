// The settings the extension derives from its flags, environment, and model sheet.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { loadAgentTypes } from "../../plugins/pstack/pi/agent-files.ts";
import { checkEffort, defaultSettings, parseSheet, piInvocation, readSheet, resolveModel } from "../../plugins/pstack/pi/config.ts";
import { chmodDeniesReads } from "../session-hook-sheets.mjs";

test("compiled Bun virtual script paths are not forwarded to child Pi processes", () => {
  const exists = () => true;
  const executable = "C:\\tools\\pi.exe";
  expect(piInvocation({ execPath: executable, argv: [executable, "B:/~BUN/root/pi.exe"], fileExists: exists })).toEqual({ command: executable, args: [] });
  expect(piInvocation({ execPath: executable, argv: [executable, "/$bunfs/root/pi"], fileExists: exists })).toEqual({ command: executable, args: [] });
  expect(piInvocation({ execPath: "C:\\tools\\bun.exe", argv: ["bun.exe", "B:/~BUN/root/test-runner.js"], fileExists: exists })).toEqual({ command: "C:\\tools\\bun.exe", args: ["B:/~BUN/root/test-runner.js"] });
});

test("depth comes from the reader on each use and PI_CODING_AGENT_DIR moves the sheet", () => {
  let flag = 0;
  const settings = defaultSettings(() => flag, "/tmp/pi-agent-x");
  expect(settings.depth).toBe(0);
  flag = 2;
  expect(settings.depth).toBe(2);
  expect(settings.agentDir).toBe("/tmp/pi-agent-x");
});

test("with no directory given, the agent directory is Pi's own, read on each use, as --agent-dir sets it after the extension loads", () => {
  const saved = process.env.PI_CODING_AGENT_DIR;
  try {
    delete process.env.PI_CODING_AGENT_DIR;
    const settings = defaultSettings(() => 0);
    expect(settings.agentDir).toBe(join(homedir(), ".pi", "agent"));
    expect(defaultSettings(() => 0, "").agentDir).toBe(join(homedir(), ".pi", "agent"));
    process.env.PI_CODING_AGENT_DIR = "/tmp/pi-agent-late";
    expect(settings.agentDir).toBe("/tmp/pi-agent-late");
    process.env.PI_CODING_AGENT_DIR = "~/pi-profile";
    expect(settings.agentDir).toBe(join(homedir(), "pi-profile"));
  } finally {
    if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = saved;
  }
});

test.each(["minimax", "minimax-cn"])("MiniMax aliases stay on %s across Pi catalog versions", (provider) => {
  const settings = defaultSettings(() => 0);
  const parent = `${provider}/parent`;
  const catalog = { find: (p, id) => p === provider && id === "MiniMax-M4" ? { id } : undefined };
  const oldCatalog = { find: () => undefined };
  expect(resolveModel("fable", settings, undefined, parent, catalog)).toBe(`${provider}/MiniMax-M4`);
  expect(resolveModel("fable", settings, undefined, parent, oldCatalog)).toBe(`${provider}/MiniMax-M3`);
  expect(resolveModel("opus", settings, undefined, parent, catalog)).toBe(`${provider}/MiniMax-M3`);
  for (const alias of ["sonnet", "haiku"]) {
    expect(resolveModel(alias, settings, undefined, parent, catalog)).toBe(`${provider}/MiniMax-M3.1-Flash`);
  }
  const sheet = parseSheet("pi models: fable=custom/model");
  expect(resolveModel("fable", settings, sheet, parent, catalog)).toBe("custom/model");
});

test.each(["github-copilot", "github-copilot-compat"])("Claude aliases stay on %s instead of falling back to anthropic", (provider) => {
  const settings = defaultSettings(() => 0);
  const parent = `${provider}/gpt-6.1-sol`;
  const catalog = { find: () => undefined };
  for (const [alias, id] of [["opus", "claude-opus-5.5"], ["fable", "claude-fable-5.1"], ["sonnet", "claude-sonnet-5.5"], ["haiku", "claude-haiku-5.5"]]) {
    expect(resolveModel(alias, settings, undefined, parent, catalog)).toBe(`${provider}/${id}`);
  }
  // A catalog that lists Fable 5.2 gets it; Pi 1.5.1's Copilot catalog stops at 5.1.
  const newer = { find: (p, id) => (p === provider && id === "claude-fable-5.2" ? { id } : undefined) };
  expect(resolveModel("fable", settings, undefined, parent, newer)).toBe(`${provider}/claude-fable-5.2`);
  expect(resolveModel("opus", settings, parseSheet("pi models: opus=custom/model"), parent, catalog)).toBe("custom/model");
});

test.each(["openai", "openai-codex"])("OpenAI aliases prefer the 6.2 model in %s when its catalog lists it", (provider) => {
  const settings = defaultSettings(() => 0);
  const parent = `${provider}/parent`;
  for (const [alias, preferred, fallback] of [
    ["opus", "gpt-6.2-sol", "gpt-6.1-sol"], ["sonnet", "gpt-6.2-sol", "gpt-6.1-sol"], ["fable", "gpt-6.2-astra", "gpt-6-astra"],
  ]) {
    const catalog = { find: (p, id) => p === provider && id === preferred ? { id } : undefined };
    expect(resolveModel(alias, settings, undefined, parent, catalog)).toBe(`${provider}/${preferred}`);
    expect(resolveModel(alias, settings, undefined, parent, { find: () => undefined })).toBe(`${provider}/${fallback}`);
    expect(resolveModel(alias, settings, parseSheet(`pi models: ${alias}=custom/model`), parent, catalog)).toBe("custom/model");
  }
});

test("only an exact pi ask tool: off line turns the ask tool off", () => {
  expect(parseSheet("bug-fix: opus\r\npi ask tool: off\r\n").askToolOff).toBe(true);
  for (const sheet of ["bug-fix: opus\n", "pi ask tool: on\n", "pi ask tool: off \n", "ask tool: off\n", "session hook: off\n"]) {
    expect({ sheet, off: parseSheet(sheet).askToolOff }).toEqual({ sheet, off: false });
  }
});

test("only an exact pi agent tools: off line turns the agent tools off", () => {
  expect(parseSheet("bug-fix: opus\r\npi agent tools: off\r\n").agentToolsOff).toBe(true);
  for (const sheet of ["bug-fix: opus\n", "pi agent tools: on\n", "pi agent tools: off \n", "agent tools: off\n", "pi ask tool: off\n"]) {
    expect({ sheet, off: parseSheet(sheet).agentToolsOff }).toEqual({ sheet, off: false });
  }
});

test("a pi agent limit: line with a whole number of 1 or more caps the agents, and the last one wins", () => {
  expect(parseSheet("bug-fix: opus\r\npi agent limit: 3\r\n").agentLimit).toBe(3);
  expect(parseSheet("pi agent limit: 3\npi agent limit: 12\n").agentLimit).toBe(12);
  for (const sheet of ["bug-fix: opus\n", "pi agent limit: 0\n", "pi agent limit: -1\n", "pi agent limit: 2.5\n", "pi agent limit: 3 \n", "pi agent limit: three\n", "agent limit: 3\n"]) {
    expect({ sheet, limit: parseSheet(sheet).agentLimit }).toEqual({ sheet, limit: undefined });
  }
});

test("only an exact pi skills: compact line leaves the principle skills out of the listing", () => {
  expect(parseSheet("bug-fix: opus\r\npi skills: compact\r\n").skillsCompact).toBe(true);
  for (const sheet of ["bug-fix: opus\n", "pi skills: full\n", "pi skills: compact \n", "skills: compact\n", "pi agent tools: off\n"]) {
    expect({ sheet, compact: parseSheet(sheet).skillsCompact }).toEqual({ sheet, compact: false });
  }
});

test("only exact pi agent host: lines turn on the hc and t3 agent hosts, and both can be on", () => {
  expect(parseSheet("bug-fix: opus\r\npi agent host: hc\r\n")).toMatchObject({ hcHost: true, t3Host: false });
  expect(parseSheet("pi agent host: t3\npi agent host: hc\n")).toMatchObject({ hcHost: true, t3Host: true });
  for (const sheet of ["bug-fix: opus\n", "pi agent host: rpc\n", "pi agent host: hc \n", "pi agent host: T3\n", "agent host: t3\n", "pi agent tools: off\n"]) {
    expect({ sheet, ...parseSheet(sheet) }).toMatchObject({ sheet, hcHost: false, t3Host: false });
  }
});

test("only an exact pi agent host: orca line runs agents in Orca terminals", () => {
  expect(parseSheet("bug-fix: opus\r\npi agent host: orca\r\n").orcaHost).toBe(true);
  expect(parseSheet("pi agent host: hc\npi agent host: orca\n")).toMatchObject({ hcHost: true, orcaHost: true });
  for (const sheet of ["bug-fix: opus\n", "pi agent host: hc\n", "pi agent host: orca \n", "agent host: orca\n", "pi agent host: Orca\n"]) {
    expect({ sheet, orca: parseSheet(sheet).orcaHost }).toEqual({ sheet, orca: false });
  }
});

test("only an exact pi agent host: rex line runs agents in Rex tabs", () => {
  expect(parseSheet("bug-fix: opus\r\npi agent host: rex\r\n").rexHost).toBe(true);
  for (const sheet of ["bug-fix: opus\n", "pi agent host: orca\n", "pi agent host: rex \n", "agent host: rex\n", "pi agent host: Rex\n"]) {
    expect({ sheet, rex: parseSheet(sheet).rexHost }).toEqual({ sheet, rex: false });
  }
});

test("only an exact pi agent host: tmux line runs agents in tmux panes", () => {
  expect(parseSheet("bug-fix: opus\r\npi agent host: tmux\r\n").tmuxHost).toBe(true);
  for (const sheet of ["bug-fix: opus\n", "pi agent host: rex\n", "pi agent host: tmux \n", "agent host: tmux\n", "pi agent host: Tmux\n"]) {
    expect({ sheet, tmux: parseSheet(sheet).tmuxHost }).toEqual({ sheet, tmux: false });
  }
});

test("only an exact pi agent host: wt line runs agents in Windows Terminal panes", () => {
  expect(parseSheet("bug-fix: opus\r\npi agent host: wt\r\n").wtHost).toBe(true);
  for (const sheet of ["bug-fix: opus\n", "pi agent host: tmux\n", "pi agent host: wt \n", "pi agent host: windows-terminal\n", "pi agent host: WT\n"]) {
    expect({ sheet, wt: parseSheet(sheet).wtHost }).toEqual({ sheet, wt: false });
  }
});

test("an agent file loads as pstack:<name> with its body and model, and an effort is checked against models.json", () => {
  const root = mkdtempSync(join(tmpdir(), "pstack-agents-"));
  try {
    const models = { available: [], efforts: ["low"], pi: { fallback: "anthropic", models: {} } };
    writeFileSync(join(root, "models.json"), JSON.stringify(models));
    mkdirSync(join(root, "agents"));
    writeFileSync(join(root, "agents", "slow.md"), "---\nmodel: opus\n---\nbody\n");
    const settings = { pluginRoot: root, modelsFile: join(root, "models.json"), agentDir: root };
    expect(loadAgentTypes(settings).get("pstack:slow")).toEqual({ file: join(root, "agents", "slow.md"), body: "body", model: "opus" });
    expect(checkEffort("low", settings)).toBe("low");
    expect(() => checkEffort("medium", settings)).toThrow('effort "medium" is not one of low');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(!chmodDeniesReads)("a sheet in a directory that cannot be searched reads as absent until it can", () => {
  const dir = mkdtempSync(join(tmpdir(), "pstack-sheet-"));
  try {
    writeFileSync(join(dir, "pstack-models.md"), "session hook: off\n");
    chmodSync(dir, 0o000);
    expect(readSheet(dir)).toBeUndefined();
    chmodSync(dir, 0o700);
    expect(readSheet(dir)).toMatchObject({ hookOff: true });
  } finally {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

// A directory with an agent sheet and, where the test makes one, a git
// repository with a committed sheet. The agent sheet loses to the committed
// one whenever the working directory can name the repository root.
function sheetDirs() {
  const dir = mkdtempSync(join(tmpdir(), "pstack-project-sheet-"));
  const agent = join(dir, "agent");
  mkdirSync(agent, { recursive: true });
  writeFileSync(join(agent, "pstack-models.md"), "pi models: opus=agent/model\n");
  const repo = join(dir, "repo");
  mkdirSync(join(repo, ".claude"), { recursive: true });
  writeFileSync(join(repo, ".claude", "pstack-models.md"), "pi models: opus=project/model\n");
  return { dir, agent, repo };
}

test("a sheet committed at the git root replaces the agent sheet, from a subdirectory", () => {
  const { dir, agent, repo } = sheetDirs();
  try {
    expect(spawnSync("git", ["init", "-q", repo]).status).toBe(0);
    const deep = join(repo, "sub", "deep");
    mkdirSync(deep, { recursive: true });
    expect(readSheet(agent, deep)?.piModels.get("opus")).toBe("project/model");
    expect(readSheet(agent, repo)?.piModels.get("opus")).toBe("project/model");
    // Without a working directory the agent sheet stands, as before.
    expect(readSheet(agent)?.piModels.get("opus")).toBe("agent/model");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "win32")("repeated reads for one working directory run git once and reread the sheet", () => {
  const { dir, agent, repo } = sheetDirs();
  const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  const bin = join(dir, "bin");
  const log = join(dir, "git-calls.log");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh\necho call >> '${log}'\nexec '${realGit}' "$@"\n`);
  chmodSync(join(bin, "git"), 0o755);
  const path = process.env.PATH;
  try {
    expect(spawnSync(realGit, ["init", "-q", repo]).status).toBe(0);
    process.env.PATH = `${bin}:${path}`;
    expect(readSheet(agent, repo)?.piModels.get("opus")).toBe("project/model");
    writeFileSync(join(repo, ".claude", "pstack-models.md"), "pi models: opus=edited/model\n");
    expect(readSheet(agent, repo)?.piModels.get("opus")).toBe("edited/model");
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
  } finally {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "win32")("a git call that times out is not cached, so the next read for that directory finds the sheet at the git root", () => {
  const { dir, agent, repo } = sheetDirs();
  const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  const bin = join(dir, "bin");
  const hung = join(dir, "hung");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh\n[ -e '${hung}' ] || { : > '${hung}'; exec sleep 60; }\nexec '${realGit}' "$@"\n`);
  chmodSync(join(bin, "git"), 0o755);
  const path = process.env.PATH;
  try {
    expect(spawnSync(realGit, ["init", "-q", repo]).status).toBe(0);
    const deep = join(repo, "sub");
    mkdirSync(deep);
    process.env.PATH = `${bin}:${path}`;
    expect(readSheet(agent, deep)?.piModels.get("opus")).toBe("agent/model");
    expect(readSheet(agent, deep)?.piModels.get("opus")).toBe("project/model");
  } finally {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test("the same subdirectory discovers the project sheet after git init", () => {
  const { dir, agent, repo } = sheetDirs();
  try {
    const sub = join(repo, "sub");
    mkdirSync(sub);
    expect(readSheet(agent, sub)?.piModels.get("opus")).toBe("agent/model");
    expect(spawnSync("git", ["init", "-q", repo]).status).toBe(0);
    expect(readSheet(agent, sub)?.piModels.get("opus")).toBe("project/model");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a working directory that is not a repository checks itself, then the agent sheet", () => {
  const { dir, agent, repo } = sheetDirs();
  try {
    // No git init: the directory itself is the root, as in the session hook.
    expect(readSheet(agent, repo)?.piModels.get("opus")).toBe("project/model");
    rmSync(join(repo, ".claude", "pstack-models.md"));
    expect(readSheet(agent, repo)?.piModels.get("opus")).toBe("agent/model");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a committed sheet in UTF-16 LE reads like a user's sheet", () => {
  const { dir, agent, repo } = sheetDirs();
  try {
    writeFileSync(join(repo, ".claude", "pstack-models.md"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("pi models: opus=wide/model\n", "utf16le")]));
    expect(readSheet(agent, repo)?.piModels.get("opus")).toBe("wide/model");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
