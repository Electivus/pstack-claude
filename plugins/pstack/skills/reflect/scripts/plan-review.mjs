#!/usr/bin/env node
// Freeze the evidence before dispatch. Only the coordinator needs plan.json.
// Each numbered JSONL file is a separate assignment, with source numbers
// (1-based positions in plan.sources) and the original physical line numbers.
import { createReadStream, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexHistory } from "./codex-history.mjs";
import { isPiHeader, jsonlLines, piAgent, piBranchEntries, piSubagentTranscripts } from "./find-transcript.mjs";

const budget = 96 * 1024;

function makePlan(directory) {
  const sources = [];
  const gaps = [];
  const covered = new Set();
  let parts = 0;
  let compactions = 0;
  let page = "";
  let bytes = 0;
  let childStart;

  function save(name, data) {
    writeFileSync(join(directory, name), data, { flag: "wx", mode: 0o600 });
  }

  function flush() {
    if (!page) return;
    save(++parts + ".jsonl", page);
    page = "";
    bytes = 0;
  }

  // Keep the parent and children together only if the whole review fits.
  function source(path, main, thread) {
    if (!main && childStart === undefined) {
      if (parts) flush();
      childStart = page.length;
    }
    sources.push({ path, main, thread });
    const source = sources.length;
    return (line, kind, text) => {
      if (typeof text !== "string" || !text) return;
      covered.add(source);
      if (kind === "compaction") compactions++;
      // A single tool result can be larger than an assignment. Split it at
      // character boundaries into lines small enough to read individually.
      for (let start = 0; start < text.length;) {
        let end = Math.min(start + 4096, text.length);
        if (end < text.length && /[\uD800-\uDBFF]/u.test(text[end - 1])) end--;
        const record = JSON.stringify({ source, line, kind, text: text.slice(start, end) }) + "\n";
        const size = Buffer.byteLength(record);
        if (bytes + size > budget && childStart) {
          save(++parts + ".jsonl", page.slice(0, childStart));
          page = page.slice(childStart);
          childStart = 0;
          bytes = Buffer.byteLength(page);
        }
        if (bytes + size > budget) flush();
        page += record;
        bytes += size;
        start = end;
      }
    };
  }

  return {
    source, gaps,
    finish() {
      flush();
      if (![...covered].some((n) => sources[n - 1].main)) throw new Error("no readable exchanges in the main history");
      for (const [i, source] of sources.entries()) {
        if (!source.main && !covered.has(i + 1)) gaps.push({ path: source.path, reason: "no readable child exchanges" });
      }
      const reviewers = parts === 1 ? 0 : Math.min(3, parts);
      save("plan.json", JSON.stringify({ sources, parts, reviewers, compactions, gaps }, null, 2) + "\n");
      return { directory, parts, reviewers, compactions, sources: sources.length, gaps: gaps.length };
    },
  };
}

async function* records(path, size) {
  const stream = createReadStream(path, { encoding: "utf8", end: size - 1 });
  let line = 0;
  for await (const raw of jsonlLines(stream)) {
    line++;
    if (!raw.trim()) continue;
    let record;
    try {
      record = JSON.parse(raw);
    } catch {
      // Count a bad line only once, even for a two-pass Pi read.
    }
    yield { record, line };
  }
}

// A fork can resume the same child file as its source. Only the runs
// recorded on this branch belong to it, not intervening or later resumes.
function piRuns({ events, forks }) {
  const runs = [];
  let run;
  for (const { running, time, until, line } of events) {
    if (!Number.isFinite(time)) throw new Error("undated Pi child run");
    if (!running) {
      if (run) run.end = Math.min(run.end, time);
      else if (!runs.length) runs.push({ start: -Infinity, end: time });
      run = undefined;
      continue;
    }
    if (run && time <= run.end) continue;
    let end = until;
    for (const fork of forks) {
      if (fork.line >= line) end = Math.min(end, fork.time);
    }
    if (Number.isNaN(end)) throw new Error("undated Pi branch point");
    run = { start: time, end };
    runs.push(run);
  }
  return runs;
}

