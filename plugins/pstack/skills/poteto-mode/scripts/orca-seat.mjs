#!/usr/bin/env node
// Run one pstack seat as an Orca worker. Port-only, Claude Code only.
// Usage: node orca-seat.mjs 'orca/<agent>[/<model>][ @<level>]' (--cd <dir> | --new-worktree <name> [--base <ref>] [--setup <skip|inherit>]) --prompt <file> --out <file> [--write]
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

const seatPattern = /^orca\/([a-z0-9][a-z0-9-]*)(?:\/([a-z0-9][a-z0-9._/-]*))?(?: @(low|medium|high|xhigh|max))?$/;
const cli = process.env.ORCA_CLI_COMMAND || "orca";
const pollMs = Number(process.env.ORCA_SEAT_POLL_MS) || 3000;
const waitLimitMs = Number(process.env.ORCA_SEAT_WAIT_MS) || 120000;
const idleLimitMs = Number(process.env.ORCA_SEAT_IDLE_MS) || 120000;
// The worker states the seat keeps polling, as of Orca 1.4.284. stop_unknown and
// start_unknown are left out on purpose: the seat does not wait on a stop or a start
// whose outcome Orca itself does not know, and leaves the dispatch for inspection.
const unsettled = new Set(["starting", "ready", "stopping"]);

// The one owner of the Orca seat syntax. Returns null for any other value.
function parseSeat(value) {
  const match = seatPattern.exec(value);
  return match ? { agent: match[1], model: match[2] ?? null, effort: match[3] ?? null } : null;
}

function usage(message) {
  console.error(`orca-seat: ${message}`);
  process.exit(2);
}

function unavailable(message) {
  console.error(`orca seat unavailable: ${message}`);
  process.exit(127);
}

let log;
let dispatch = null;
let lastState = null;
// A log that cannot be written must not hide the failure line a cleanup leads to.
const note = (line) => {
  try {
    appendFileSync(log, `${line}\n`);
  } catch {}
};

function cleanUp(cleanup) {
  if (cleanup === "none") return " left for inspection";
  const verb = cleanup === "stop" ? "worker-stop" : "worker-release";
  const done = orca(["orchestration", verb, "--dispatch", dispatch]);
  // Orca exits 0 for a retained or pending release, for a stop still in progress, and for a
  // stop of a dispatch that had already failed with its terminal open, so only the state says it is gone.
  const gone = cleanup === "stop" ? ["stopped", "succeeded"] : ["released", "already_released"];
  const confirmed = done.ok && gone.includes(done.result.state);
  if (confirmed) return "";
  const why = done.ok ? `state ${done.result.state}` : done.error;
  return `, ${cleanup} not confirmed: ${why}; inspect it before starting a replacement`;
}

// The one way out on a failure or a signal, so every ending names the dispatch and
// what became of it, and a cleanup runs at most once.
function end(reason, cleanup = "none", code = 1) {
  const fate = dispatch ? `, dispatch ${dispatch}${cleanUp(cleanup)}` : "";
  console.error(`orca seat failed: ${reason}${fate}, log ${log}`);
  process.exit(code);
}

// Every call names this machine's own Orca, so a paired server selected in the
// caller's shell never receives a seat.
function orca(args) {
  const run = spawnSync(cli, [...args, "--environment", "local", "--json"], { encoding: "utf8" });
  if (run.error?.code === "ENOENT") {
    note(`$ orca ${args.join(" ")} -> ${cli} is not on PATH`);
    return { ok: false, result: null, error: `${cli} is not on PATH`, missing: true };
  }
  let reply = null;
  try {
    reply = JSON.parse(run.stdout);
  } catch {}
  if (run.status !== 0 || !reply || reply.ok !== true) {
    note(`$ orca ${args.join(" ")} -> ${run.error ? run.error.message : `exit ${run.status}: ${run.stdout.trim()}${run.stderr.trim()}`}`);
    const state = reply?.result?.state;
    // A start that times out after Orca accepted it names its dispatch in the error, not the result.
    return { ok: false, result: reply?.result ?? reply?.error?.data ?? null, error: reply?.error?.message ?? reply?.result?.lastError ?? (state ? `state ${state}` : `exit ${run.status ?? "none"}`) };
  }
  // A long seat polls thousands of times, so the log keeps a failed reply whole and a good one as one word.
  if (args[1] !== "worker-show") note(`$ orca ${args.join(" ")} -> ok`);
  return { ok: true, result: reply.result ?? {}, error: null };
}

