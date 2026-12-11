#!/usr/bin/env node
// Rebuild a Claude Code transcript from a cloud session's event pages.
//
//   node remote-transcript.mjs <out-dir> <page-file>...
//
// A Claude Code cloud session keeps no transcript on disk. Its events come
// from the session API (`list_events`), up to 100 to a page, newest page first.
// Each page file holds one page's JSON as the tool returned it, bare or inside
// the envelope the tool puts around another session's events. Pass the pages
// of one session per call. They may come in any order and overlap: events are
// kept once each, by uuid, in the order they were created.
//
// Writes the transcript in Claude Code's flat layout, so the other reflect
// scripts read it as they read a local one: <out-dir>/<id>.jsonl for the
// session's own user and assistant records, and
// <out-dir>/<id>/subagents/agent-<agent id>.jsonl for each subagent's, which
// the API returns in the same stream tagged with `agent_id`. <id> is the
// session id most events carry. A compaction summary, which the API marks only
// `isSynthetic` after a `compact_boundary` system event, gains
// `isCompactSummary`. Any other synthetic user message, such as a harness
// reminder, gains `isMeta`, as Claude Code marks the messages it injects. Each
// subagent's stream is marked the same way, with its own compactions.
// Prints the transcript's path and then its subagents', one per line, as
// find-transcript.mjs prints a local session. Exits 1 when no page holds a
// user or assistant event, and warns on stderr when every page says older
// events remain.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const KINDS = ["user", "assistant", "system"];
// An id names a file, so it never holds a path separator or "..".
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

// The page object: the whole file, or the first line that parses as one.
export function readPage(source) {
  const candidates = [source, ...source.split("\n")];
  for (const candidate of candidates) {
    const trimmed = candidate.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const value = JSON.parse(trimmed);
      const page = value?.ccr ?? value;
      if (Array.isArray(page?.data)) return page;
    } catch {}
  }
  return null;
}

// One event as { kind, created, record }, or null for kinds reflect does not read.
function eventOf(entry) {
  const kind = KINDS.find((name) => entry?.[name]);
  if (!kind) return null;
  const body = entry[kind];
  const fields = body.internal_anthropic_catchall ?? {};
  const uuid = body.uuid ?? fields.uuid;
  if (typeof uuid !== "string") return null;
  return { kind, created: String(entry.created_at ?? fields.timestamp ?? ""), uuid, fields };
}

function idOf(value, fallback) {
  return typeof value === "string" && SAFE_ID.test(value) ? value : fallback;
}

export function convert(pages) {
  const seen = new Map();
  let order = 0;
  // Pages are read oldest first, so that equal timestamps keep page order.
  const sorted = pages
    .map((page) => ({ page, first: String(page.data[0]?.created_at ?? "") }))
    .sort((a, b) => a.first.localeCompare(b.first));
  for (const { page } of sorted) {
    for (const entry of page.data) {
      const event = eventOf(entry);
      if (event && !seen.has(event.uuid)) seen.set(event.uuid, { ...event, order: order++ });
    }
  }
  const events = [...seen.values()].sort((a, b) => a.created.localeCompare(b.created) || a.order - b.order);

  // The harness's own inbound messages carry no session id, and a few events
  // carry the API's, so the id most events carry names the whole transcript.
  const counts = new Map();
  for (const { fields } of events) {
    if (typeof fields.session_id === "string") counts.set(fields.session_id, (counts.get(fields.session_id) ?? 0) + 1);
  }
  const common = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  const id = idOf(common, "session");
  const session = { id, main: [], agents: new Map() };
  // Each stream, the session's and each subagent's, has its own compactions.
  const streams = new Map([[null, { records: session.main, afterBoundary: false }]]);
  for (const event of events) {
    const { kind, fields, uuid } = event;
    const timestamp = fields.timestamp ?? event.created;
    const agent = typeof fields.agent_id === "string" ? idOf(fields.agent_id, undefined) : null;
    if (agent === undefined) continue;
    if (!streams.has(agent)) {
      session.agents.set(agent, []);
      streams.set(agent, { records: session.agents.get(agent), afterBoundary: false });
    }
    const stream = streams.get(agent);
    const tags = agent ? { isSidechain: true, agentId: agent } : {};

    if (kind === "system") {
      if (fields.subtype === "compact_boundary") {
        stream.records.push({ ...fields, type: "system", uuid, timestamp, ...tags });
        stream.afterBoundary = true;
      }
      continue;
    }

    const record = { ...fields, type: kind, uuid, timestamp, sessionId: id, ...tags };
    if (kind === "user" && fields.isSynthetic === true) {
      if (stream.afterBoundary) record.isCompactSummary = true;
      else record.isMeta = true;
    }
    if (kind === "user" && !isToolResult(fields)) stream.afterBoundary = false;
    stream.records.push(record);
  }
  for (const [agent, records] of session.agents) if (!records.length) session.agents.delete(agent);
  return session;
}

function isToolResult(fields) {
  const content = fields.message?.content;
  return Array.isArray(content) && content.some((block) => block?.type === "tool_result");
}

const jsonl = (records) => records.map((record) => `${JSON.stringify(record)}\n`).join("");

function main(argv) {
  const [outDir, ...files] = argv;
  if (!outDir || !files.length) {
    console.error("usage: remote-transcript.mjs <out-dir> <page-file>...");
    return 2;
  }
  const pages = [];
  for (const file of files) {
    const page = readPage(readFileSync(file, "utf8"));
    if (!page) {
      console.error(`remote-transcript: ${file} holds no list_events page`);
      return 1;
    }
    pages.push(page);
  }
  const session = convert(pages);
  if (!session.main.length && !session.agents.size) {
    console.error("remote-transcript: the pages hold no user or assistant event");
    return 1;
  }
  if (pages.every((page) => page.has_more === true)) {
    console.error("remote-transcript: every page says more events remain; page back with before_id until has_more is false to cover the start of the session");
  }
  const paths = [join(outDir, `${session.id}.jsonl`)];
  mkdirSync(outDir, { recursive: true });
  writeFileSync(paths[0], jsonl(session.main));
  if (session.agents.size) {
    const dir = join(outDir, session.id, "subagents");
    mkdirSync(dir, { recursive: true });
    for (const [agentId, records] of session.agents) {
      paths.push(join(dir, `agent-${agentId}.jsonl`));
      writeFileSync(paths.at(-1), jsonl(records));
    }
  }
  console.log(paths.join("\n"));
  return 0;
}

// node leaves argv[1] unresolved and may set it to a non-file (`node -e ... arg`).
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fileURLToPath(import.meta.url) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`remote-transcript: ${error.message}`);
    process.exitCode = 1;
  }
}
