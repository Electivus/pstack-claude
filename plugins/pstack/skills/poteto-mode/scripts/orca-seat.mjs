#!/usr/bin/env node
// Run one pstack seat as an Orca worker. Port-only, Claude Code only.
// Usage: node orca-seat.mjs 'orca/<agent>[/<model>][ @<level>]' --cd <dir> --prompt <file> --out <file> [--write]
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const seatPattern = /^orca\/([a-z0-9][a-z0-9-]*)(?:\/([a-z0-9][a-z0-9._/-]*))?(?: @(low|medium|high|xhigh|max))?$/;
const cli = process.env.ORCA_CLI_COMMAND || "orca";
const pollMs = Number(process.env.ORCA_SEAT_POLL_MS) || 3000;
// How long a worker may wait on a person before the seat gives up on it.
const waitLimitMs = Number(process.env.ORCA_SEAT_WAIT_MS) || 120000;
// The worker states Orca 1.4.284 can leave on its own. Any other state ends the seat,
// so a state this list does not know never hangs it. stop_unknown and start_unknown
// are left out on purpose: someone else's stop or start is unresolved, and polling
// will not resolve it.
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
// A log that cannot be written must not hide the failure line a cleanup leads to.
const note = (line) => {
  try {
    appendFileSync(log, `${line}\n`);
  } catch {}
};

// What became of the dispatch after a cleanup: "" when Orca confirmed it,
// otherwise the words the failure line carries.
function cleanUp(cleanup) {
  if (cleanup === "none") return " left for inspection";
  const verb = cleanup === "stop" ? "worker-stop" : "worker-release";
  const done = orca(["orchestration", verb, "--dispatch", dispatch]);
  // Orca exits 0 for a retained or pending release, so only the state says it is gone.
  const confirmed = done.ok && (cleanup === "stop" || ["released", "already_released"].includes(done.result.state));
  if (confirmed) return "";
  const why = done.ok ? `state ${done.result.state}` : done.error;
  return `, ${cleanup} not confirmed: ${why}; inspect it before starting a replacement`;
}

// The one way out on a failure or a signal. cleanup is "stop", "release", or "none".
// Once a dispatch exists, the line names it and says what became of it. The function
// exits, so a cleanup runs at most once whoever asks.
function end(reason, cleanup = "none", code = 1) {
  const fate = dispatch ? `, dispatch ${dispatch}${cleanUp(cleanup)}` : "";
  console.error(`orca seat failed: ${reason}${fate}, log ${log}`);
  process.exit(code);
}

