// The SessionStart hook on Windows, through the shell each runtime starts it
// with, and with no sh and no PowerShell on PATH. Muse spawns its argv with no
// shell, Codex substitutes the plugin root into its command text and runs it
// through cmd when no PowerShell exists, Claude Code runs its command through
// Git Bash, GitHub Copilot runs the hook's powershell field, Antigravity runs
// its command through cmd, and Vibe runs its command in Git Bash, PowerShell,
// or a sandboxed session's cmd.exe.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { MUSE_HOOKS, OBLIGED, sessionHookOffIn, sheetReadersIn, windowsSessionStart } from "../tools/runtimes.mjs";
import { sessionHookOffCases } from "./session-hook-off.mjs";
import { roleCases, sessionHookValues, sheetCasesFor, writeSheet } from "./session-hook-sheets.mjs";

const TESTS = "tests/session-hook-windows.test.mjs";
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const pluginRoot = fileURLToPath(new URL("../plugins/pstack/", import.meta.url));
const read = (rel) => readFileSync(join(pluginRoot, rel), "utf8");
const hookOf = (file) => JSON.parse(read(file)).hooks.SessionStart[0].hooks[0];
const codex = hookOf(JSON.parse(read(".codex-plugin/plugin.json")).hooks);
const claude = hookOf("hooks/hooks.json");
const muse = MUSE_HOOKS.find((hook) => hook.id === "session-start").command;
const agy = JSON.parse(read("hooks.json"))["pstack-routing"].SessionStart[0].command;
const agyMandate = read("hooks/session-start-agy.md").trimEnd();
const agySheetNote = read("hooks/session-start-agy-sheet.md").trimEnd();
const agyIgnoredNote = read("hooks/session-start-agy-ignored.md").trimEnd();
const vibe = Bun.TOML.parse(read("vibe/ai.mistral.vibe/hooks.toml")).hooks[0].command;
const mandate = read("hooks/session-start-context.md");
// The hook drops the mandate's final newline in Vibe's JSON.
const vibeContext = { hook_specific_output: { additional_context: mandate.replace(/\n$/, "") } };
const museMandate = read("hooks/session-start-muse.md");
// The note as the hook prints it, line ending included.
const museSheetNote = read("hooks/session-start-muse-sheet.md");
const models = JSON.parse(read("models.json"));
const close = "</EXTREMELY_IMPORTANT>";
const asText = (text) => text.replace(/\n$/, "");
const copilotSheetNote = asText(read("hooks/session-start-copilot-sheet.md"));
const copilotSetupNote = asText(read("hooks/session-start-copilot-setup.md"));

// GitHub Copilot is the one runtime whose declared Windows form gives Windows
// a command of its own: the hook's powershell field. Every other node hook
// runs its one command on every OS.
const row = (name) => OBLIGED.find((subject) => subject.name === name);
const windowsCommand = (name) => windowsSessionStart(row(name), (file) => readFileSync(join(repoRoot, file), "utf8"));
const copilotPowerShell = (event) => JSON.parse(read("hooks/copilot-hooks.json")).hooks[event][0].hooks[0].powershell;

// CI's Windows job sets this, so a platform check that misfires fails there
// instead of skipping every test.
const required = process.env.PSTACK_REQUIRE_WINDOWS_HOOK === "1";
const onWindows = process.platform === "win32" || required;
const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
const nodeDir = onWindows ? dirname(spawnSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).stdout.trim()) : "";
const gitBash = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
const hasGitBash = existsSync(gitBash) || required;
const windowsPowerShell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

// Vibe 3.2 passes a PowerShell hook one -Command argument behind a prelude
// that sets UTF-8 output, and starts it in the plugin root.
const vibePrelude = "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding; ";
const vibeShells = {
  "Windows PowerShell": () => windowsPowerShell,
  "PowerShell 7": () => join(process.env.ProgramFiles ?? "C:\\Program Files", "PowerShell", "7", "pwsh.exe"),
};

