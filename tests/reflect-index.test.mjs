import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { NestedCallRecorder } from "../plugins/node_modules/@earendil-works/pi-coding-agent/dist/core/nested-tool-calls.js";
import { SessionManager } from "../plugins/node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js";

const script = fileURLToPath(new URL("../plugins/pstack/skills/reflect/scripts/index-transcript.mjs", import.meta.url));
const user = (content, fields = {}) => ({ type: "user", message: { role: "user", content }, ...fields });
const assistant = (...content) => ({ type: "assistant", message: { role: "assistant", content } });
const text = (value) => ({ type: "text", text: value });
const tool = (name) => ({ type: "tool_use", name, input: { command: "omit this input" } });

function run(...args) {
  return spawnSync("node", [script, ...args], { encoding: "utf8" });
}

test("indexes prompts, compactions and tool calls by source line", () => {
  const dir = mkdtempSync(join(tmpdir(), "reflect index "));
  try {
    const transcript = join(dir, "session 'notes'.jsonl");
    const records = [
      JSON.stringify({ type: "summary", summary: "session label" }),
      JSON.stringify(user("<local-command-stdout>command output</local-command-stdout>")),
      JSON.stringify(user("Which work should we defer?\u2028Why?")),
      "",
      JSON.stringify(assistant(tool("Bash"), tool("Read"), tool("Bash"))),
      JSON.stringify(user([{ type: "tool_result", content: "omit this result" }])),
      JSON.stringify(user("injected reminder", { isMeta: true })),
      JSON.stringify({ type: "system", subtype: "compact_boundary" }),
      JSON.stringify(user("Earlier work", { isCompactSummary: true })),
      '{"type":',
      JSON.stringify(assistant(text("ordinary reply"), tool("Read"), tool("mcp__notes__search"))),
      JSON.stringify(user([text("<command-message>reflect</command-message>"), text("Decide what comes next.")])),
      JSON.stringify(user("<task-notification>\n<task-id>a1</task-id>\n</task-notification>")),
      JSON.stringify(user("Background agent finished", { origin: { kind: "task-notification" } })),
      JSON.stringify(user([text("[Request interrupted by user for tool use]")])),
    ];
    writeFileSync(transcript, records.join("\r\n"));

    const result = run(transcript);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split("\n").map((line) => JSON.parse(line))).toEqual([
      { type: "prompt", line: 3, text: "Which work should we defer?\u2028Why?" },
      { type: "compaction", line: 9, text: "Earlier work" },
      { type: "prompt", line: 12, text: "<command-message>reflect</command-message>\nDecide what comes next." },
      {
        type: "totals",
        lines: 15,
        malformedLines: 1,
        tools: [
          { name: "Bash", count: 2, firstLine: 5, lastLine: 5 },
          { name: "Read", count: 2, firstLine: 5, lastLine: 11 },
          { name: "mcp__notes__search", count: 1, firstLine: 11, lastLine: 11 },
        ],
      },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function piSession(dir) {
  const session = SessionManager.create(join(dir, "workspace"), join(dir, "sessions"), { id: "indexed" });
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const calls = (...names) =>
    session.appendMessage({
      role: "assistant",
      content: [text("ordinary reply"), ...names.map((name, index) => ({ type: "toolCall", id: `call-${index}`, name, arguments: { command: "omit this input" } }))],
      api: "sample",
      provider: "sample",
      model: "sample",
      usage,
      stopReason: "toolUse",
      timestamp: 1,
    });
  const result = (toolName, fields = {}) =>
    session.appendMessage({ role: "toolResult", toolCallId: "call-0", toolName, content: [text("omit this result")], isError: false, timestamp: 1, ...fields });
  return { session, calls, result };
}

// The record Pi leaves on a tool result for the calls that tool made to other tools.
function nestedCalls(...names) {
  const recorder = new NestedCallRecorder();
  names.forEach((name, index) => {
    const call = { type: "toolCall", id: `call-0/${index + 1}`, name, arguments: { path: "omit this input" } };
    recorder.finish(recorder.start(call), false, "");
  });
  return recorder.snapshot();
}

test("indexes the branch of a Pi session that ends at its last entry", () => {
  const dir = mkdtempSync(join(tmpdir(), "reflect-index-pi-"));
  try {
    const { session, calls, result } = piSession(dir);

    session.appendModelChange("sample", "sample");
    const opening = session.appendMessage({ role: "user", content: "Which work should we defer?", timestamp: 1 });
    const firstCalls = calls("bash", "read", "bash");
    const kept = result("bash");
    session.appendMessage({ role: "user", content: "an abandoned prompt", timestamp: 1 });
    calls("write", "bash");
    session.branchWithSummary(kept, "The other branch wrote a file.");
    session.appendMessage({ role: "bashExecution", command: "git status", output: "clean", exitCode: 0, cancelled: false, truncated: false, timestamp: 1 });
    session.appendCustomMessageEntry("sample-notice", "Background agent finished", true);
    const compaction = session.appendCompaction("Earlier work", kept, 1000);
    const later = session.appendMessage({ role: "user", content: [text("Decide what comes next."), text("Then stop.")], timestamp: 1 });
    const lastCalls = calls("read", "mcp__notes__search");

    const transcript = session.getSessionFile();
    const rows = readFileSync(transcript, "utf8").trimEnd().split("\n");
    const lineOf = (id) => rows.findIndex((row) => JSON.parse(row).id === id) + 1;
    appendFileSync(transcript, '{"type":"mess');

    const index = run(transcript);
    expect(index.stderr).toBe("");
    expect(index.status).toBe(0);
    expect(index.stdout.trim().split("\n").map((line) => JSON.parse(line))).toEqual([
      { type: "prompt", line: lineOf(opening), text: "Which work should we defer?" },
      { type: "compaction", line: lineOf(compaction), text: "Earlier work" },
      { type: "prompt", line: lineOf(later), text: "Decide what comes next.\nThen stop." },
      {
        type: "totals",
        lines: rows.length + 1,
        malformedLines: 1,
        tools: [
          { name: "bash", count: 2, firstLine: lineOf(firstCalls), lastLine: lineOf(firstCalls) },
          { name: "read", count: 2, firstLine: lineOf(firstCalls), lastLine: lineOf(lastCalls) },
          { name: "mcp__notes__search", count: 1, firstLine: lineOf(lastCalls), lastLine: lineOf(lastCalls) },
        ],
      },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("counts the calls a Pi tool made to other tools apart from the model's own", () => {
  const dir = mkdtempSync(join(tmpdir(), "reflect-index-nested-"));
  try {
    const { session, calls, result } = piSession(dir);
    session.appendMessage({ role: "user", content: "Which files did the script read?", timestamp: 1 });
    const firstCalls = calls("codemode", "read");
    const kept = result("codemode", { nestedCalls: nestedCalls("read", "bash", "read") });
    calls("codemode");
    result("codemode", { nestedCalls: nestedCalls("write") });
    session.branchWithSummary(kept, "The other branch wrote a file.");
    result("read");
    const lastCalls = calls("codemode");
    const cut = nestedCalls(...Array(300).fill("grep"));
    const cutResult = result("codemode", { nestedCalls: cut });
    expect(cut.complete).toBe(false);

    const transcript = session.getSessionFile();
    const rows = readFileSync(transcript, "utf8").trimEnd().split("\n");
    const lineOf = (id) => rows.findIndex((row) => JSON.parse(row).id === id) + 1;

    const index = run(transcript);
    expect(index.stderr).toBe("");
    expect(index.status).toBe(0);
    expect(JSON.parse(index.stdout.trim().split("\n").at(-1))).toEqual({
      type: "totals",
      lines: rows.length,
      malformedLines: 0,
      tools: [
        { name: "codemode", count: 2, firstLine: lineOf(firstCalls), lastLine: lineOf(lastCalls) },
        { name: "read", count: 1, firstLine: lineOf(firstCalls), lastLine: lineOf(firstCalls) },
      ],
      nestedTools: [
        { name: "read", count: 2, firstLine: lineOf(kept), lastLine: lineOf(kept) },
        { name: "bash", count: 1, firstLine: lineOf(kept), lastLine: lineOf(kept) },
        { name: "grep", count: cut.calls.length, firstLine: lineOf(cutResult), lastLine: lineOf(cutResult) },
      ],
      nestedIncomplete: { count: 1, firstLine: lineOf(cutResult), lastLine: lineOf(cutResult) },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Pi's bash tool gives the shell a socket as stdout, as spawnSync does here.
// Ending a socket shuts it down for every process that holds it.
const posix = process.platform === "win32" ? test.skip : test;
posix("leaves stdout open for the command chained after it", () => {
  const dir = mkdtempSync(join(tmpdir(), "reflect-index-chained-"));
  try {
    const transcript = join(dir, "session.jsonl");
    writeFileSync(transcript, `${JSON.stringify(user("Which work should we defer?"))}\n`);
    const stdoutIsSocket = `node -e 'console.log(require("node:fs").fstatSync(1).isSocket())'`;
    const chained = spawnSync("sh", ["-c", `${stdoutIsSocket}; node "$0" "$1"; echo "exit=$?"`, script, transcript], { encoding: "utf8" });
    const lines = chained.stdout.trim().split("\n");
    expect(lines[0]).toBe("true");
    expect(lines.at(-1)).toBe("exit=0");
    expect(chained.status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("refuses a format it does not read instead of printing an empty index", () => {
  const dir = mkdtempSync(join(tmpdir(), "reflect-index-unknown-"));
  try {
    const samples = {
      "codex.jsonl": [{ type: "session_meta", payload: { id: "sample" } }, { type: "response_item", payload: { type: "function_call", name: "shell" } }],
      "copilot.jsonl": [{ type: "session.start", data: {} }, { type: "user.message", data: { content: "Which work should we defer?" } }],
      "empty.jsonl": [],
    };
    for (const [name, records] of Object.entries(samples)) {
      const transcript = join(dir, name);
      writeFileSync(transcript, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
      const index = run(transcript);
      expect(index.stderr).toContain(`${name} is not a Claude Code transcript or a Pi session`);
      expect(index.status).toBe(1);
      expect(index.stdout).toBe("");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reports usage and unreadable transcripts without a successful index", () => {
  const usage = run();
  expect(usage.status).toBe(2);
  expect(usage.stderr).toContain("usage: index-transcript.mjs");
  expect(usage.stdout).toBe("");

  const dir = mkdtempSync(join(tmpdir(), "reflect-index-missing-"));
  try {
    const missing = run(join(dir, "missing.jsonl"));
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("missing.jsonl");
    expect(missing.stdout).toBe("");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