// Store just the links on the first pass. A discarded Pi branch can contain
// prompts, agents and compactions the user never saw on the current branch.
async function activeBranch(path, size, gaps, runs) {
  const entries = new Map();
  let leaf;
  let previous;
  for await (const { record, line } of records(path, size)) {
    if (!record) continue;
    if (!leaf && isPiHeader(record)) continue;
    if (typeof record.id !== "string") continue;
    const time = Date.parse(record.timestamp);
    if (runs && !Number.isFinite(time)) gaps.push({ path, line, reason: "undated Pi child entry" });
    const until = runs ? runs.find(({ start, end }) => time >= start && time <= end)?.end : Infinity;
    entries.set(record.id, { id: record.id, parentId: record.parentId, line, until, time, branched: previous !== record.parentId });
    previous = record.id;
    if (until !== undefined) leaf = record.id;
  }
  const active = new Map();
  let parent;
  let branched = false;
  let cutoff = Infinity;
  for (const entry of piBranchEntries(entries, leaf)) {
    if (branched) cutoff = Math.min(cutoff, entry.time);
    if (entry.until !== undefined) active.set(entry.line, { id: entry.id, line: entry.line, time: entry.time, until: Math.min(entry.until, cutoff) });
    branched = entry.branched;
    parent = entry.parentId;
  }
  if (parent != null) gaps.push({ path, reason: "incomplete Pi branch" });
  return active;
}

function content(add, line, kind, blocks) {
  if (typeof blocks === "string") return add(line, kind, blocks);
  if (!Array.isArray(blocks)) return;
  for (const block of blocks) {
    if (block?.type === "text") add(line, kind, block.text);
    if (block?.type === "tool_result") content(add, line, "toolResult", block.content);
    if (block?.type === "tool_use" || block?.type === "toolCall") {
      add(line, "toolCall", JSON.stringify({ name: block.name, input: block.input ?? block.arguments }));
    }
  }
}

async function transcript(path, main, plan, child) {
  const size = statSync(path).size;
  if (!size) throw new Error("empty transcript");
  const piAgents = [];
  let piHeader;
  let active;
  let add;
  for await (const { record, line } of records(path, size)) {
    if (!record) {
      plan.gaps.push({ path, line, reason: "malformed JSON" });
      continue;
    }
    if (!add) {
      if (record.type === "session_meta") throw new Error("use --codex for the indexed Codex session");
      if (child && (!isPiHeader(record) || record.id !== child.sessionId)) throw new Error("unverified Pi child");
      if (isPiHeader(record)) {
        piHeader = record;
        active = await activeBranch(path, size, plan.gaps, child && piRuns(child));
      }
      add = plan.source(path, main);
    }
    if (active && !active.has(line)) continue;
    if (active && record.type !== "message") {
      if (record.type === "compaction") add(line, "compaction", record.summary);
      const agent = piAgent(record);
      if (agent) {
        piAgents.push({ ...agent, ...active.get(line), running: record.data.status === "running" });
      }
      continue;
    }
    const role = active ? record.message?.role : record.type;
    if (!["user", "assistant", "toolResult"].includes(role)) continue;
    const nested = active && role === "toolResult" && record.message.nestedCalls;
    if (Array.isArray(nested?.calls)) {
      for (const call of nested.calls) add(line, "nestedTool", JSON.stringify({ name: call?.name, input: call?.arguments }));
      if (nested.complete === false) plan.gaps.push({ path, line, reason: "incomplete nested calls" });
    }
    content(add, line, record.isCompactSummary ? "compaction" : role, record.message?.content);
  }
  if (!piAgents.length) return [];
  const branch = piHeader.parentSession && new Map(Array.from(active.values(), (entry) => [entry.id, entry]));
  return piSubagentTranscripts({ path, piHeader, piAgents, branch }, plan.gaps, child?.realAgentDir);
}

async function planTranscripts(args, plan) {
  const seen = new Set();
  async function visit(name, main, child) {
    try {
      const path = realpathSync(name);
      if (seen.has(path)) return;
      seen.add(path);
      const children = await transcript(path, main, plan, child);
      for (const next of children) await visit(next.path, false, next);
    } catch (error) {
      if (main) throw error;
      plan.gaps.push({ path: name, reason: "unavailable child transcript" });
    }
  }
  for (const [i, name] of args.entries()) await visit(name, i === 0);
}

async function main(args) {
  if (!args.length || (args.includes("--codex") && args.length !== 1)) {
    throw new Error("usage: plan-review.mjs --codex | <main.jsonl> [child.jsonl ...]");
  }
  const directory = mkdtempSync(join(tmpdir(), "pstack-reflect-"));
  const plan = makePlan(directory);
  try {
    if (args[0] === "--codex") await codexHistory(plan);
    else await planTranscripts(args, plan);
    console.log(JSON.stringify(plan.finish()));
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error("plan-review:", error.message);
  process.exitCode = 1;
});