function gitTopLevel(dir) {
  const run = spawnSync("git", ["-C", dir, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  return run.status === 0 ? run.stdout.trim() : null;
}

function findWorkspace(cd) {
  const candidates = [cd, gitTopLevel(cd), gitTopLevel(process.cwd())].filter(Boolean);
  return candidates.find((dir) => orca(["worktree", "show", "--worktree", `path:${dir}`]).ok) ?? null;
}

const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
// Node runs a signal handler only between synchronous calls, so the seat yields before it acts.
const yieldTurn = () => new Promise((done) => setImmediate(done));
const answered = (out) => isFile(out) && readFileSync(out, "utf8").trim() !== "";

// A clock a poll starts (true), clears (false), or leaves as it is (null). It fires
// only on a poll that itself starts it, once it has run longer than limitMs.
function clock(limitMs) {
  let since = null;
  return (seen) => {
    if (seen === false) since = null;
    else if (seen === true) since ??= Date.now();
    return seen === true && Date.now() - since > limitMs;
  };
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      tokens: true,
      options: { cd: { type: "string" }, "new-worktree": { type: "string" }, base: { type: "string" }, setup: { type: "string" }, prompt: { type: "string" }, out: { type: "string" }, write: { type: "boolean" } },
    });
  } catch (error) {
    usage(error.message);
  }
  const { positionals, values, tokens } = parsed;
  const given = new Set();
  for (const { kind, name } of tokens) {
    if (kind !== "option") continue;
    if (given.has(name)) usage(`--${name} given more than once`);
    given.add(name);
  }
  for (const [flag, value] of Object.entries(values)) if (value === "") usage(`--${flag} is empty`);
  if (positionals.length !== 1) usage("expected one seat argument");
  const seat = parseSeat(positionals[0]);
  if (!seat) usage(`not an Orca seat: ${positionals[0]}`);
  if (seat.effort && !seat.model) usage("an effort level needs a model, as orca/<agent>/<model> @<level>");
  for (const flag of ["prompt", "out"]) if (!values[flag]) usage(`missing --${flag}`);
  if ((values.cd !== undefined) === (values["new-worktree"] !== undefined)) usage("give exactly one of --cd and --new-worktree");
  if (values.base !== undefined && values["new-worktree"] === undefined) usage("--base needs --new-worktree");
  if (values.setup !== undefined && values["new-worktree"] === undefined) usage("--setup needs --new-worktree");
  if (values.setup !== undefined && !["skip", "inherit"].includes(values.setup)) usage("--setup takes skip or inherit");
  if (!isFile(values.prompt)) usage(`prompt file not found: ${values.prompt}`);
  if (values.cd && (!existsSync(values.cd) || !statSync(values.cd).isDirectory())) usage(`--cd is not a directory: ${values.cd}`);
  const out = resolve(values.out);
  if (!existsSync(dirname(out))) usage(`--out directory not found: ${dirname(out)}`);
  if (existsSync(out) && !isFile(out)) usage(`--out is not a regular file: ${out}`);
  // The script writes <out>, <out>.spec, and <out>.log, so none may be the prompt. Device and
  // inode catch a symlink, a hard link, and a case alias alike.
  const prompt = statSync(values.prompt);
  const isPrompt = (file) => file?.dev === prompt.dev && file?.ino === prompt.ino;
  const spec = `${out}.spec`;
  log = `${out}.log`;
  if ([out, spec, log].some((path) => isPrompt(statSync(path, { throwIfNoEntry: false })))) {
    usage("--prompt names --out or a file the script writes beside it");
  }

  // Fresh sidecars, so a symlink or a FIFO left there is replaced and never written through.
  for (const path of [spec, log]) rmSync(path, { force: true });
  writeFileSync(log, "");
  // A stale <out> from an earlier run must not pass for this run's answer.
  rmSync(out, { force: true });
  const cancel = (signal, code) => () => end(`cancelled by ${signal}`, lastState === "failed" ? "release" : "stop", code);
  process.on("SIGINT", cancel("SIGINT", 130));
  process.on("SIGTERM", cancel("SIGTERM", 143));

  const installed = orca(["agent", "installed"]);
  if (installed.missing) unavailable(installed.error);
  if (!installed.ok) end(`orca agent installed: ${installed.error}`);
  if (!(installed.result.agents ?? []).some((agent) => agent.id === seat.agent)) {
    unavailable(`agent ${seat.agent} is not in orca agent installed`);
  }

  // Where the worker runs, decided once. A new worktree is made by worker-start itself, so
  // Orca runs the repository's setup only for --setup inherit, and under wait-for-setup holds the worker until it ends.
  let placement;
  if (values["new-worktree"]) {
    placement = {
      worktreeArgs: ["--worktree", "new-child", "--name", values["new-worktree"], "--setup", values.setup ?? "skip", ...(values.base ? ["--base-branch", values.base] : [])],
      trailerLines: [],
    };
  } else {
    const cd = resolve(values.cd);
    const workspace = findWorkspace(cd);
    if (!workspace) end(`Orca knows no workspace for ${cd}`);
    placement = { worktreeArgs: ["--worktree", `path:${workspace}`], trailerLines: workspace === cd ? [] : [`Work in ${cd}.`] };
  }

  const trailer = [
    `Write your complete final answer to ${out}. That file is the only thing the caller reads.`,
    "Then report worker_done with a one-line summary.",
    ...(values.write ? [] : ["Create or change no other file."]),
    ...placement.trailerLines,
  ];
  writeFileSync(spec, `${readFileSync(values.prompt, "utf8")}\n\n${trailer.join("\n")}\n`);

  await yieldTurn();
  const start = orca([
    "orchestration", "worker-start", "--spec-file", spec, "--task-title", `pstack seat ${positionals[0]}`,
    ...placement.worktreeArgs, "--agent", seat.agent,
    ...(seat.model ? ["--model", seat.model] : []),
    ...(seat.effort ? ["--effort", seat.effort] : []),
  ]);
  // Whatever the receipt says, a dispatch it names is ours, so a signal that came
  // during the start ends it before the receipt is read.
  dispatch = start.result?.dispatchId ?? null;
  lastState = start.result?.state ?? null;
  if (dispatch) note(`dispatch ${dispatch}`);
  // Orca names a workspace as <repo id>::<path>.
  let worktree = null;
  const noteWorktree = (reply) => {
    const path = typeof reply?.workspace === "string" ? reply.workspace.slice(reply.workspace.indexOf("::") + 2) : "";
    if (values["new-worktree"] && !worktree && path) note(`worktree ${(worktree = path)}`);
  };
  noteWorktree(start.result);
  await yieldTurn();
  // A start Orca confirms as failed is released. Any other outcome is the caller's to inspect, since the worker may be running.
  if (!start.ok) end(`worker-start: ${start.error}`, lastState === "failed" ? "release" : "none");
  if (!dispatch) end("worker-start named no dispatch");

  let seen = "";
  let misses = 0;
  const waitedTooLong = clock(waitLimitMs);
  const idleTooLong = clock(idleLimitMs);
  for (;;) {
    await sleep(pollMs);
    const shown = orca(["orchestration", "worker-show", "--dispatch", dispatch]);
    lastState = shown.result?.state ?? lastState;
    await yieldTurn();
    if (!shown.ok) {
      if (++misses >= 3) end(`worker-show failed 3 times: ${shown.error}`, "stop");
      continue;
    }
    misses = 0;
    noteWorktree(shown.result);
    const { state, stage, liveness, activity, waitingOnHuman, lastError } = shown.result;
    const line = `state ${state} stage ${stage} liveness ${liveness} activity ${activity} waitingOnHuman ${waitingOnHuman}`;
    if (line !== seen) note((seen = line));
    if (state === "succeeded") {
      if (!answered(out)) end("worker succeeded and left no answer");
      const fate = cleanUp("release");
      note(fate ? "worker succeeded; release not confirmed" : "worker succeeded; released");
      if (fate) console.error(`orca seat warning: worker succeeded, dispatch ${dispatch}${fate}, log ${log}`);
      break;
    }
    // A start Orca acknowledged can still fail later and keep its terminal open.
    if (state === "failed") end(`worker failed${lastError ? `: ${lastError}` : ""}`, "release");
    if (!unsettled.has(state)) end(`worker ${state}`);
    // A chat worker whose process died stays ready, with its dispatch open for recovery.
    if (String(liveness).startsWith("exited")) end("worker process exited without reporting");
    // A string is a confirmed wait. "unknown" means Orca did not look, so it leaves the
    // clock as it is. Only an absent field clears it.
    const waits = typeof waitingOnHuman !== "string" ? false : waitingOnHuman === "unknown" ? null : true;
    if (waitedTooLong(waits)) end(`worker waited on a person: ${waitingOnHuman}`, "stop");
    // A chat worker that ends its turn without worker_done reads idle and stays open.
    if (!idleTooLong(activity === "idle" ? true : activity === "working" ? false : null)) continue;
    if (!answered(out)) end("worker went idle without reporting and left no answer", "stop");
    const fate = cleanUp("stop");
    note("worker went idle without worker_done; answer accepted");
    if (fate) console.error(`orca seat warning: worker went idle without worker_done, dispatch ${dispatch}${fate}, log ${log}`);
    break;
  }
  if (values["new-worktree"]) {
    if (worktree) console.log(`orca seat worktree: ${worktree}`);
    else note("worktree path unknown");
  }
  console.log(`orca seat ok: ${values.out}`);
}

try {
  await main();
  // The seat has passed, so a signal still queued from its last synchronous call is not run.
  process.exit(0);
} catch (error) {
  end(`unexpected error: ${error.message}`);
}
