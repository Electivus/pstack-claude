#!/usr/bin/env node
// Run one pstack seat as an Orca worker. Port-only, Claude Code only.
// Usage: node orca-seat.mjs 'orca/<agent>[/<model>][ @<level>]' --cd <dir> --prompt <file> --out <file> [--write]
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

const seatPattern = /^orca\/([a-z0-9][a-z0-9-]*)(?:\/([a-z0-9][a-z0-9._/-]*))?(?: @(low|medium|high|xhigh|max))?$/;
const cli = process.env.ORCA_CLI_COMMAND || "orca";
const pollMs = Number(process.env.ORCA_SEAT_POLL_MS) || 3000;
// The worker states Orca 1.4.284 can still leave. Any other state is an outcome,
// so a state this list does not know ends the seat as a failure and never hangs it.
const unsettled = new Set(["starting", "ready", "start_unknown", "stopping", "stop_unknown"]);

// The one owner of the Orca seat syntax. Returns null for any other value.
function parseSeat(value) {
  const match = seatPattern.exec(value);
  return match ? { agent: match[1], model: match[2] ?? null, effort: match[3] ?? null } : null;
}

function usage(message) {
  console.error(`orca-seat: ${message}`);
  process.exit(2);
}

let log;
const note = (line) => appendFileSync(log, `${line}\n`);

function fail(reason) {
  console.error(`orca seat failed: ${reason}, log ${log}`);
  process.exit(1);
}

// One Orca call, always against this machine's own Orca. Returns the parsed
// reply as { ok, result, error }; a failed call or an unparsable reply is ok: false,
// with whatever result Orca still sent.
function orca(args) {
  const run = spawnSync(cli, [...args, "--environment", "local", "--json"], { encoding: "utf8" });
  if (run.error?.code === "ENOENT") {
    console.error(`orca seat unavailable: ${cli} is not on PATH`);
    process.exit(127);
  }
  let reply = null;
  try {
    reply = JSON.parse(run.stdout);
  } catch {}
  if (run.status !== 0 || !reply || reply.ok !== true) {
    note(`$ orca ${args.join(" ")} -> ${run.error ? run.error.message : `exit ${run.status}: ${run.stdout.trim()}${run.stderr.trim()}`}`);
    return { ok: false, result: reply?.result ?? null, error: reply?.error?.message ?? reply?.result?.lastError ?? `exit ${run.status ?? "none"}` };
  }
  // A long seat polls thousands of times, so the log keeps a failed reply whole and a good one as one word.
  if (args[1] !== "worker-show") note(`$ orca ${args.join(" ")} -> ok`);
  return { ok: true, result: reply.result ?? {}, error: null };
}

function gitTopLevel(dir) {
  const run = spawnSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  return run.status === 0 ? run.stdout.trim() : null;
}

// The first directory Orca knows as a worktree: --cd, its git top level, then the script's.
function findWorkspace(cd) {
  const candidates = [cd, gitTopLevel(cd), gitTopLevel(process.cwd())].filter(Boolean);
  return candidates.find((dir) => orca(["worktree", "show", "--worktree", `path:${dir}`]).ok) ?? null;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: { cd: { type: "string" }, prompt: { type: "string" }, out: { type: "string" }, write: { type: "boolean" } },
    });
  } catch (error) {
    usage(error.message);
  }
  const { positionals, values } = parsed;
  if (positionals.length !== 1) usage("expected one seat argument");
  const seat = parseSeat(positionals[0]);
  if (!seat) usage(`not an Orca seat: ${positionals[0]}`);
  if (seat.effort && !seat.model) usage("an effort level needs a model, as orca/<agent>/<model> @<level>");
  for (const flag of ["cd", "prompt", "out"]) if (!values[flag]) usage(`missing --${flag}`);
  if (!existsSync(values.prompt)) usage(`prompt file not found: ${values.prompt}`);
  if (resolve(values.out) === resolve(values.prompt)) usage("--out and --prompt name the same file");

  const out = resolve(values.out);
  const cd = resolve(values.cd);
  log = `${out}.log`;
  // A stale <out> from an earlier run must not pass for this run's answer.
  rmSync(out, { force: true });

  const installed = orca(["agent", "installed"]);
  if (!installed.ok) fail(`orca agent installed: ${installed.error}`);
  if (!(installed.result.agents ?? []).some((agent) => agent.id === seat.agent)) {
    console.error(`orca seat unavailable: agent ${seat.agent} is not in orca agent installed`);
    process.exit(127);
  }

  const workspace = findWorkspace(cd);
  if (!workspace) fail(`Orca knows no workspace for ${cd}`);

  const spec = `${out}.spec`;
  const trailer = [
    `Write your complete final answer to ${out}. That file is the only thing the caller reads.`,
    "Then report worker_done with a one-line summary.",
    ...(values.write ? [] : ["Create or change no other file."]),
    ...(workspace === cd ? [] : [`Work in ${cd}.`]),
  ];
  writeFileSync(spec, `${readFileSync(values.prompt, "utf8")}\n\n${trailer.join("\n")}\n`);

  const start = orca([
    "orchestration", "worker-start", "--spec-file", spec, "--task-title", `pstack seat ${positionals[0]}`,
    "--worktree", `path:${workspace}`, "--agent", seat.agent,
    ...(seat.model ? ["--model", seat.model] : []),
    ...(seat.effort ? ["--effort", seat.effort] : []),
  ]);
  if (!start.ok) {
    // A start that fails after Orca opened the worker's session leaves it open, and Orca's reply says to release it.
    if (start.result?.dispatchId) orca(["orchestration", "worker-release", "--dispatch", start.result.dispatchId]);
    fail(`worker-start: ${start.error}`);
  }
  const dispatch = start.result.dispatchId;
  if (!dispatch) fail("worker-start named no dispatch");
  note(`dispatch ${dispatch}`);

  const stop = (code) => () => {
    orca(["orchestration", "worker-stop", "--dispatch", dispatch]);
    process.exit(code);
  };
  process.on("SIGINT", stop(130));
  process.on("SIGTERM", stop(143));

  let seen = "";
  let misses = 0;
  for (;;) {
    await sleep(pollMs);
    const shown = orca(["orchestration", "worker-show", "--dispatch", dispatch]);
    if (!shown.ok) {
      if (++misses >= 3) fail(`worker-show failed 3 times: ${shown.error}`);
      continue;
    }
    misses = 0;
    const { state, stage, liveness, waitingOnHuman } = shown.result;
    const line = `state ${state} stage ${stage} liveness ${liveness} waitingOnHuman ${waitingOnHuman}`;
    if (line !== seen) note((seen = line));
    if (unsettled.has(state)) continue;
    if (state !== "succeeded") fail(`worker ${state}`);
    if (!(existsSync(out) && statSync(out).size > 0)) fail("worker succeeded and left no answer");
    console.log(`orca seat ok: ${values.out}`);
    return;
  }
}

await main();