// A plugin copy under a path with spaces, a user profile, and the hook's
// environment: node and System32 on PATH, which holds cmd and no PowerShell.
// `via` is the shell the runtime starts the command with.
function run({ via, command, sheet, sheetAt, env = {}, context }) {
  const fixture = mkdtempSync(join(tmpdir(), "pstack windows hook "));
  try {
    const plugin = join(fixture, "plugin with spaces");
    const profile = join(fixture, "user profile");
    for (const dir of ["hooks", "skills/setup-pstack/scripts"]) cpSync(join(pluginRoot, dir), join(plugin, dir), { recursive: true });
    if (context !== undefined) writeFileSync(join(plugin, "hooks/session-start-context.md"), context);
    if (sheet !== undefined && sheet !== null) {
      const path = sheetAt({ profile, fixture });
      mkdirSync(dirname(path), { recursive: true });
      writeSheet(path, sheet);
    }
    const base = {
      SystemRoot: systemRoot,
      PATH: `${nodeDir};${join(systemRoot, "System32")}`,
      PATHEXT: process.env.PATHEXT,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      USERPROFILE: profile,
      HOME: join(fixture, "other home"),
      CLAUDE_PLUGIN_ROOT: plugin,
      COPILOT_PLUGIN_ROOT: plugin,
      MUSE_PLUGIN_ROOT: plugin,
      PLUGIN_ROOT: plugin,
    };
    const vars = { ...base, ...(typeof env === "function" ? env({ profile, fixture, plugin }) : env) };
    for (const name of Object.keys(vars)) if (vars[name] === undefined) delete vars[name];
    const text = typeof command === "string" ? command.replaceAll(/\$\{[A-Z_]+_PLUGIN_ROOT\}/g, plugin) : command;
    const spawn = (program, args, options = {}) => spawnSync(program, args, { cwd: plugin, env: vars, ...options });
    const result = {
      cmd: () => spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", text], { windowsVerbatimArguments: true }),
      // Claude Code and Git Bash Vibe sessions: bash expands the plugin root itself.
      bash: () => spawn(gitBash, ["-c", command]),
      // GitHub Copilot runs a hook's powershell field in PowerShell.
      powershell: () => spawn(windowsPowerShell, ["-NoProfile", "-EncodedCommand", Buffer.from(command, "utf16le").toString("base64")]),
      argv: () => spawn(text[0], text.slice(1)),
    }[via]();
    if (result.error) throw result.error;
    return { status: result.status, out: result.stdout.toString("utf8"), err: result.stderr.toString("utf8") };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

// Vibe in a PowerShell session, as Vibe builds the command line. Only the
// shell's folder, System32, and node's folder are on PATH, so no sh or Git.
function runVibePowerShell(shell, options) {
  const executable = vibeShells[shell]();
  const argv = ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", vibePrelude + vibe];
  return run({
    ...options,
    via: "argv",
    command: [executable, ...argv],
    env: (paths) => ({ PATH: `${dirname(executable)};${nodeDir};${join(systemRoot, "System32")}`, ...(typeof options.env === "function" ? options.env(paths) : options.env) }),
  });
}

const inProfile = (...rel) => ({ profile }) => join(profile, ...rel);
const parsed = (r) => {
  expect({ status: r.status, err: r.err }).toEqual({ status: 0, err: "" });
  return r.out.trim() ? JSON.parse(r.out) : "";
};

const PANEL = "claude-opus-5, gpt-5.5 @xhigh, gemini-3.8-flash";
const roleLines = (set = {}) =>
  models.roles.map(({ role, models: tier }) => `${role}: ${role in set ? set[role] : tier === "panel" ? PANEL : "claude-sonnet-5"}`);
const fullSheet = (lines) => ["# pstack model overrides", "", ...lines, "session hook: on", ""].join("\n");

// Each runtime's command as it runs on Windows, with the sheet in its place.
const runners = {
  "Claude Code": (sheet, env) => run({ via: "bash", command: claude.command, sheet, sheetAt: inProfile(".claude", "pstack-models.md"), env }),
  Codex: (sheet, env) => run({ via: "cmd", command: codex.command, sheet, sheetAt: inProfile(".codex", "pstack-models.md"), env }),
  "GitHub Copilot": (sheet, env) => run({ via: "powershell", command: windowsCommand("GitHub Copilot"), sheet, sheetAt: inProfile(".copilot", "pstack-models.md"), env }),
  Muse: (sheet, env) => run({ via: "argv", command: muse, sheet, sheetAt: inProfile(".config", "muse", "pstack-models.md"), env }),
  Antigravity: (sheet, env) => run({ via: "cmd", command: agy, sheet, sheetAt: inProfile(".gemini", "config", "pstack-models.md"), env }),
  // A sandboxed agent-server session runs the command through cmd.exe, which every Windows has.
  Vibe: (sheet, env) => run({ via: "cmd", command: vibe, sheet, sheetAt: inProfile(".vibe", "pstack-models.md"), env }),
};

describe.skipIf(!onWindows)("Windows SessionStart hook without PowerShell", () => {
  test("the hook environment cannot find PowerShell", () => {
    const where = spawnSync(join(systemRoot, "System32", "where.exe"), ["powershell", "pwsh"], {
      env: { SystemRoot: systemRoot, PATH: `${nodeDir};${join(systemRoot, "System32")}`, PATHEXT: process.env.PATHEXT },
    });
    expect(where.status).not.toBe(0);
  });

  test("Codex's command runs through cmd and injects the mandate", () => {
    expect(runners.Codex()).toEqual({ status: 0, out: mandate, err: "" });
  });

  test("CODEX_HOME takes precedence over USERPROFILE, and an empty one falls back", () => {
    const sheetAt = ({ fixture }) => join(fixture, "codex home", "pstack-models.md");
    const codexHome = ({ fixture }) => ({ CODEX_HOME: join(fixture, "codex home") });
    expect(run({ via: "cmd", command: codex.command, sheet: "session hook: off\r\n", sheetAt, env: codexHome }).out).toBe("");
    expect(runners.Codex("session hook: off\n", { CODEX_HOME: "" }).out).toBe("");
  });

  // A cloud session starts with an empty home, so no user sheet survives it.
  for (const [label, value, off] of sessionHookValues) {
    test(`Codex ${off ? "injects nothing" : "injects the mandate"} when PSTACK_SESSION_HOOK is ${label} and no sheet exists`, () => {
      expect(runners.Codex(undefined, { PSTACK_SESSION_HOOK: value })).toEqual({ status: 0, out: off ? "" : mandate, err: "" });
    });
  }

  test("PSTACK_SESSION_HOOK=off wins over a sheet with session hook: on", () => {
    expect(runners.Codex("session hook: on\n", { PSTACK_SESSION_HOOK: "off" }).out).toBe("");
  });

  test("writes UTF-8 context byte for byte", () => {
    const context = "Routing context: 中文 café 🚀";
    expect(run({ via: "cmd", command: codex.command, context })).toEqual({ status: 0, out: context, err: "" });
  });

  test("fails on an unknown runtime", () => {
    const r = run({ via: "cmd", command: codex.command.replace(/ codex$/, " cursor") });
    expect({ status: r.status, out: r.out, err: r.err.trimEnd() }).toEqual({
      status: 2, out: "", err: "session-start.mjs: unknown runtime 'cursor' (expected agy, claude, codex, copilot, muse, or vibe)",
    });
  });

  test("Muse's argv runs with no shell and injects the mandate", () => {
    expect(runners.Muse()).toEqual({ status: 0, out: museMandate, err: "" });
  });

  for (const { name, sheet, roles } of roleCases) {
    test(`Muse adds ${roles.length ? roles.join(", ") : "no role lines"} for a sheet with ${name}`, () => {
      const out = roles.length ? `${museMandate}\n${museSheetNote}${roles.join("\n")}\n` : museMandate;
      expect(runners.Muse(sheet)).toEqual({ status: 0, out, err: "" });
    });
  }

  // Muse's agent is never told to read the sheet, so off keeps the role lines.
  for (const { name, sheet, roles } of roleCases) {
    test(`Muse with PSTACK_SESSION_HOOK off adds ${roles.length ? roles.join(", ") : "no role lines"} without the mandate for a sheet with ${name}`, () => {
      const out = roles.length ? `${museSheetNote}${roles.join("\n")}\n` : "";
      expect(runners.Muse(sheet, { PSTACK_SESSION_HOOK: "off" })).toEqual({ status: 0, out, err: "" });
    });
  }

  test("Muse reads XDG_CONFIG_HOME, and finds the profile without a USERPROFILE variable", () => {
    const sheetAt = ({ fixture }) => join(fixture, "xdg", "muse", "pstack-models.md");
    expect(run({ via: "argv", command: muse, sheet: "session hook: off\n", sheetAt, env: ({ fixture }) => ({ XDG_CONFIG_HOME: join(fixture, "xdg") }) }).out).toBe("");
    expect(runners.Muse(undefined, { USERPROFILE: undefined })).toEqual({ status: 0, out: museMandate, err: "" });
  });

  // Antigravity runs its command through cmd in the plugin root. Its agent
  // cannot read the sheet, so off keeps the role lines.
  test.each([
    ["the mandate alone without a sheet", undefined, undefined, false, []],
    ["the sheet's role lines after the mandate", Buffer.from("\ufeffbug-fix: pro\r\ninterrogate reviewers: flash_lite, inherit\r\n", "utf16le"), undefined, false, ["bug-fix: pro", "interrogate reviewers: flash_lite, inherit"]],
    ["the role lines without the mandate under the sheet opt-out", "bug-fix: pro\r\nsession hook: off\r\n", undefined, true, ["bug-fix: pro"]],
    ["the role lines without the mandate under PSTACK_SESSION_HOOK=off", "bug-fix: pro\r\n", "off", true, ["bug-fix: pro"]],
    ["{} when off leaves nothing", "session hook: off\r\n", undefined, true, []],
  ])("Antigravity's command injects %s", (_, sheet, sessionHook, off, roles) => {
    const parts = off ? [] : [agyMandate];
    if (roles.length) parts.push(`${agySheetNote}\n${roles.join("\n")}`);
    const out = parsed(runners.Antigravity(sheet, { PSTACK_SESSION_HOOK: sessionHook }));
    expect(out).toEqual(parts.length ? { injectSteps: [{ systemMessage: { systemMessage: parts.join("\n\n") } }] } : {});
  });

  test.skipIf(!hasGitBash)("Claude Code's command runs through Git Bash", () => {
    expect(runners["Claude Code"]()).toEqual({ status: 0, out: mandate, err: "" });
    expect(runners["Claude Code"]("session hook: off\n").out).toBe("");
  });
});

// GitHub Copilot runs a hook's powershell field on Windows in place of its
// command, with the plugin root in PowerShell's environment.
describe.skipIf(!onWindows)("Windows Copilot hooks", () => {
  const context = (sheet, env) => parsed(runners["GitHub Copilot"](sheet, env)).additionalContext;
  const copilotContext = (...blocks) => {
    const at = mandate.indexOf(close);
    const notes = [asText(read("hooks/session-start-copilot.md")), ...blocks].join("\n\n");
    return `${mandate.slice(0, at)}\n${notes}\n${asText(mandate.slice(at))}\n`;
  };

  test("adds setup's note when no sheet exists", () => {
    expect(context()).toBe(copilotContext(copilotSetupNote));
  });

  test("a valid sheet adds every role line, in models.json order, from UTF-8 or UTF-16 LE", () => {
    const lines = [...roleLines(), "default effort: high"];
    const want = copilotContext(`${copilotSheetNote}\n\n${lines.join("\n")}`);
    expect(context(fullSheet(lines))).toBe(want);
    expect(context(Buffer.from(`\uFEFF${fullSheet(lines).replaceAll("\n", "\r\n")}`, "utf16le"))).toBe(want);
  });

  // The agent's own read of the sheet asks for path access, so off keeps a
  // valid sheet's role lines and drops the mandate and the Copilot notes.
  test("with the session hook off, a valid sheet injects its role lines alone", () => {
    const lines = [...roleLines(), "default effort: high"];
    const want = `${copilotSheetNote}\n\n${lines.join("\n")}\n`;
    expect(context(fullSheet([...lines, "session hook: off"]))).toBe(want);
    expect(context(fullSheet(lines), { PSTACK_SESSION_HOOK: "off" })).toBe(want);
  });

  test("with the session hook off, an invalid sheet or no sheet injects nothing", () => {
    expect(runners["GitHub Copilot"](fullSheet([...roleLines({ "bug-fix": "" }), "session hook: off"]))).toEqual({ status: 0, out: "", err: "" });
    expect(runners["GitHub Copilot"](undefined, { PSTACK_SESSION_HOOK: "off" })).toEqual({ status: 0, out: "", err: "" });
  });

  test("the PreToolUse hook exits 0 with no decision, so Copilot's permission flow decides", () => {
    expect(run({ via: "powershell", command: copilotPowerShell("PreToolUse") })).toEqual({ status: 0, out: "", err: "" });
  });
});

// On Windows, Vibe reads VIBE_HOME as Path(value).expanduser().resolve(). Each
// case gives the VIBE_HOME value for the sheet's folder and the profile's
// folder that holds the sheet. Folder names that start with t and n catch a
// backslash read as an escape. The hook runs in the plugin root on the
// fixture's drive, which a root-relative value names.
const elsewhere = (profile) => join(profile, "..", "tvibe home", "nested");
const vibeHomes = [
  ["USERPROFILE\\.vibe when VIBE_HOME is relative", () => "relative-home", (profile) => join(profile, ".vibe")],
  ["a drive-letter VIBE_HOME written with backslashes", (dir) => dir, elsewhere],
  ["a drive-letter VIBE_HOME written with forward slashes", (dir) => dir.replaceAll("\\", "/"), elsewhere],
  ["a ~ VIBE_HOME", () => "~", (profile) => profile],
  ["a ~\\ VIBE_HOME", () => "~\\tvibe\\nested", (profile) => join(profile, "tvibe", "nested")],
  ["a ~/ VIBE_HOME", () => "~/tvibe/nested", (profile) => join(profile, "tvibe", "nested")],
  ["a VIBE_HOME rooted on the current drive with a backslash", (dir) => dir.slice(2), elsewhere],
  ["a VIBE_HOME rooted on the current drive with a slash", (dir) => dir.slice(2).replaceAll("\\", "/"), elsewhere],
  ["a UNC VIBE_HOME", (dir) => `\\\\localhost\\${dir[0]}$${dir.slice(2)}`, elsewhere],
];
const vibeOptions = (value, sheetDir) => ({
  sheet: "session hook: off\n",
  sheetAt: ({ profile }) => join(sheetDir(profile), "pstack-models.md"),
  env: ({ profile }) => {
    const dir = sheetDir(profile);
    const home = value(dir);
    // The UNC case needs the runner's administrative share; fail here, not in the hook, when it has none.
    if (home.startsWith("\\\\")) expect(existsSync(join(home, "pstack-models.md"))).toBe(true);
    return { VIBE_HOME: home };
  },
});

describe.skipIf(!onWindows)("Windows Vibe SessionStart hook", () => {
  test("injects the mandate through cmd.exe, Git Bash, and PowerShell", () => {
    expect(parsed(runners.Vibe())).toEqual(vibeContext);
    if (hasGitBash) expect(parsed(run({ via: "bash", command: vibe }))).toEqual(vibeContext);
    expect(parsed(runVibePowerShell("Windows PowerShell", {}))).toEqual(vibeContext);
  });

  test.each(vibeHomes)("reads the sheet through cmd.exe from %s", (_, value, sheetDir) => {
    expect(run({ via: "cmd", command: vibe, ...vibeOptions(value, sheetDir) })).toEqual({ status: 0, out: "", err: "" });
  });

  test.each(vibeHomes)("reads the sheet through Windows PowerShell from %s", (_, value, sheetDir) => {
    expect(runVibePowerShell("Windows PowerShell", vibeOptions(value, sheetDir))).toEqual({ status: 0, out: "", err: "" });
  });

  // Git Bash turns an environment value that starts with one slash into a
  // path under Git's install folder before node starts, so the hook cannot
  // see `/vibe` as Vibe does. That one form is left to cmd.exe and PowerShell.
  describe.skipIf(!hasGitBash)("in Git Bash", () => {
    test.each(vibeHomes.filter(([name]) => !name.endsWith("current drive with a slash")))("reads the sheet from %s", (_, value, sheetDir) => {
      expect(run({ via: "bash", command: vibe, ...vibeOptions(value, sheetDir) })).toEqual({ status: 0, out: "", err: "" });
    });
  });

  test.skipIf(!existsSync(vibeShells["PowerShell 7"]()) && !required)("injects the mandate through PowerShell 7", () => {
    expect(parsed(runVibePowerShell("PowerShell 7", {}))).toEqual(vibeContext);
  });
});

// The shared sheet cases, run through each runtime's command as Windows starts
// it. The cases name too few roles to be a valid Copilot sheet, so each
// injecting Copilot case gets setup's note and each off one prints nothing.
// Their only role lines, `bug-fix: configured-model` and one holding a NUL,
// are a usable Muse line and no Antigravity tier, so off keeps the first on
// Muse, and Antigravity names bug-fix as ignored.
const sheetChecks = {
  "Claude Code": (sheet, off) => expect(runners["Claude Code"](sheet)).toEqual({ status: 0, out: off ? "" : mandate, err: "" }),
  Codex: (sheet, off) => expect(runners.Codex(sheet)).toEqual({ status: 0, out: off ? "" : mandate, err: "" }),
  "GitHub Copilot": (sheet, off) => {
    const out = parsed(runners["GitHub Copilot"](sheet));
    if (off) expect(out).toBe("");
    else expect(out.additionalContext).toEndWith(`\n\n${copilotSetupNote}\n${asText(mandate.slice(mandate.indexOf(close)))}\n`);
  },
  Muse: (sheet, off) => {
    const result = runners.Muse(sheet);
    if (off) {
      const saved = typeof sheet === "string" && /^bug-fix: configured-model\r?$/m.test(sheet) ? `${museSheetNote}bug-fix: configured-model\n` : "";
      expect(result).toEqual({ status: 0, out: saved, err: "" });
    } else {
      expect({ status: result.status, injected: result.out.startsWith(museMandate), err: result.err }).toEqual({ status: 0, injected: true, err: "" });
    }
  },
  Antigravity: (sheet, off) => {
    const parts = off ? [] : [agyMandate];
    if (typeof sheet === "string" && /^bug-fix: /m.test(sheet)) parts.push(`${agyIgnoredNote}\nbug-fix`);
    expect(parsed(runners.Antigravity(sheet))).toEqual(parts.length ? { injectSteps: [{ systemMessage: { systemMessage: parts.join("\n\n") } }] } : {});
  },
  Vibe: (sheet, off) => expect(parsed(runners.Vibe(sheet))).toEqual(off ? "" : vibeContext),
};

// Runs on every platform, so a reader enrolled here without a runner fails
// before any Windows runner sees it.
test("every reader that names this file runs the sheet cases here", () => {
  expect(sheetReadersIn(TESTS).map((reader) => reader.runtime).sort()).toEqual(Object.keys(sheetChecks).sort());
});

// The suites below run on Windows only, so this reads Copilot's command where a
// pull request from any platform runs: a hook source that drops or moves it fails here.
test("GitHub Copilot's hook source holds its powershell command", () => {
  expect(windowsCommand("GitHub Copilot")).toBe(copilotPowerShell("SessionStart"));
});

for (const { runtime, file } of sheetReadersIn(TESTS)) {
  const skip = !onWindows || (runtime === "Claude Code" && !hasGitBash);
  describe.skipIf(skip)(`Windows ${runtime} SessionStart hook, through ${file.split("/").at(-1)}`, () => {
    for (const { name, sheet, off } of sheetCasesFor(runtime, file, TESTS)) {
      test(`${off ? "leaves out the mandate" : "injects the context"} when the sheet has ${name}`, () => sheetChecks[runtime](sheet, off));
    }
  });
}

// What `session hook: off` does through each Windows command of its own,
// against the form the row declares.
const offRuns = {
  "GitHub Copilot": {
    run: (sheet) => {
      const out = parsed(runners["GitHub Copilot"](sheet ?? undefined));
      return out === "" ? "" : (out.additionalContext ?? "");
    },
    mandate: mandate.slice(0, mandate.indexOf(close)),
    sheet: `${roleLines().join("\n")}\n`,
    roles: [copilotSheetNote, ...roleLines()],
  },
};

test("every row that names this file for its session hook off cases runs them here", () => {
  expect(Object.keys(offRuns).sort()).toEqual(sessionHookOffIn(TESTS).sort());
});

describe.skipIf(!onWindows)("Windows session hook: off", () => {
  for (const [runtime, config] of Object.entries(offRuns)) sessionHookOffCases(runtime, TESTS, config);
});

// VS Code's Local agent reads hooks/hooks.json as a Claude Code plugin. On
// Windows, with ComSpec set to cmd.exe, its hook executor runs the hook's
// windows field, else powershell, else command, through
// `powershell.exe -Command`, and warns the user on the first turn about any
// exit code other than 0 or 2.
function runVSCodeLocalHook() {
  const fixture = mkdtempSync(join(tmpdir(), "pstack windows vscode hook "));
  try {
    const plugin = join(fixture, "plugin with spaces");
    cpSync(join(pluginRoot, "hooks"), join(plugin, "hooks"), { recursive: true });
    const raw = claude.windows ?? claude.powershell ?? claude.command;
    // VS Code quotes a plugin root with spaces as a PowerShell literal.
    const command = raw.replace(/(["']?)\$\{CLAUDE_PLUGIN_ROOT\}([\w./\\~:-]*)\1/g, (_, _quote, rest) => `'${`${plugin}${rest}`.replaceAll("'", "''")}'`);
    const env = {
      SystemRoot: systemRoot,
      PATH: `${nodeDir};${join(systemRoot, "System32")};${join(systemRoot, "System32", "WindowsPowerShell", "v1.0")}`,
      PATHEXT: process.env.PATHEXT,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      USERPROFILE: join(fixture, "user profile"),
      CLAUDE_PLUGIN_ROOT: plugin,
      POWERSHELL_UPDATECHECK: "Off",
    };
    const result = spawnSync("powershell.exe", ["-ExecutionPolicy", "Bypass", "-NoProfile", "-NoLogo", "-Command", command], {
      env,
      input: JSON.stringify({ hook_event_name: "SessionStart", source: "new" }),
      encoding: "utf8",
    });
    if (result.error) throw result.error;
    return { status: result.status, out: result.stdout, err: result.stderr };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

describe.skipIf(!onWindows)("Windows VS Code Local SessionStart hook", () => {
  test("exits 0 with no output, so the first Local turn shows no hook warning and the routing rule stays the only mandate", () => {
    expect(runVSCodeLocalHook()).toEqual({ status: 0, out: "", err: "" });
  });
});
