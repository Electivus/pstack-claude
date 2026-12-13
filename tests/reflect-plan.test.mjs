// Exercise the installed entry point with synthetic transcripts only.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "../plugins/pstack/skills/reflect/scripts/plan-review.mjs");
const jsonl = (rows) => rows.map((r) => typeof r === "string" ? r : JSON.stringify(r)).join("\n") + "\n";
const read = (path) => readFileSync(path, "utf8");
let home;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "reflect plan ")));
  mkdirSync(join(home, "sessions"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function file(name, rows) {
  const path = join(home, name + ".jsonl");
  writeFileSync(path, jsonl(rows));
  return path;
}

function run(...args) {
  return spawnSync("node", [cli, ...args], {
    cwd: home, encoding: "utf8", env: { ...process.env, TMPDIR: home, CODEX_HOME: home, CODEX_THREAD_ID: "main", PI_CODING_AGENT_DIR: home, PI_SESSION_FILE: args[0] },
  });
}

function plan(...args) {
  const result = run(...args);
  expect(result.stderr).not.toContain("PRIVATE");
  if (result.status !== 0) throw new Error(result.stderr);
  expect(result.stdout).not.toContain("PRIVATE");
  const summary = JSON.parse(result.stdout);
  const { directory, parts, reviewers } = summary;
  expect(reviewers).toBe(parts <= 1 ? 0 : Math.min(parts, 3));
  if (process.platform !== "win32") expect(statSync(directory).mode & 0o077).toBe(0);
  const manifest = JSON.parse(read(join(directory, "plan.json")));
  const pages = Array.from({ length: parts }, (_, i) => {
    const path = join(directory, (i + 1) + ".jsonl");
    expect(statSync(path).size).toBeLessThanOrEqual(96 * 1024);
    return read(path).trimEnd().split("\n").map((s) => JSON.parse(s));
  });
  return { ...summary, manifest, pages, rows: pages.flat() };
}

const user = (content) => ({ type: "user", message: { content } });
test("one small review covers parent and child once, through two compactions, with source lines", () => {
  const parent = file("parent", [user("before"), { ...user("first"), isCompactSummary: true }, "bad line", { ...user("second"), isCompactSummary: true }, user("after")]);
  const child = file("child", [{ type: "assistant", message: { content: [{ type: "thinking", thinking: "hidden" }, { type: "tool_use", name: "read", input: { path: "PRIVATE" } }] } }]);
  const p = plan(parent, child, child);
  expect(p.reviewers).toBe(0);
  expect(p.compactions).toBe(2);
  expect(p.gaps).toBe(1);
  expect(p.rows.map((r) => [r.source, r.line])).toEqual([[1, 1], [1, 2], [1, 4], [1, 5], [2, 1]]);
  expect(p.rows.at(-1).text).toContain("PRIVATE");
  expect(JSON.stringify(p.rows)).not.toContain("hidden");
});

test("split a long main session and a single oversized result, pack small children together, cap the reviewers", () => {
  const huge = "é日😀\n".repeat(38000);
  const main = file("long", [user("before"), user(huge), user("after")]);
  const children = Array.from({ length: 4 }, (_, i) => file("agent" + i, [user("child " + i)]));
  const p = plan(main, ...children);
  expect(p.reviewers).toBe(3);
  expect(p.rows.filter((r) => r.source === 1 && r.line === 2).map((r) => r.text).join("")).toBe(huge);
  expect(p.pages.at(-1).map((r) => r.text)).toEqual(["child 0", "child 1", "child 2", "child 3"]);
  expect(p.rows.filter((r) => r.text === "after")).toHaveLength(1);
});

test("Pi selects the active branch, including tool results before compaction", () => {
  const main = file("pi", [
    { type: "session", version: 3, cwd: home, id: "pi" },
    { type: "message", id: "a", message: { role: "user", content: "start" } },
    { type: "message", id: "b", parentId: "a", message: { role: "assistant", content: [{ type: "toolCall", name: "read", arguments: {} }] } },
    { type: "message", id: "c", parentId: "b", message: { role: "toolResult", content: [{ type: "text", text: "retry" }] } },
    { type: "message", id: "d", parentId: "c", message: { role: "user", content: "discard".repeat(50000) } },
    { type: "compaction", id: "e", parentId: "c", summary: "summary" },
    { type: "message", id: "f", parentId: "e", message: { role: "user", content: "end" } },
  ]);
  const p = plan(main);
  expect(p.reviewers).toBe(0);
  expect(p.compactions).toBe(1);
  expect(p.rows.map((r) => r.line)).toEqual([2, 3, 4, 6, 7]);
  expect(p.rows[2].text).toContain("retry");
});

const agents = (owner) => join(home, "pstack", owner, "agents");
const piMessage = (content, role = "user") => ({ type: "message", message: { role, content } });
const piAgent = (owner, sessionId, status = "completed") => ({
  type: "custom", customType: "pstack-agents", data: { status, agent: { sessionDir: agents(owner), sessionId } },
});

function piSession(id, entries, { owner, parentSession, timestamp } = {}) {
  const dir = owner ? agents(owner) : join(home, "custom sessions");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `2026-12-12T10-11-12-000Z_${id}.jsonl`);
  writeFileSync(path, jsonl([
    { type: "session", version: 3, cwd: home, id, parentSession, timestamp },
    ...entries.map(([time, record], i) => ({
      id: String(time), timestamp: new Date(time * 1000).toISOString(), parentId: i ? String(entries[i - 1][0]) : null, ...record,
    })),
  ]));
  return path;
}

test("Pi plans the active fork's recorded runs, not later work in the same child file", () => {
  const prefix = [[1, piMessage("opening")], [2, piAgent("original", "child", "running")], [4, piAgent("original", "child")]];
  const parentSession = piSession("original", [...prefix, [5, piMessage("unrelated")]]);
  const fork = piSession("fork", [
    ...prefix, [6, { type: "compaction", summary: "summary" }], [7, piAgent("fork", "abandoned")],
    [10, { ...piAgent("original", "child", "running"), parentId: "6" }], [12, piAgent("original", "child")], [13, piMessage("after")],
  ], { parentSession, timestamp: new Date(5000).toISOString() });
  const child = piSession("child", [
    [3, piMessage("inherited")], [8, piMessage("other session")], [11, piMessage("fork resume")], [15, piMessage("late")],
  ], { owner: "original" });
  const p = plan(fork, child, child);
  expect(p.rows.map((r) => [r.source, r.line, r.text])).toEqual([
    [1, 2, "opening"], [1, 5, "summary"], [1, 9, "after"], [2, 2, "inherited"], [2, 4, "fork resume"],
  ]);
  expect(p.gaps).toBe(0);
  expect(p.reviewers).toBe(0);
});

test("Pi bounds an unfinished inherited run at the fork and reports undated evidence", () => {
  const prefix = [[1, piMessage("opening")], [2, piAgent("source", "child", "running")], [3.5, piMessage("waiting")]];
  const parentSession = piSession("source", [...prefix, [8, piAgent("source", "child")]]);
  const fork = piSession("fork", [...prefix, [9, piMessage("local")]], { parentSession, timestamp: new Date(4000).toISOString() });
  piSession("child", [
    [3, piMessage("inherited")], [5, { ...piMessage("unknown"), timestamp: undefined }], [7, piMessage("past fork")],
  ], { owner: "source" });
  const p = plan(fork);
  expect(p.rows.map((r) => r.text)).toEqual(["opening", "waiting", "local", "inherited"]);
  expect(p.manifest.gaps).toMatchObject([{ line: 3 }]);
});

test("Pi cuts a running child at a tree switch or fork even if restoration records a later stop", () => {
  const prefix = [[1, piMessage("opening")], [2, piAgent("source", "child", "running")], [4, piMessage("waiting")]];
  const source = piSession("source", [
    ...prefix, [5, piAgent("source", "child")], [6, piAgent("source", "child", "running")], [8, piAgent("source", "child")],
    [10, { ...piMessage("local"), parentId: "4" }],
  ]);
  const fork = (at) => piSession("fork" + at, [...prefix, [9, piAgent("source", "child", "stopped")], [10, piMessage("local")]], {
    parentSession: source, timestamp: new Date(at).toISOString(),
  });
  piSession("child", [[3, piMessage("inherited")], [7, piMessage("other branch only")]], { owner: "source" });
  for (const main of [source, fork(4500), fork(8500)]) {
    const p = plan(main);
    expect(p.rows.map((r) => r.text)).toEqual(["opening", "waiting", "local", "inherited"]);
    expect(p.gaps).toBe(0);
  }
});

test("Pi keeps the original branch point when a clone flattens a tree or recreates a label", () => {
  const shared = [[1, piMessage("opening")], [2, piAgent("source", "child", "running")], [4, piMessage("waiting")]];
  const branch = [10, { ...piMessage("new branch"), parentId: "4" }];
  const source = piSession("source", [
    ...shared, [5, piAgent("source", "child")], [6, piAgent("source", "child", "running")], [8, piAgent("source", "child")],
    branch, [11, { type: "label", targetId: "4", label: "bookmark" }],
  ]);
  piSession("child", [[3, piMessage("inherited")], [7, piMessage("unrelated", "toolResult")]], { owner: "source" });
  const clone = (id, extra, parentSession = source) => piSession(id, [
    ...shared, extra, [13, piAgent("source", "child", "stopped")], [14, piMessage("review")],
  ], { parentSession, timestamp: new Date(12000).toISOString() });
  const tree = clone("tree", branch);
  const label = clone("labeled", [11.5, { type: "label", targetId: "4", label: "bookmark" }]);
  for (const file of [tree, label, clone("again", branch, tree)]) {
    const p = plan(file);
    expect(p.rows.filter((r) => r.source === 2).map((r) => r.text)).toEqual(["inherited"]);
    expect(p.gaps).toBe(0);
  }
});

test("Pi recovers nested tool output once, even without the opening prompt in context", () => {
  const main = piSession("main", [[1, piMessage("before")], [8, piAgent("main", "child")], [9, { type: "compaction", summary: "summary" }]]);
  piSession("child", [
    [2, piMessage("child")], [3, piAgent("child", "grand", "running")], [5, piAgent("child", "grand")],
    [6, piAgent("child", "abandoned")], [7, { ...piMessage("kept"), parentId: "5" }],
  ], { owner: "main" });
  piSession("grand", [[4, piMessage("result", "toolResult")]], { owner: "child" });
  piSession("abandoned", [[6, piMessage("unrelated")]], { owner: "child" });
  const p = plan(main);
  expect(p.rows.map((r) => r.text)).toEqual(["before", "summary", "child", "kept", "result"]);
  expect(p.gaps).toBe(0);
  expect(p.reviewers).toBe(0);
});

test("Pi reports each unavailable or unverifiable child once without reading unrelated sessions", () => {
  const main = piSession("main", [
    [1, piMessage("opening")], [2, piAgent("main", "missing", "running")], [3, piAgent("main", "missing")],
    [4, piAgent("unrelated", "outside")], [5, piAgent("main", "renamed")],
  ]);
  piSession("outside", [[2, piMessage("PRIVATE")]], { owner: "unrelated" });
  const wrong = piSession("renamed", [[2, piMessage("PRIVATE")]], { owner: "main" });
  writeFileSync(wrong, read(wrong).replace('"id":"renamed"', '"id":"wrong"'));
  const p = plan(main);
  expect(p.rows.map((r) => r.text)).toEqual(["opening"]);
  expect(p.gaps).toBe(3);
  expect(JSON.stringify(p.manifest.gaps)).not.toContain("PRIVATE");
});

const row = (type, payload) => ({ type, payload });
const message = (text) => row("response_item", { type: "message", role: "user", content: [{ type: "input_text", text }] });
const spawn = (id) => row("event_msg", { type: "item_completed", item: { type: "SubAgentActivity", kind: "started", agent_thread_id: id } });
function rollout(id, records, meta = {}, name = id, base = 0) {
  const header = row("session_meta", { id, cwd: home, ...meta });
  const path = file("sessions/rollout-2026-12-12T10-11-12-" + name, [header, ...records].map((r, i) => ({
    timestamp: new Date(1000 * (base + i)).toISOString(), ordinal: base + i, ...r,
  })));
  const db = new Database(join(home, "state_5.sqlite"));
  db.run("CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, rollout_path TEXT)");
  db.run("INSERT OR REPLACE INTO threads VALUES (?, ?)", id, path);
  db.close();
  return path;
}

test("Codex follows both spawn formats, skips copied history and model internals, and reports missing children", () => {
  rollout("main", [message("start"), spawn("child"), spawn("missing"), row("compacted", { message: "summary", replacement_history: [message("copied")] }),
    row("response_item", { type: "reasoning", encrypted_content: "hidden" }), message("end")]);
  rollout("child", [message("copied"), message("own"), row("event_msg", { type: "collab_agent_spawn_end", sender_thread_id: "child", new_thread_id: "grandchild" })],
    { parent_thread_id: "main", subagent_history_start_ordinal: 2 });
  rollout("grandchild", [row("response_item", { type: "custom_tool_call_output", output: [{ type: "input_text", text: "PRIVATE" }, { type: "encrypted_content", text: "hidden" }] })],
    { source: { subagent: { thread_spawn: { parent_thread_id: "child" } } } });
  const p = plan("--codex");
  expect(p.compactions).toBe(1);
  expect(p.rows.map((r) => r.text)).toEqual(["start", "summary", "end", "own", "PRIVATE"]);
  expect(p.gaps).toBe(1);
  expect(JSON.stringify(p.manifest.gaps)).toContain("missing");
});

test("Codex uses the indexed replacement and the physical fork boundary, even for inherited agents", () => {
  const source = rollout("origin", [message("pré"), spawn("agent"), message("later"), spawn("late")], {}, "origin_old");
  const offset = Buffer.byteLength(read(source).split("\n").slice(0, 3).join("\n") + "\n");
  rollout("origin", [message("new branch")]);
  rollout("agent", [message("inherited"), message("before fork"), message("after fork")], { parent_thread_id: "origin" });
  rollout("late", [message("unrelated")], { parent_thread_id: "origin" });
  rollout("main", [message("retired")]);
  rollout("main", [message("current")], { forked_from_id: "origin", history_base: { thread_id: "old", end_ordinal_exclusive: 3, end_byte_offset: offset } }, "main_new", 3);
  const p = plan("--codex");
  expect(p.rows.map((r) => r.text)).toEqual(["pré", "current", "inherited", "before fork"]);
  expect(p.gaps).toBe(0);
});

test("Codex rejects an unrelated workspace, wrong parent, and invalid root without leaking data", () => {
  rollout("main", [message("ok"), spawn("other"), spawn("wrong")]);
  rollout("other", [message("PRIVATE")], { parent_thread_id: "main", cwd: tmpdir() });
  rollout("wrong", [message("PRIVATE")], { parent_thread_id: "someone" });
  const p = plan("--codex");
  expect(p.gaps).toBe(2);
  expect(p.rows.map((r) => r.text)).toEqual(["ok"]);
  const before = readdirSync(home);
  rollout("main", [message("PRIVATE")], { id: "wrong" });
  const bad = run("--codex");
  expect(bad.status).toBe(1);
  expect(bad.stdout).toBe("");
  expect(readdirSync(home)).toEqual(before);
});

test("the combined size switches a small parent and several small children to two assignments", () => {
  const parent = file("main", [user("m".repeat(54000))]);
  const a = file("a", [user("a".repeat(26000))]);
  const b = file("b", [user("b".repeat(26000))]);
  const p = plan(parent, a, b);
  expect(p.reviewers).toBe(2);
  expect(p.pages.map((page) => [...new Set(page.map((r) => r.source))])).toEqual([[1], [2, 3]]);
});

test("Codex follows V1 call IDs and durable agent events, without treating other tool output as a spawn", () => {
  const call = (name, call_id) => row("response_item", { type: "function_call", name, call_id });
  const result = (call_id, agent_id) => row("response_item", { type: "function_call_output", call_id, output: JSON.stringify({ agent_id }) });
  const legacy = row("event_msg", { type: "sub_agent_activity", kind: "started", agent_thread_id: "legacy" });
  const collab = row("event_msg", { type: "item_completed", item: {
    type: "CollabAgentToolCall", sender_thread_id: "main", tool: "spawn_agent", receiver_thread_ids: ["v1"],
  } });
  rollout("main", [message("start"), call("spawn_agent", "a"), call("read", "b"), result("b", "other"), result("a", "child"), legacy, collab, spawn("child")]);
  for (const id of ["v1", "legacy", "child", "other"]) rollout(id, [message(id)], { parent_thread_id: "main" });
  const p = plan("--codex");
  expect(p.rows.filter((r) => r.kind === "user").map((r) => r.text)).toEqual(["start", "child", "legacy", "v1"]);
});

test("Codex rejects a fork that cuts a record or disagrees with the ordinal, without leaving evidence behind", () => {
  const source = rollout("origin", [message("PRIVATE")]);
  const end = statSync(source).size;
  for (const [bytes, ordinal] of [[end - 1, 2], [end, 1], [end, 3]]) {
    rollout("main", [message("current")], {
      forked_from_id: "origin",
      history_base: { thread_id: "origin", end_ordinal_exclusive: ordinal, end_byte_offset: bytes },
    }, "main", 2);
    const r = run("--codex");
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).not.toContain("PRIVATE");
    expect(readdirSync(home).filter((name) => name.startsWith("pstack-reflect-"))).toEqual([]);
  }
});

