// remote-transcript.mjs rebuilds a cloud session's transcript from the pages
// the session API returns. The pages below copy the shapes a Claude Projects
// cloud session returned on 2026-12-11: events keyed by kind, their fields
// under internal_anthropic_catchall, subagent turns in the same stream tagged
// with agent_id, a compaction as a `compact_boundary` system event followed by
// a synthetic summary, and another session's page inside an envelope.
import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scripts = join(import.meta.dir, "../plugins/pstack/skills/reflect/scripts");
const run = (script, ...args) => spawnSync("node", [join(scripts, script), ...args], { encoding: "utf8" });

const fixtures = [];
afterEach(() => {
  for (const root of fixtures.splice(0)) rmSync(root, { recursive: true, force: true });
});
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "remote transcript "));
  fixtures.push(dir);
  return dir;
}

const SESSION = "46ec4081-d320-560f-aeb2-34b6e4d9ba38";
let clock = 0;
const at = () => `2026-12-11T16:03:${String(clock++).padStart(2, "0")}.000000Z`;
const event = (kind, uuid, fields) => ({ created_at: at(), [kind]: { uuid, internal_anthropic_catchall: fields } });
const text = (value) => [{ type: "text", text: value }];
const user = (uuid, content, fields = {}) => event("user", uuid, { message: { role: "user", content }, ...fields });
const assistant = (uuid, name, fields = {}) =>
  event("assistant", uuid, {
    message: { role: "assistant", content: [{ type: "tool_use", id: `toolu_${uuid}`, name, input: {} }] },
    parent_tool_use_id: null,
    session_id: SESSION,
    ...fields,
  });
const result = (uuid, fields = {}) =>
  user(`${uuid}-result`, [{ type: "tool_result", tool_use_id: `toolu_${uuid}`, content: "done" }], { session_id: SESSION, ...fields });
const agent = (id) => ({ agent_id: id, parent_tool_use_id: "toolu_launch", subagent_type: "general-purpose", task_description: id });

function pages() {
  clock = 0;
  const older = [
    { created_at: at(), control_request: { internal_anthropic_catchall: { request: { subtype: "set_permission_mode" } } } },
    user("context", "<session-context>project rules</session-context>", { isSynthetic: true, inbound_origin: "hearth_agent" }),
    user("prompt", "<wake reason=\"mention\">Run the test with subagents</wake>", { inbound_origin: "hearth_human" }),
    event("system", "init", { subtype: "init", session_id: SESSION }),
    assistant("launch", "Agent"),
    user("brief", text("Agent brief: echo A"), { session_id: SESSION, ...agent("a1b05b37720c73038") }),
    assistant("agent-bash", "Bash", agent("a1b05b37720c73038")),
    result("agent-bash", agent("a1b05b37720c73038")),
    user("agent-reminder", text("<system-reminder>Subagent reminder</system-reminder>"), { isSynthetic: true, ...agent("a1b05b37720c73038") }),
    event("system", "agent-boundary", { subtype: "compact_boundary", session_id: SESSION, ...agent("a1b05b37720c73038") }),
    user("agent-summary", text("Subagent summary"), { isSynthetic: true, ...agent("a1b05b37720c73038") }),
    assistant("agent-report", "SubagentHandback", agent("a1b05b37720c73038")),
    result("launch"),
  ];
  const newer = [
    result("launch"),
    user("reminder", text("<system-reminder>The computer is linked.</system-reminder>"), { isSynthetic: true }),
    assistant("before-compact", "Bash", { session_id: "cse_01B94FjMPginRnuxVbyyZng7" }),
    result("before-compact"),
    event("system", "boundary", { subtype: "compact_boundary", compact_metadata: { trigger: "auto", pre_tokens: 399751 }, session_id: SESSION }),
    user("summary", text("This session is being continued from a previous conversation. Summary: earlier work"), { isSynthetic: true }),
    assistant("after-compact", "Read"),
    result("after-compact"),
    user("second", "<wake reason=\"mention\">Now write it up</wake>", { inbound_origin: "hearth_human" }),
  ];
  return { older: { data: older, first_id: "context", last_id: "launch" }, newer: { has_more: true, data: newer, first_id: "launch", last_id: "second" } };
}

// The newest page bare, as a page of this session arrives; the older one in
// the envelope around another session's events.
function writePages(dir) {
  const { older, newer } = pages();
  const newerFile = join(dir, "newer.txt");
  const olderFile = join(dir, "older.txt");
  writeFileSync(newerFile, JSON.stringify({ ccr: newer }));
  writeFileSync(olderFile, ['<other-session nonce="n" untrusted="true">', "Another Claude session's events.", `    ${JSON.stringify({ ccr: older })}`, '</other-session nonce="n">'].join("\n"));
  return [newerFile, olderFile];
}

const records = (path) => readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line));