// One Orca call, always against this machine's own Orca. Returns the parsed
// reply as { ok, result, error, missing }; a failed call or an unparsable reply is
// ok: false, with whatever result Orca still sent.
function orca(args) {
  const run = spawnSync(cli, [...args, "--environment", "local", "--json"], { encoding: "utf8" });
  if (run.error?.code === "ENOENT") return { ok: false, result: null, error: `${cli} is not on PATH`, missing: true };
  let reply = null;
  try {
    reply = JSON.parse(run.stdout);
  } catch {}
  if (run.status !== 0 || !reply || reply.ok !== true) {
    note(`$ orca ${args.join(" ")} -> ${run.error ? run.error.message : `exit ${run.status}: ${run.stdout.trim()}${run.stderr.trim()}`}`);
    const state = reply?.result?.state;
    return { ok: false, result: reply?.result ?? null, error: reply?.error?.message ?? reply?.result?.lastError ?? (state ? `state ${state}` : `exit ${run.status ?? "none"}`) };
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

// The file a write to path lands in, so /tmp/x and /private/tmp/x, or a symlink, are one file.
const landsIn = (path) => (existsSync(path) ? realpathSync(path) : join(realpathSync(dirname(path)), basename(path)));
const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
// Node runs a signal handler only between synchronous calls, so the seat yields before it acts.
const yieldTurn = () => new Promise((done) => setImmediate(done));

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
  if (!isFile(values.prompt)) usage(`prompt file not found: ${values.prompt}`);
  if (!existsSync(values.cd) || !statSync(values.cd).isDirectory()) usage(`--cd is not a directory: ${values.cd}`);
  const out = resolve(values.out);
  if (!existsSync(dirname(out))) usage(`--out directory not found: ${dirname(out)}`);
  if (existsSync(out) && !isFile(out)) usage(`--out is not a regular file: ${out}`);
  // The script writes <out>, <out>.spec, and <out>.log itself, so a prompt there would be overwritten.
  const prompt = realpathSync(values.prompt);
  if ([out, `${out}.spec`, `${out}.log`].some((path) => landsIn(path) === prompt)) {
    usage("--prompt names --out or a file the script writes beside it");
  }

  const cd = resolve(values.cd);
  log = `${out}.log`;
  writeFileSync(log, "");
  // A stale <out> from an earlier run must not pass for this run's answer.
  rmSync(out, { force: true });
  // A signal before the start ends the seat with no dispatch; after it, it stops the dispatch.
  process.on("SIGINT", () => end("cancelled by SIGINT", "stop", 130));
  process.on("SIGTERM", () => end("cancelled by SIGTERM", "stop", 143));

  const installed = orca(["agent", "installed"]);
  if (installed.missing) unavailable(installed.error);
  if (!installed.ok) end(`orca agent installed: ${installed.error}`);
  if (!(installed.result.agents ?? []).some((agent) => agent.id === seat.agent)) {
    unavailable(`agent ${seat.agent} is not in orca agent installed`);
  }

  const workspace = findWorkspace(cd);
  if (!workspace) end(`Orca knows no workspace for ${cd}`);

  const spec = `${out}.spec`;
  const trailer = [
    `Write your complete final answer to ${out}. That file is the only thing the caller reads.`,
    "Then report worker_done with a one-line summary.",
    ...(values.write ? [] : ["Create or change no other file."]),
    ...(workspace === cd ? [] : [`Work in ${cd}.`]),
  ];
  writeFileSync(spec, `${readFileSync(prompt, "utf8")}\n\n${trailer.join("\n")}\n`);

  await yieldTurn();
  const start = orca([
    "orchestration", "worker-start", "--spec-file", spec, "--task-title", `pstack seat ${positionals[0]}`,
    "--worktree", `path:${workspace}`, "--agent", seat.agent,
    ...(seat.model ? ["--model", seat.model] : []),
    ...(seat.effort ? ["--effort", seat.effort] : []),
  ]);
  // Whatever the receipt says, a dispatch it names is ours, so a signal that came
  // during the start stops it before the receipt is read.
  dispatch = start.result?.dispatchId ?? null;
  if (dispatch) note(`dispatch ${dispatch}`);
  await yieldTurn();
  // Only a start Orca confirms as failed leaves a session to release. Any other outcome is the caller's to inspect.
  if (!start.ok) end(`worker-start: ${start.error}`, start.result?.state === "failed" ? "release" : "none");
  if (!dispatch) end("worker-start named no dispatch");

  let seen = "";
  let misses = 0;
  let waitingSince = null;
  let waitedOn = null;
  for (;;) {
    await sleep(pollMs);
    const shown = orca(["orchestration", "worker-show", "--dispatch", dispatch]);
    if (!shown.ok) {
      if (++misses >= 3) end(`worker-show failed 3 times: ${shown.error}`, "stop");
      continue;
    }
    misses = 0;
    const { state, stage, liveness, waitingOnHuman, lastError } = shown.result;
    const line = `state ${state} stage ${stage} liveness ${liveness} waitingOnHuman ${waitingOnHuman}`;
    if (line !== seen) note((seen = line));
    if (state === "succeeded") {
      if (!(isFile(out) && readFileSync(out, "utf8").trim())) end("worker succeeded and left no answer");
      console.log(`orca seat ok: ${values.out}`);
      return;
    }
    // A start Orca acknowledged can still fail later and keep its terminal open.
    if (state === "failed") end(`worker failed${lastError ? `: ${lastError}` : ""}`, "release");
    if (!unsettled.has(state)) end(`worker ${state}`);
    // A string is a confirmed wait and starts the clock. "unknown" means Orca did not
    // look, so it leaves the clock as it is. Only an absent field clears it.
    if (typeof waitingOnHuman !== "string") waitingSince = null;
    else if (waitingOnHuman !== "unknown") {
      waitingSince ??= Date.now();
      waitedOn = waitingOnHuman;
    }
    if (waitingSince !== null && Date.now() - waitingSince > waitLimitMs) end(`worker waited on a person: ${waitedOn}`, "stop");
  }
}

try {
  await main();
} catch (error) {
  // An unexpected throw still names the dispatch and leaves it for inspection.
  end(`unexpected error: ${error.message}`);
}
