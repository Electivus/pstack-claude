#!/usr/bin/env node
// Index a Claude Code transcript or a Pi session.
//
//   node index-transcript.mjs <transcript.jsonl>
//
// Prints one JSON line per typed prompt and compaction summary with its source
// line number, then a `totals` line with the count and the first and last line
// of each tool's calls. For a Pi session, `nestedTools` counts the calls a tool
// such as codemode made to other tools, at the line of that tool's result, and
// `nestedIncomplete` counts the results whose record of them Pi marked
// incomplete: it dropped a call past its cap, omitted a call's arguments, or a
// call never finished. A nested count may then be short. Exits 1 on a file in
// any other format, which would otherwise index as a session that called no
// tools.
import { createReadStream } from "node:fs";
import process from "node:process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { claudeUserPrompt, isPiHeader, jsonlLines, piBranchEntries, prepend, text } from "./find-transcript.mjs";

// Source line numbers include malformed records and blank lines so they still
// work in the log.
async function* numberedRecords(path, counts) {
  for await (const line of jsonlLines(createReadStream(path, { encoding: "utf8" }))) {
    counts.lines++;
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      counts.malformedLines++;
      continue;
    }
    yield { line: counts.lines, record };
  }
}

function* toolCalls(message, blockType, line) {
  if (!Array.isArray(message?.content)) return;
  for (const block of message.content) {
    if (block?.type === blockType && typeof block.name === "string" && block.name) yield { type: "tool", line, name: block.name };
  }
}

// Claude Code writes no header, so a transcript is known by its user and
// assistant records. Retains one record at a time.
async function* claudeEvents(path, records) {
  let known = false;
  for await (const { line, record } of records) {
    if (record?.type === "user") {
      known = true;
      const compaction = record.isCompactSummary === true;
      const content = compaction ? text(record.message?.content) : claudeUserPrompt(record);
      if (content) yield { type: compaction ? "compaction" : "prompt", line, text: content };
    } else if (record?.type === "assistant") {
      known = true;
      yield* toolCalls(record.message, "tool_use", line);
    }
  }
  if (!known) {
    throw new Error(`${path} is not a Claude Code transcript or a Pi session: it has no user or assistant record and no Pi session header`);
  }
}

function* piEntryEvents(record, line) {
  if (record.type === "compaction") {
    const summary = text(record.summary);
    if (summary) yield { type: "compaction", line, text: summary };
  }
  if (record.type !== "message") return;
  if (record.message?.role === "user") {
    const prompt = text(record.message.content);
    if (prompt) yield { type: "prompt", line, text: prompt };
  }
  if (record.message?.role === "assistant") yield* toolCalls(record.message, "toolCall", line);
  if (record.message?.role === "toolResult") yield* nestedToolCalls(record.message.nestedCalls, line);
}

function* nestedToolCalls(nested, line) {
  if (!Array.isArray(nested?.calls)) return;
  for (const call of nested.calls) {
    if (typeof call?.name === "string" && call.name) yield { type: "nestedTool", line, name: call.name };
  }
  if (nested.complete === false) yield { type: "nestedIncomplete", line };
}

// A Pi session keeps abandoned branches in the same file, and only its last
// entry names the branch the conversation is on. Retains each entry's events
// until then.
async function* piEvents(records) {
  const entries = new Map();
  let leaf = null;
  for await (const { line, record } of records) {
    if (typeof record?.id !== "string") continue;
    entries.set(record.id, { parentId: record.parentId ?? null, events: [...piEntryEvents(record, line)] });
    leaf = record.id;
  }
  for (const entry of [...piBranchEntries(entries, leaf)].reverse()) yield* entry.events;
}

function tally(totals, name, line) {
  const total = totals.get(name) ?? { name, count: 0, firstLine: line, lastLine: line };
  total.count++;
  total.lastLine = line;
  totals.set(name, total);
}

async function* indexTranscript(path) {
  const counts = { lines: 0, malformedLines: 0 };
  const tools = new Map();
  const nestedTools = new Map();
  let nestedIncomplete;
  const records = numberedRecords(path, counts);
  const head = await records.next();
  const events = isPiHeader(head.value?.record) ? piEvents(records) : claudeEvents(path, head.done ? records : prepend(head.value, records));

  for await (const event of events) {
    if (event.type === "tool") tally(tools, event.name, event.line);
    else if (event.type === "nestedTool") tally(nestedTools, event.name, event.line);
    else if (event.type === "nestedIncomplete") {
      nestedIncomplete ??= { count: 0, firstLine: event.line };
      nestedIncomplete.count++;
      nestedIncomplete.lastLine = event.line;
    } else yield `${JSON.stringify(event)}\n`;
  }

  const totals = { type: "totals", ...counts, tools: [...tools.values()] };
  if (nestedTools.size) totals.nestedTools = [...nestedTools.values()];
  if (nestedIncomplete) totals.nestedIncomplete = nestedIncomplete;
  yield `${JSON.stringify(totals)}\n`;
}

const args = process.argv.slice(2);
if (args.length !== 1 || !args[0]) {
  console.error("usage: index-transcript.mjs <transcript.jsonl>");
  process.exitCode = 2;
} else {
  try {
    // Ending stdout shuts a socket down for the shell too, and its next command dies with SIGPIPE.
    await pipeline(Readable.from(indexTranscript(args[0])), process.stdout, { end: false });
  } catch (error) {
    console.error(`index-transcript: ${error.message}`);
    process.exitCode = 1;
  }
}