test("rebuilds the session and each subagent in Claude Code's flat layout", () => {
  const dir = tempDir();
  const out = join(dir, "out");
  const converted = run("remote-transcript.mjs", out, ...writePages(dir));
  expect(converted.stderr).toBe("");
  expect(converted.status).toBe(0);
  const main = join(out, `${SESSION}.jsonl`);
  const child = join(out, SESSION, "subagents", "agent-a1b05b37720c73038.jsonl");
  expect(converted.stdout.trim().split("\n")).toEqual([main, child]);

  const session = records(main);
  expect(session.map((record) => record.uuid)).toEqual([
    "context",
    "prompt",
    "launch",
    "launch-result",
    "reminder",
    "before-compact",
    "before-compact-result",
    "boundary",
    "summary",
    "after-compact",
    "after-compact-result",
    "second",
  ]);
  expect(session.every((record) => record.sessionId === SESSION || record.type === "system")).toBe(true);
  expect(session.find((record) => record.uuid === "context").isMeta).toBe(true);
  expect(session.find((record) => record.uuid === "reminder").isMeta).toBe(true);
  expect(session.find((record) => record.uuid === "summary")).toMatchObject({ isCompactSummary: true });
  expect(session.find((record) => record.uuid === "summary").isMeta).toBeUndefined();
  expect(session.find((record) => record.uuid === "prompt").isMeta).toBeUndefined();

  const subagent = records(child);
  expect(subagent.map((record) => record.uuid)).toEqual(["brief", "agent-bash", "agent-bash-result", "agent-reminder", "agent-boundary", "agent-summary", "agent-report"]);
  expect(subagent.find((record) => record.uuid === "agent-reminder").isMeta).toBe(true);
  expect(subagent.find((record) => record.uuid === "agent-summary")).toMatchObject({ isCompactSummary: true });
  expect(subagent.every((record) => record.isSidechain === true && record.agentId === "a1b05b37720c73038")).toBe(true);
});

test("the reflect scripts read the rebuilt transcript as a local one", () => {
  const dir = tempDir();
  const out = join(dir, "out");
  expect(run("remote-transcript.mjs", out, ...writePages(dir)).status).toBe(0);
  const main = join(out, `${SESSION}.jsonl`);

  const found = run("find-transcript.mjs", out, "Run the test with subagents");
  expect(found.status).toBe(0);
  expect(found.stdout.trim().split("\n")).toEqual([main, join(out, SESSION, "subagents", "agent-a1b05b37720c73038.jsonl")]);

  const childIndex = run("index-transcript.mjs", join(out, SESSION, "subagents", "agent-a1b05b37720c73038.jsonl"));
  expect(childIndex.stdout.trim().split("\n").slice(0, -1).map((line) => JSON.parse(line))).toEqual([
    { type: "prompt", line: 1, text: "Agent brief: echo A" },
    { type: "compaction", line: 6, text: "Subagent summary" },
  ]);

  const index = run("index-transcript.mjs", main);
  expect(index.status).toBe(0);
  const lines = index.stdout.trim().split("\n").map((line) => JSON.parse(line));
  expect(lines.filter((line) => line.type !== "totals")).toEqual([
    { type: "prompt", line: 2, text: '<wake reason="mention">Run the test with subagents</wake>' },
    { type: "compaction", line: 9, text: "This session is being continued from a previous conversation. Summary: earlier work" },
    { type: "prompt", line: 12, text: '<wake reason="mention">Now write it up</wake>' },
  ]);
  expect(lines.at(-1).tools).toEqual([
    { name: "Agent", count: 1, firstLine: 3, lastLine: 3 },
    { name: "Bash", count: 1, firstLine: 6, lastLine: 6 },
    { name: "Read", count: 1, firstLine: 10, lastLine: 10 },
  ]);
});

test("warns when no page reaches the start of the session", () => {
  const dir = tempDir();
  const [newer] = writePages(dir);
  const converted = run("remote-transcript.mjs", join(dir, "out"), newer);
  expect(converted.status).toBe(0);
  expect(converted.stderr).toContain("every page says more events remain");
});

test("refuses a file that holds no page, and pages with no conversation", () => {
  const dir = tempDir();
  const notes = join(dir, "notes.txt");
  writeFileSync(notes, "no page here\n");
  const refused = run("remote-transcript.mjs", join(dir, "out"), notes);
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain("holds no list_events page");

  const empty = join(dir, "empty.json");
  writeFileSync(empty, JSON.stringify({ ccr: { data: [event("system", "s", { subtype: "status" })] } }));
  const nothing = run("remote-transcript.mjs", join(dir, "out"), empty);
  expect(nothing.status).toBe(1);
  expect(nothing.stderr).toContain("no user or assistant event");

  expect(run("remote-transcript.mjs", join(dir, "out")).status).toBe(2);
});