test("Codex reads a compressed archived child from the state index", () => {
  rollout("main", [message("start")]);
  const path = rollout("archive", [message("archived")], { parent_thread_id: "main" });
  mkdirSync(join(home, "archived_sessions"));
  const archive = join(home, "archived_sessions", "rollout-archive.jsonl.zst");
  writeFileSync(archive, Bun.zstdCompressSync(readFileSync(path)));
  rmSync(path);
  const db = new Database(join(home, "state_5.sqlite"));
  db.run("UPDATE threads SET rollout_path = ? WHERE id = 'archive'", archive);
  db.run("CREATE TABLE thread_spawn_edges(parent_thread_id TEXT, child_thread_id TEXT)");
  db.run("INSERT INTO thread_spawn_edges VALUES ('main', 'archive')");
  db.close();
  const p = plan("--codex");
  expect(p.rows.map((r) => r.text)).toEqual(["start", "archived"]);
  expect(p.gaps).toBe(0);
});

test("an incomplete nested Pi result and an unreadable child stay visible as gaps", () => {
  const parent = file("parent", [
    { type: "session", version: 3, cwd: home, id: "pi" },
    { type: "message", id: "a", message: { role: "toolResult", nestedCalls: { calls: [{ name: "read" }], complete: false }, content: "partial" } },
  ]);
  const p = plan(parent, file("other", [{ type: "internal" }]), join(home, "missing.jsonl"));
  expect(p.rows.map((r) => r.kind)).toEqual(["nestedTool", "toolResult"]);
  expect(p.gaps).toBe(3);
  expect(p.manifest.gaps.map((g) => g.reason)).toContain("incomplete nested calls");
});
