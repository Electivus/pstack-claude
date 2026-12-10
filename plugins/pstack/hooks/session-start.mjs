// The SessionStart hook for every runtime that runs one. Each runtime's hooks
// file passes its own name; MiniMax Code runs Claude Code's hooks file, so it
// is known by the MINIMAX_PLUGIN_ROOT it sets.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { modelOf, parseSheet, readSheet, ROLES, sessionHookOff, trim } from "../skills/setup-pstack/scripts/sheet.mjs";

const hooks = dirname(fileURLToPath(import.meta.url));
const file = (name) => readFileSync(join(hooks, name));
// The file's text without its final newline.
const text = (name) => file(name).toString("utf8").replace(/\n$/, "");
// The file's text ending in one newline, as a line-by-line copy prints it.
const lines = (name) => `${text(name)}\n`;
const isFile = (path) => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

// A sheet committed with the project replaces the user's in that project.
// Claude Code may start in a subdirectory, so look at the repository root.
function claudeSheet() {
  const user = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "pstack-models.md");
  const project = process.env.CLAUDE_PROJECT_DIR;
  if (!project) return user;
  let root = project;
  try {
    const top = execFileSync("git", ["-C", project, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    root = top.replace(/\n+$/, "");
  } catch {}
  const shared = join(root, ".claude", "pstack-models.md");
  return isFile(shared) ? shared : user;
}

// GitHub Copilot parses stdout as one JSON object. Its sheet sits outside
// Copilot's path sandbox, so the hook checks the sheet and adds its role lines
// to the mandate inside its closing tag, and the agent never reads the file.
// Only a valid sheet's known role lines reach the context, rebuilt from their
// checked values, so no other text in the sheet does. With the session hook
// off, the context is a valid sheet's note and role lines alone, without the
// mandate or the Copilot notes, and with no valid sheet nothing is printed.
function copilot(sheet, off) {
  const state = sheet && parseSheet(sheet);
  let saved = "";
  if (state && !state.problems.length) {
    saved = `${text("session-start-copilot-sheet.md")}\n`;
    for (const role of ROLES) saved += `\n${role}: ${state.values.get(role)}`;
    if (state.values.has("default effort")) saved += `\ndefault effort: ${state.values.get("default effort")}`;
  }
  let body;
  if (off) {
    if (!saved) return "";
    body = saved;
  } else {
    let notes = text("session-start-copilot.md");
    if (saved) notes += `\n\n${saved}`;
    else {
      if (state) notes += `\n\nsheet invalid: ${state.problems.join("; ")}`;
      notes += `\n\n${text("session-start-copilot-setup.md")}`;
    }
    body = text("session-start-context.md");
    const close = body.indexOf("</EXTREMELY_IMPORTANT>");
    body = close >= 0 ? `${body.slice(0, close)}\n${notes}\n${body.slice(close)}` : `${body}\n${notes}`;
  }
  return `${JSON.stringify({ additionalContext: `${body}\n` })}\n`;
}

// Muse reads stdout as plain context. Its sheet has no include mechanism, so
// the hook adds each usable known role line after the mandate. Unlike the
// Copilot check, a panel of one vendor is fine here: Muse serves one family.
// With the session hook off, the mandate is left out and the role lines stay.
function muse(sheet, off) {
  let out = off ? "" : lines("session-start-muse.md");
  if (!sheet) return out;
  const state = parseSheet(sheet);
  let roles = ROLES.filter((role) => state.usable.has(role)).map((role) => `${role}: ${state.values.get(role)}\n`).join("");
  if (state.effortOk) roles += `default effort: ${state.values.get("default effort")}\n`;
  if (roles) out += `${off ? "" : "\n"}${lines("session-start-muse-sheet.md")}${roles}`;
  return out;
}

// Antigravity parses stdout as one JSON object with injectSteps. Its sheet sits
// behind Antigravity's system protection boundary, so the hook adds the
// sheet's known role lines to the mandate, and the agent never reads the file.
// Only a role whose entries are all invoke_subagent Model values or pstack
// aliases reaches the context, rebuilt from its checked entries, so no other
// text in the sheet does. invoke_subagent takes no reasoning effort, so a known
// effort suffix is dropped before the check. A known role whose line fails it
// is named from ROLES, never from the sheet. With the session hook off, the
// mandate is left out and the rest stays, and with nothing left the output is
// {}, which Antigravity parses as JSON.
const AGY_MODELS = new Set(["inherit", "inherit-parent", "auto", "flash_lite", "flash", "pro"]);
function agy(sheet, off) {
  const parts = off ? [] : [text("session-start-agy.md")];
  const values = sheet ? parseSheet(sheet).values : new Map();
  const kept = [];
  const ignored = [];
  for (const role of ROLES.filter((role) => values.has(role))) {
    const entries = values.get(role).split(",").map((e) => modelOf(trim(e)));
    if (entries.every((e) => AGY_MODELS.has(e))) kept.push(`${role}: ${entries.join(", ")}`);
    else ignored.push(role);
  }
  if (kept.length) parts.push(`${text("session-start-agy-sheet.md")}\n${kept.join("\n")}`);
  if (ignored.length) parts.push(`${text("session-start-agy-ignored.md")}\n${ignored.join("\n")}`);
  if (!parts.length) return "{}\n";
  return `${JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: parts.join("\n\n") } }] })}\n`;
}

// Vibe reads VIBE_HOME as Path(value).expanduser().resolve(). Vibe runs the
// hook in the plugin root, so a relative value other than ~ would name another
// directory than Vibe's; it is ignored. On Windows, ~\ expands as ~/ does, and
// a drive, UNC, or root-relative path (`\vibe`, `/vibe`) is absolute; the hook
// runs on the plugin's drive, which a root-relative path then names.
function vibeSheet() {
  const home = process.env.VIBE_HOME ?? "";
  const windows = process.platform === "win32";
  if (home === "~" || home.startsWith("~/") || (windows && home.startsWith("~\\"))) return join(homedir(), home.slice(1), "pstack-models.md");
  if (windows ? win32.isAbsolute(home) : home.startsWith("/")) return join(home, "pstack-models.md");
  return join(homedir(), ".vibe", "pstack-models.md");
}

// `keepsRoles` marks a hook that injects the sheet's checked role lines with
// the session hook off. Off drops the mandate, and the agent of each of these
// has no other way to the sheet: Antigravity's cannot read it, Muse's is never
// told to, and Copilot's read asks for path access. The others print nothing.
const RUNTIMES = {
  agy: { sheet: () => join(homedir(), ".gemini", "config", "pstack-models.md"), keepsRoles: true, print: agy },
  claude: { sheet: claudeSheet, print: () => file("session-start-context.md") },
  minimax: {
    // MiniMax Code withholds MINIMAX_DATA_DIR from hooks and its bash tool.
    sheet: () => join(homedir(), ".minimax", "pstack-models.md"),
    print: () => file("session-start-minimax.md"),
  },
  codex: {
    sheet: () => join(process.env.CODEX_HOME || join(homedir(), ".codex"), "pstack-models.md"),
    print: () => file("session-start-context.md"),
  },
  copilot: { sheet: () => join(process.env.COPILOT_HOME || join(homedir(), ".copilot"), "pstack-models.md"), keepsRoles: true, print: copilot },
  muse: { sheet: () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "muse", "pstack-models.md"), keepsRoles: true, print: muse },
  // Vibe reads stdout as one JSON object and adds
  // hook_specific_output.additional_context to the session's next user message.
  vibe: {
    sheet: vibeSheet,
    print: () => `${JSON.stringify({ hook_specific_output: { additional_context: text("session-start-context.md") } })}\n`,
  },
};

const name = process.argv[2] === "claude" && process.env.MINIMAX_PLUGIN_ROOT ? "minimax" : process.argv[2];
const runtime = Object.hasOwn(RUNTIMES, name ?? "") ? RUNTIMES[name] : null;
if (!runtime) {
  process.stderr.write(`session-start.mjs: unknown runtime '${process.argv[2] ?? ""}' (expected agy, claude, codex, copilot, muse, or vibe)\n`);
  process.exitCode = 2;
} else {
  // A sheet that is missing or cannot be decoded leaves injection on.
  const sheet = readSheet(runtime.sheet());
  // PSTACK_SESSION_HOOK=off reaches sessions whose home starts empty, such as
  // Claude Code cloud sessions, where no user sheet survives.
  const off = process.env.PSTACK_SESSION_HOOK === "off" || sessionHookOff(sheet);
  process.stdout.write(off && !runtime.keepsRoles ? "" : runtime.print(sheet, off));
}
