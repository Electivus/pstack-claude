// Follow the current thread's physical rollout chain, then its recorded spawns.
// A fork inherits only the prefix that was visible at the branch point.
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, sep } from "node:path";
import * as zlib from "node:zlib";
import { candidates, jsonlLines } from "./find-transcript.mjs";

function workspaces() {
  const dirs = new Set([realpathSync(process.cwd())]);
  try {
    const list = execFileSync("git", ["worktree", "list", "--porcelain", "-z"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    for (const field of list.split("\0")) if (field.startsWith("worktree ")) dirs.add(field.slice(9));
  } catch {
    // A chat outside Git has only its starting directory.
  }
  return dirs;
}

function files(home, db) {
  const roots = ["sessions", "archived_sessions"].map((dir) => join(home, dir)).filter(existsSync);
  const lookup = db.prepare("SELECT rollout_path FROM threads WHERE id = ?");
  let paths;

  function checked(path) {
    if (!path || !isAbsolute(path)) throw new Error("no indexed rollout");
    const file = realpathSync(path);
    if (!roots.some((dir) => file.startsWith(dir + sep)) || !/\.jsonl(?:\.zst)?$/.test(file)) {
      throw new Error("rollout outside the session directories");
    }
    return file;
  }

  return {
    current(id) {
      return checked(lookup.get(id)?.rollout_path);
    },
    // history_base.thread_id is a physical rollout ID. The thread's current
    // path may have changed since the fork. Inspect names, never other chats.
    prefix(id) {
      if (typeof id !== "string" || !/^[\w-]+$/.test(id)) throw new Error("invalid history reference");
      paths ??= roots.flatMap((root) => candidates(root, 3, { includeCompressed: true }).map((f) => f.path));
      const matches = paths.filter((path) => {
        const name = basename(path).replace(/\.jsonl(?:\.zst)?$/, "");
        return name.endsWith("-" + id) || name.endsWith("_" + id);
      });
      if (matches.length !== 1) throw new Error("ambiguous or missing history reference");
      return checked(matches[0]);
    },
  };
}

async function* lines(path) {
  const size = statSync(path).size;
  if (!size) throw new Error("empty rollout");
  const compressed = path.endsWith(".zst");
  if (compressed && !zlib.createZstdDecompress) throw new Error("Node with Zstd support required");
  const input = createReadStream(path, { end: size - 1 });
  const stream = compressed ? input.pipe(zlib.createZstdDecompress()) : input;
  if (compressed) input.on("error", (err) => stream.destroy(err));
  try {
    yield* jsonlLines(stream.setEncoding("utf8"));
  } finally {
    input.destroy();
    stream.destroy();
  }
}

function visible(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter((b) => ["input_text", "output_text", "text"].includes(b?.type)).map((b) => b.text).join("\n");
}

function exchange(add, line, { type, payload: p }) {
  if (type === "compacted") return add(line, "compaction", p?.message || "[compacted]");
  if (type !== "response_item" || !p) return;
  if (p.type === "message" && ["user", "assistant"].includes(p.role)) add(line, p.role, visible(p.content));
  if (p.type === "agent_message") add(line, "agent", visible(p.content));
  if (p.type === "function_call" || p.type === "custom_tool_call") {
    add(line, "toolCall", JSON.stringify({ name: p.name, input: p.arguments ?? p.input }));
  }
  if (p.type === "function_call_output" || p.type === "custom_tool_call_output") add(line, "toolResult", visible(p.output));
}

// The state index knows the children of a thread but cannot date a spawn
// within an inherited prefix. Resolve those from durable V1/V2 events only.
function childOf({ type, payload: p }, owner, calls) {
  if (type === "response_item") {
    if (p?.type === "function_call" && p.name === "spawn_agent" && p.call_id) calls.add(p.call_id);
    if (p?.type === "function_call_output" && calls.delete(p.call_id)) {
      try {
        return JSON.parse(visible(p.output))?.agent_id;
      } catch {
        // A failed spawn can return plain text.
      }
    }
  }
  if (type !== "event_msg") return;
  if (p?.type === "collab_agent_spawn_end" && p.sender_thread_id === owner) return p.new_thread_id;
  if (p?.type === "sub_agent_activity" && p.kind === "started") return p.agent_thread_id;
  const item = p?.type === "item_completed" && p.item;
  if (item?.type === "SubAgentActivity" && item.kind === "started") return item.agent_thread_id;
  if (item?.type === "CollabAgentToolCall" && item.tool === "spawn_agent" && item.sender_thread_id === owner) {
    return item.receiver_thread_ids?.[0];
  }
}

export async function codexHistory(plan) {
  const root = process.env.CODEX_THREAD_ID;
  if (!root) throw new Error("CODEX_THREAD_ID is unavailable");
  const home = realpathSync(process.env.CODEX_HOME || join(homedir(), ".codex"));
  const states = readdirSync(home).filter((name) => /^state_\d+\.sqlite$/.test(name));
  if (states.length !== 1) throw new Error("missing or ambiguous Codex state index");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(home, states[0]), { readOnly: true });
  const dirs = workspaces();
  const queue = [{ id: root, until: Infinity }];
  const seen = new Set();

  try {
    const paths = files(home, db);
    const edges = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='thread_spawn_edges'").get()
      ? db.prepare("SELECT child_thread_id FROM thread_spawn_edges WHERE parent_thread_id = ?")
      : null;

    for (const job of queue) {
      if (seen.has(job.id)) continue;
      seen.add(job.id);
      const chain = new Set();
      const calls = new Set();
      const main = job.id === root;

      async function segment(path, owners, boundary) {
        if (chain.has(path)) throw new Error("cyclic rollout history");
        chain.add(path);
        let line = 0;
        let bytes = 0;
        let endOrdinal;
        let meta;
        let add;
        let until = job.until;
        const children = new Set();
        for await (const raw of lines(path)) {
          line++;
          bytes += Buffer.byteLength(raw) + 1;
          if (boundary && bytes > boundary.end_byte_offset) throw new Error("invalid fork byte boundary");
          let r;
          try {
            r = JSON.parse(raw);
          } catch {
            if (!meta || boundary) throw new Error("invalid rollout record");
            plan.gaps.push({ path, line, reason: "malformed JSON" });
            continue;
          }
          if (boundary && (!Number.isSafeInteger(r.ordinal) || r.ordinal >= boundary.end_ordinal_exclusive || (line > 1 && r.ordinal !== endOrdinal))) {
            throw new Error("invalid fork ordinal");
          }
          endOrdinal = r.ordinal + 1;
          if (!meta) {
            meta = r.type === "session_meta" && r.payload;
            if (!meta?.id || !owners.includes(meta.id) || !dirs.has(realpathSync(meta.cwd))) throw new Error("unverified thread or workspace");
            const parents = [meta.parent_thread_id, meta.source?.subagent?.thread_spawn?.parent_thread_id].filter(Boolean);
            if (job.parent && (!parents.length || parents.some((id) => id !== job.parent))) throw new Error("unverified subagent parent");
            const base = meta.history_base;
            if (base) {
              if (![base.end_byte_offset, base.end_ordinal_exclusive].every((n) => Number.isSafeInteger(n) && n >= 0)) throw new Error("invalid history boundary");
              if (base.end_ordinal_exclusive > 0) {
                await segment(paths.prefix(base.thread_id), [meta.id, meta.forked_from_id], base);
              }
            }
            add = plan.source(path, main, meta.id);
          } else {
            const time = Date.parse(r.timestamp);
            if (job.until !== Infinity && !Number.isFinite(time)) throw new Error("undated inherited event");
            if (time > job.until) break;
            if (boundary) until = Math.min(time, job.until);
            if (meta.subagent_history_start_ordinal == null || r.ordinal >= meta.subagent_history_start_ordinal) {
              const child = childOf(r, meta.id, calls);
              if (typeof child === "string" && child) children.add(child);
              exchange(add, line, r);
            }
          }
          if (boundary && bytes === boundary.end_byte_offset) break;
        }
        if (!meta || (boundary && (bytes !== boundary.end_byte_offset || endOrdinal !== boundary.end_ordinal_exclusive))) {
          throw new Error("incomplete fork history");
        }
        // An unbounded edge can describe a discarded branch after a revert.
        if (edges && !boundary && !meta.history_base && job.until === Infinity && !basename(path).includes("_")) {
          for (const row of edges.all(meta.id)) children.add(row.child_thread_id);
        }
        for (const id of children) {
          if (Number.isNaN(until)) plan.gaps.push({ thread: id, reason: "undated fork boundary" });
          else queue.push({ id, parent: meta.id, until });
        }
      }

      try {
        await segment(paths.current(job.id), [job.id]);
      } catch (error) {
        if (main) throw error;
        plan.gaps.push({ thread: job.id, reason: error.message });
      }
    }
  } finally {
    db.close();
  }
}
