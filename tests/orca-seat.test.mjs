import { afterEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../plugins/pstack/skills/poteto-mode/scripts/orca-seat.mjs", import.meta.url));
const made = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const posix = process.platform === "win32" ? test.skip : test;
const gitDir = dirname(spawnSync("which", ["git"], { encoding: "utf8" }).stdout.trim() || "/usr/bin/git");

// A fake `orca` first on PATH. It appends each argv to a record file and answers
// from the scenario in FAKE_SCENARIO: installed agent ids, the paths `worktree show`
// knows, the worker-start, worker-stop, and worker-release replies, the worker-show
// replies (the last repeats, and a step's delayMs holds its reply back), and what the
// fake seat leaves at its out file when it starts: text, a directory, or a FIFO.
// startDelayMs and stopDelayMs hold those replies back. Failed receipts take Orca's
// own shape, { ok: false, result } on exit 1, and retained or pending releases exit 0.
function fixture(scenario = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pstack-orca-seat-")));
  made.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin);
  const record = join(root, "record.jsonl");
  const fake = join(bin, "orca");
  writeFileSync(
    fake,
    `#!${process.execPath}
const fs = require("node:fs");
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_RECORD, JSON.stringify(argv) + "\\n");
const s = JSON.parse(process.env.FAKE_SCENARIO);
const reply = (value, code = 0) => { console.log(typeof value === "string" ? value : JSON.stringify(value)); process.exit(code); };
const ok = (result) => reply({ ok: true, result });
const bad = (message) => reply({ ok: false, error: { code: "x", message } }, 1);
const [group, sub] = argv;
const arg = (flag) => argv[argv.indexOf(flag) + 1];
if (group === "agent") ok({ agents: (s.installed ?? ["codex"]).map((id) => ({ id, name: id, default: false })) });
if (group === "worktree") {
  const path = arg("--worktree").slice("path:".length);
  const rootDir = require("node:path").dirname(process.env.FAKE_RECORD);
  if ((s.known ?? []).map((p) => (p.startsWith("@") ? rootDir + p.slice(1) : p)).includes(path)) ok({ worktree: { id: "repo::" + path } });
  bad("selector_not_found");
}
if (sub === "worker-start") {
  if (s.startDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s.startDelayMs);
  if (s.start) reply(s.start.stdout, s.start.exit ?? 0);
  if (s.answer === "<dir>") fs.mkdirSync(s.out);
  else if (s.answer === "<fifo>") require("node:child_process").spawnSync("/usr/bin/mkfifo", [s.out]);
  else if (s.answer !== undefined) fs.writeFileSync(s.out, s.answer);
  ok({ dispatchId: "ctx_1", state: "ready" });
}
if (sub === "worker-stop" && s.stopDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s.stopDelayMs);
if (sub === "worker-stop") s.stop ? reply(s.stop.stdout, s.stop.exit ?? 0) : ok({ dispatchId: arg("--dispatch"), state: "stopped" });
if (sub === "worker-release") s.release ? reply(s.release.stdout, s.release.exit ?? 0) : ok({ dispatchId: arg("--dispatch"), state: "released" });
if (sub === "worker-show") {
  const countFile = process.env.FAKE_RECORD + ".shows";
  const n = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, "utf8")) : 0;
  fs.writeFileSync(countFile, String(n + 1));
  const shows = s.shows ?? [{ state: "succeeded", stage: "settled" }];
  const { delayMs, ...step } = shows[Math.min(n, shows.length - 1)];
  if (delayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
  if (step.stdout !== undefined) reply(step.stdout, step.exit ?? 0);
  ok({ dispatchId: "ctx_1", liveness: "live", ...step });
}
bad("unexpected " + argv.join(" "));
`,
  );
  chmodSync(fake, 0o755);
  const prompt = join(root, "prompt.md");
  writeFileSync(prompt, "Read worker.md before anything else.\nJudge this.\n");
  const out = join(root, "out.md");
  const sc = { known: ["@"], answer: "the answer", ...scenario, out };
  const env = (extra, path) => ({ PATH: path, FAKE_RECORD: record, FAKE_SCENARIO: JSON.stringify(sc), ORCA_SEAT_POLL_MS: "20", ...extra });
  const argsFor = (seat, { flags = [], omit = [] } = {}) => {
    const args = [cli, seat];
    for (const [flag, value] of Object.entries({ "--cd": root, "--prompt": prompt, "--out": out })) {
      if (!omit.includes(flag)) args.push(flag, value);
    }
    return [...args, ...flags];
  };
  // The fake creates the record and then writes its first line, so a read between the two finds it empty.
  const calls = () => (existsSync(record) ? readFileSync(record, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
  const run = (seat, { flags, omit, path = bin, cwd, extra = {} } = {}) => {
    // The timeout turns a seat that never ends into a failed test instead of a hung suite.
    const result = spawnSync(process.execPath, argsFor(seat, { flags, omit }), { encoding: "utf8", env: env(extra, path), cwd, timeout: 4000, killSignal: "SIGKILL" });
    return { ...result, calls: calls() };
  };
  // A running seat, its exit code, and its stderr, for the signal tests.
  const start = (seat, extra = {}) => {
    const child = spawn(process.execPath, argsFor(seat), { env: env(extra, bin), stdio: "pipe" });
    let stderr = "";
    let stdout = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.stdout.on("data", (chunk) => (stdout += chunk));
    const exit = new Promise((done) => child.on("close", (status) => done({ status, stderr, stdout })));
    return { child, exit };
  };
  return { root, bin, out, prompt, run, start, calls, record, spec: `${out}.spec`, log: `${out}.log` };
}
const after = (argv, flag) => argv[argv.indexOf(flag) + 1];
const sub = (calls, name) => calls.filter((argv) => argv.includes(name));

posix("a settled worker with an answer exits 0 and leaves the answer in --out", () => {
  const { run, out, log } = fixture();
  const result = run("orca/codex");
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(`orca seat ok: ${out}\n`);
  expect(readFileSync(out, "utf8")).toBe("the answer");
  expect(readFileSync(log, "utf8")).toContain("dispatch ctx_1");
});

posix("a successful seat releases its worker once and exits 0", () => {
  const { run, out, log } = fixture();
  const result = run("orca/codex");
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(`orca seat ok: ${out}\n`);
  expect(result.stderr).toBe("");
  const releases = sub(result.calls, "worker-release");
  expect(releases).toHaveLength(1);
  expect(after(releases[0], "--dispatch")).toBe("ctx_1");
  expect(sub(result.calls, "worker-stop")).toEqual([]);
  expect(readFileSync(log, "utf8")).toContain("worker succeeded; released");
});

posix("a release Orca retains still passes the seat and warns with the dispatch", () => {
  const retained = { stdout: { ok: true, result: { dispatchId: "ctx_1", state: "retained", reason: "identity_unproven" } } };
  const { run, out, log } = fixture({ release: retained });
  const result = run("orca/codex");
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(`orca seat ok: ${out}\n`);
  expect(result.stderr).toBe(`orca seat warning: worker succeeded, dispatch ctx_1, release not confirmed: state retained${inspect}, log ${log}\n`);
  expect(sub(result.calls, "worker-release")).toHaveLength(1);
  expect(readFileSync(log, "utf8")).toContain("worker succeeded; release not confirmed");
});

posix("every Orca call is local and JSON, and never calls check", () => {
  const { run } = fixture({ shows: [{ state: "ready", stage: "input_accepted" }, { state: "succeeded", stage: "settled" }] });
  const { calls } = run("orca/codex");
  expect(calls.length).toBeGreaterThan(4);
  for (const argv of calls) {
    expect(after(argv, "--environment")).toBe("local");
    expect(argv).toContain("--json");
    expect(argv).not.toContain("check");
  }
  expect(sub(calls, "worker-show").length).toBe(2);
});

posix("worker-start gets the agent, the workspace, and the spec", () => {
  const { run, root, spec } = fixture({ installed: ["antigravity"] });
  const [argv] = sub(run("orca/antigravity").calls, "worker-start");
  expect(after(argv, "--agent")).toBe("antigravity");
  expect(after(argv, "--worktree")).toBe(`path:${root}`);
  expect(after(argv, "--spec-file")).toBe(spec);
  expect(after(argv, "--task-title")).toBe("pstack seat orca/antigravity");
  expect(argv).not.toContain("--model");
  expect(argv).not.toContain("--effort");
});

posix("--new-worktree starts the worker in a new child worktree and prints its path", () => {
  const workspace = "repo-1::/wt/x";
  const { run, out } = fixture({ shows: [{ state: "succeeded", stage: "settled", workspace }] });
  const result = run("orca/codex", { omit: ["--cd"], flags: ["--new-worktree", "x", "--base", "main"] });
  expect(result.status).toBe(0);
  const [argv] = sub(result.calls, "worker-start");
  const at = argv.indexOf("--worktree");
  expect(argv.slice(at, at + 7)).toEqual(["--worktree", "new-child", "--name", "x", "--setup", "skip", "--base-branch"]);
  expect(after(argv, "--base-branch")).toBe("main");
  expect(argv.join(" ")).not.toContain("path:");
  expect(sub(result.calls, "worktree")).toEqual([]);
  expect(result.stdout).toBe(`orca seat worktree: /wt/x\norca seat ok: ${out}\n`);
});

posix("--new-worktree --setup inherit passes inherit to worker-start", () => {
  const { run } = fixture();
  const result = run("orca/codex", { omit: ["--cd"], flags: ["--new-worktree", "x", "--setup", "inherit"] });
  expect(result.status).toBe(0);
  expect(after(sub(result.calls, "worker-start")[0], "--setup")).toBe("inherit");
});

posix("--new-worktree without --base passes no base, and an unknown path still passes", () => {
  const { run, log, spec } = fixture();
  const result = run("orca/codex", { omit: ["--cd"], flags: ["--new-worktree", "x"] });
  expect(result.status).toBe(0);
  expect(sub(result.calls, "worker-start")[0]).not.toContain("--base-branch");
  expect(after(sub(result.calls, "worker-start")[0], "--setup")).toBe("skip");
  expect(result.stdout).not.toContain("orca seat worktree");
  expect(readFileSync(log, "utf8")).toContain("worktree path unknown");
  expect(readFileSync(spec, "utf8")).not.toContain("Work in");
});

posix("--cd with --new-worktree, neither, --base alone, --setup alone, a bad --setup, and an empty flag value, and a repeated flag each exit 2", () => {
  for (const options of [
    { flags: ["--new-worktree", "x"] },
    { omit: ["--cd"] },
    { omit: ["--cd"], flags: ["--base", "main"] },
    { flags: ["--base", "main"] },
    { flags: ["--setup", "inherit"] },
    { omit: ["--cd"], flags: ["--new-worktree", "x", "--setup", "bogus"] },
    { flags: ["--new-worktree", ""] },
    { flags: ["--base", ""] },
    { omit: ["--cd"], flags: ["--new-worktree", "x", "--base", ""] },
    { omit: ["--cd"], flags: ["--cd", ""] },
    { omit: ["--cd"], flags: ["--new-worktree", "x", "--base", "", "--base", "origin/main"] },
    { flags: ["--cd", tmpdir()] },
  ]) {
    const result = fixture().run("orca/codex", options);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/^orca-seat: [^\n]+\n$/);
    expect(result.calls).toEqual([]);
  }
});

posix("orca/<agent>/<model> @<level> passes the model, which may hold a slash, and the effort", () => {
  const { run } = fixture({ installed: ["pi"] });
  const [argv] = sub(run("orca/pi/openai/gpt-x.5 @high").calls, "worker-start");
  expect(after(argv, "--model")).toBe("openai/gpt-x.5");
  expect(after(argv, "--effort")).toBe("high");
});

posix("a model with no level passes no effort", () => {
  const [argv] = sub(fixture().run("orca/codex/gpt-6.2-sol").calls, "worker-start");
  expect(after(argv, "--model")).toBe("gpt-6.2-sol");
  expect(argv).not.toContain("--effort");
});

posix("a level with no model exits 2, says so, and starts nothing", () => {
  const result = fixture().run("orca/codex @high");
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("needs a model");
  expect(result.calls).toEqual([]);
});

posix("the spec holds the prompt, the answer path, and a read-only instruction", () => {
  const { run, spec, out, prompt } = fixture();
  run("orca/codex");
  const text = readFileSync(spec, "utf8");
  expect(text.startsWith(readFileSync(prompt, "utf8"))).toBe(true);
  expect(text).toContain(`Write your complete final answer to ${out}.`);
  expect(text).toContain("worker_done");
  expect(text).toContain("Create or change no other file.");
  expect(text).not.toContain("Work in ");
});

posix("--write drops the read-only instruction", () => {
  const { run, spec } = fixture();
  expect(run("orca/codex", { flags: ["--write"] }).status).toBe(0);
  expect(readFileSync(spec, "utf8")).not.toContain("Create or change no other file.");
});

posix("a stale --out is removed before the run", () => {
  const { run, out } = fixture({ answer: undefined });
  writeFileSync(out, "stale");
  const result = run("orca/codex");
  expect(result.status).toBe(1);
  expect(existsSync(out)).toBe(false);
});

function repoIn(root, name) {
  const repo = join(root, name);
  mkdirSync(join(repo, "sub"), { recursive: true });
  spawnSync("git", ["init", "-q"], { cwd: repo });
  return repo;
}

posix("a --cd Orca does not know falls back to the git top level of the script's cwd and says to work in --cd", () => {
  const { root, bin, run, spec } = fixture({ known: ["@/repo"] });
  const repo = repoIn(root, "repo");
  const result = run("orca/codex", { path: `${bin}:${gitDir}`, cwd: repo });
  expect(result.status).toBe(0);
  expect(after(sub(result.calls, "worker-start")[0], "--worktree")).toBe(`path:${repo}`);
  expect(readFileSync(spec, "utf8")).toContain(`Work in ${root}.`);
});

posix("the git top level of --cd comes before the script's", () => {
  const { root, bin, prompt, out, spec } = fixture({ known: ["@/repo"] });
  const repo = repoIn(root, "repo");
  const result = spawnSync(process.execPath, [cli, "orca/codex", "--cd", join(repo, "sub"), "--prompt", prompt, "--out", out], {
    encoding: "utf8",
    cwd: tmpdir(),
    env: { PATH: `${bin}:${gitDir}`, FAKE_RECORD: join(root, "record.jsonl"), ORCA_SEAT_POLL_MS: "20", FAKE_SCENARIO: JSON.stringify({ known: ["@/repo"], answer: "x", out }) },
  });
  expect(result.status).toBe(0);
  expect(readFileSync(spec, "utf8")).toContain(`Work in ${join(repo, "sub")}.`);
  expect(readFileSync(join(root, "record.jsonl"), "utf8")).toContain(`path:${repo}"`);
});

posix("no workspace Orca knows is a failure that starts no worker", () => {
  const { run, log } = fixture({ known: [] });
  const result = run("orca/codex");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("orca seat failed: Orca knows no workspace");
  expect(result.stderr).toContain(`log ${log}`);
  expect(sub(result.calls, "worker-start")).toEqual([]);
});

posix("no orca on PATH exits 127", () => {
  const { run, root } = fixture();
  const empty = join(root, "empty");
  mkdirSync(empty);
  const result = run("orca/codex", { path: empty });
  expect(result.status).toBe(127);
  expect(result.stderr).toBe("orca seat unavailable: orca is not on PATH\n");
});

posix("ORCA_CLI_COMMAND names the CLI to run", () => {
  const { run, bin, root } = fixture();
  const renamed = join(root, "my-orca");
  writeFileSync(renamed, readFileSync(join(bin, "orca")));
  chmodSync(renamed, 0o755);
  rmSync(join(bin, "orca"));
  const result = run("orca/codex", { extra: { ORCA_CLI_COMMAND: renamed } });
  expect(result.status).toBe(0);
});

posix("an agent Orca does not list exits 127 and starts nothing", () => {
  const result = fixture({ installed: ["claude"] }).run("orca/grok");
  expect(result.status).toBe(127);
  expect(result.stderr).toBe("orca seat unavailable: agent grok is not in orca agent installed\n");
  expect(sub(result.calls, "worker-start")).toEqual([]);
});

const inspect = "; inspect it before starting a replacement";
const stopUnknown = { stdout: { ok: false, result: { dispatchId: "ctx_1", state: "stop_unknown", lastError: "pane did not exit" } }, exit: 1 };
const failedStart = { stdout: { ok: false, result: { dispatchId: "ctx_9", state: "failed", failedStage: "dispatch_input", lastError: "unknown model id" } }, exit: 1 };

for (const state of ["stopped", "abandoned", "stop_unknown", "start_unknown", "mystery"]) {
  posix(`a worker polled as ${state} fails the seat, stops and releases nothing, and leaves the dispatch for inspection`, () => {
    const { run, log } = fixture({ shows: [{ state: "ready", stage: "input_accepted" }, { state, stage: "process_stopped" }] });
    const result = run("orca/codex");
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(`orca seat failed: worker ${state}, dispatch ctx_1 left for inspection, log ${log}\n`);
    expect(sub(result.calls, "worker-show")).toHaveLength(2);
    expect(sub(result.calls, "worker-stop")).toEqual([]);
    expect(sub(result.calls, "worker-release")).toEqual([]);
  });
}

posix("a worker polled as failed is released once and the seat fails with Orca's reason", () => {
  const { run, log } = fixture({ shows: [{ state: "starting" }, { state: "failed", lastError: "agent readiness expired" }] });
  const result = run("orca/codex");
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker failed: agent readiness expired, dispatch ctx_1, log ${log}\n`);
  const releases = sub(result.calls, "worker-release");
  expect(releases).toHaveLength(1);
  expect(after(releases[0], "--dispatch")).toBe("ctx_1");
  expect(sub(result.calls, "worker-stop")).toEqual([]);
});

posix("a failed worker-start with no dispatch fails the seat and is not retried", () => {
  const { run, log } = fixture({ start: { stdout: { ok: false, error: { code: "x", message: "no room" } }, exit: 1 } });
  const result = run("orca/codex");
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker-start: no room, log ${log}\n`);
  expect(sub(result.calls, "worker-start")).toHaveLength(1);
  expect(sub(result.calls, "worker-release")).toEqual([]);
});

posix("a start Orca confirms as failed is released once and the seat names its dispatch and Orca's reason", () => {
  const { run, log } = fixture({ start: failedStart });
  const result = run("orca/codex/nope");
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker-start: unknown model id, dispatch ctx_9, log ${log}\n`);
  expect(sub(result.calls, "worker-start")).toHaveLength(1);
  const releases = sub(result.calls, "worker-release");
  expect(releases).toHaveLength(1);
  expect(after(releases[0], "--dispatch")).toBe("ctx_9");
  expect(after(releases[0], "--environment")).toBe("local");
  expect(readFileSync(log, "utf8")).toContain("dispatch ctx_9\n");
});

posix("an already released session counts as released", () => {
  const { run, log } = fixture({ start: failedStart, release: { stdout: { ok: true, result: { dispatchId: "ctx_9", state: "already_released" } } } });
  expect(run("orca/codex").stderr).toBe(`orca seat failed: worker-start: unknown model id, dispatch ctx_9, log ${log}\n`);
});

const unconfirmedReleases = [
  ["retained", { stdout: { ok: true, result: { dispatchId: "ctx_9", state: "retained", reason: "identity_unproven" } } }, "state retained"],
  ["release_pending", { stdout: { ok: true, result: { dispatchId: "ctx_9", state: "release_pending" } } }, "state release_pending"],
  ["release_unknown", { stdout: { ok: false, result: { dispatchId: "ctx_9", state: "release_unknown", lastError: "pty still alive" } }, exit: 1 }, "pty still alive"],
];
for (const [state, release, why] of unconfirmedReleases) {
  posix(`a release that ends ${state} is reported as not confirmed`, () => {
    const { run, log } = fixture({ start: failedStart, release });
    const result = run("orca/codex");
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(`orca seat failed: worker-start: unknown model id, dispatch ctx_9, release not confirmed: ${why}${inspect}, log ${log}\n`);
    expect(sub(result.calls, "worker-release")).toHaveLength(1);
  });
}

posix("a start whose outcome Orca does not know stops and releases nothing and names its dispatch", () => {
  const unknown = { ok: false, result: { dispatchId: "ctx_7", state: "outcome_unknown", lastError: "timed out" } };
  const { run, log } = fixture({ start: { stdout: unknown, exit: 1 } });
  const result = run("orca/codex");
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker-start: timed out, dispatch ctx_7 left for inspection, log ${log}\n`);
  expect(sub(result.calls, "worker-release")).toEqual([]);
  expect(sub(result.calls, "worker-stop")).toEqual([]);
});

posix("a worker that succeeds and leaves no answer names its dispatch", () => {
  const { run, log } = fixture({ answer: undefined });
  expect(run("orca/codex").stderr).toBe(`orca seat failed: worker succeeded and left no answer, dispatch ctx_1 left for inspection, log ${log}\n`);
});

for (const answer of ["", " \n\t\n", "<dir>", "<fifo>"]) {
  posix(`a worker that succeeds and leaves --out as ${JSON.stringify(answer)} fails the seat without blocking`, () => {
    const { run, log } = fixture({ answer });
    const result = run("orca/codex");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("left no answer");
    expect(result.stderr).toContain(`log ${log}`);
  });
}

const wait = "agent-trust-workspace (via hook)";
const waiting = { state: "ready", stage: "input_accepted", waitingOnHuman: wait };
const unknownWait = { state: "ready", stage: "input_accepted", waitingOnHuman: "unknown" };

posix("a confirmed wait on a person that outlasts the limit stops the worker once and fails the seat", () => {
  const { run, log } = fixture({ shows: [waiting] });
  const result = run("orca/codex", { extra: { ORCA_SEAT_WAIT_MS: "100" } });
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker waited on a person: ${wait}, dispatch ctx_1, log ${log}\n`);
  expect(sub(result.calls, "worker-stop")).toHaveLength(1);
});

posix("an unknown wait keeps the clock running, and only a later confirmed wait past the limit stops the worker", () => {
  const { run, log } = fixture({ shows: [waiting, { ...unknownWait, delayMs: 150 }, waiting] });
  const result = run("orca/codex", { extra: { ORCA_SEAT_WAIT_MS: "100" } });
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker waited on a person: ${wait}, dispatch ctx_1, log ${log}\n`);
  expect(sub(result.calls, "worker-show")).toHaveLength(3);
  expect(sub(result.calls, "worker-stop")).toHaveLength(1);
});

posix("a confirmed wait followed only by unknown polls past the limit never stops the worker", () => {
  const shows = [waiting, unknownWait, { ...unknownWait, delayMs: 150 }, unknownWait, { state: "succeeded", stage: "settled" }];
  const result = fixture({ shows }).run("orca/codex", { extra: { ORCA_SEAT_WAIT_MS: "100" } });
  expect(result.status).toBe(0);
  expect(sub(result.calls, "worker-stop")).toEqual([]);
});

const idle = { state: "ready", stage: "input_accepted", activity: "idle" };
const working = { ...idle, activity: "working" };
const quiet = { state: "ready", stage: "input_accepted" };
const idleTooLong = [working, idle, { ...idle, delayMs: 150 }, idle];
const idleMs = { ORCA_SEAT_IDLE_MS: "100" };

posix("a worker idle past the limit with an answer passes, is stopped once, and the log says so", () => {
  const { run, out, log } = fixture({ shows: idleTooLong });
  const result = run("orca/codex", { extra: idleMs });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(`orca seat ok: ${out}\n`);
  expect(result.stderr).toBe("");
  expect(sub(result.calls, "worker-show")).toHaveLength(3);
  const stops = sub(result.calls, "worker-stop");
  expect(stops).toHaveLength(1);
  expect(after(stops[0], "--dispatch")).toBe("ctx_1");
  expect(readFileSync(log, "utf8")).toContain("worker went idle without worker_done; answer accepted\n");
});

posix("a worker idle past the limit with no answer is stopped once and fails the seat with its dispatch", () => {
  const { run, log } = fixture({ shows: idleTooLong, answer: undefined });
  const result = run("orca/codex", { extra: idleMs });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe(`orca seat failed: worker went idle without reporting and left no answer, dispatch ctx_1, log ${log}\n`);
  expect(sub(result.calls, "worker-stop")).toHaveLength(1);
});

posix("an accepted idle answer whose stop Orca cannot confirm still passes and names the dispatch on stderr", () => {
  const { run, out, log } = fixture({ shows: idleTooLong, stop: stopUnknown });
  const result = run("orca/codex", { extra: idleMs });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe(`orca seat ok: ${out}\n`);
  expect(result.stderr).toBe(`orca seat warning: worker went idle without worker_done, dispatch ctx_1, stop not confirmed: pane did not exit${inspect}, log ${log}\n`);
  expect(sub(result.calls, "worker-stop")).toHaveLength(1);
});

posix("working clears the idle clock, so the limit counts from the next idle", () => {
  const shows = [idle, { ...working, delayMs: 150 }, idle, { ...idle, delayMs: 150 }, idle];
  const result = fixture({ shows }).run("orca/codex", { extra: idleMs });
  expect(result.status).toBe(0);
  expect(sub(result.calls, "worker-show")).toHaveLength(4);
  expect(sub(result.calls, "worker-stop")).toHaveLength(1);
});

posix("an absent activity keeps the idle clock running", () => {
  const shows = [idle, { ...quiet, delayMs: 150 }, idle, { state: "succeeded", stage: "settled" }];
  const result = fixture({ shows }).run("orca/codex", { extra: idleMs });
  expect(result.status).toBe(0);
  expect(sub(result.calls, "worker-show")).toHaveLength(3);
  expect(sub(result.calls, "worker-stop")).toHaveLength(1);
});

posix("a wait Orca sees cleared resets the clock", () => {
  const clear = { state: "ready", stage: "input_accepted" };
  const shows = [waiting, waiting, clear, waiting, waiting, clear, { state: "succeeded", stage: "settled" }];
  const result = fixture({ shows }).run("orca/codex", { extra: { ORCA_SEAT_WAIT_MS: "70" } });
  expect(result.status).toBe(0);
  expect(sub(result.calls, "worker-stop")).toEqual([]);
});

posix("waitingOnHuman unknown or absent with no confirmed wait never starts the clock", () => {
  const shows = [unknownWait, { state: "ready" }, unknownWait, { state: "succeeded", stage: "settled" }];
  const result = fixture({ shows }).run("orca/codex", { extra: { ORCA_SEAT_WAIT_MS: "1" } });
  expect(result.status).toBe(0);
  expect(sub(result.calls, "worker-stop")).toEqual([]);
});

posix("one worker-show failure is retried and three in a row stop the worker once and fail the seat", () => {
  const broken = { stdout: "not json", exit: 0 };
  const recovered = fixture({ shows: [broken, broken, { state: "succeeded", stage: "settled" }] }).run("orca/codex");
  expect(recovered.status).toBe(0);
  const { run, log } = fixture({ shows: [broken] });
  const dead = run("orca/codex");
  expect(dead.status).toBe(1);
  expect(dead.stderr).toBe(`orca seat failed: worker-show failed 3 times: exit 0, dispatch ctx_1, log ${log}\n`);
  expect(sub(dead.calls, "worker-show")).toHaveLength(3);
  const stops = sub(dead.calls, "worker-stop");
  expect(stops).toHaveLength(1);
  expect(after(stops[0], "--dispatch")).toBe("ctx_1");
});

posix("a stop Orca cannot confirm is reported with the dispatch", () => {
  const { run, log } = fixture({ shows: [{ stdout: "not json", exit: 0 }], stop: stopUnknown });
  const result = run("orca/codex");
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker-show failed 3 times: exit 0, dispatch ctx_1, stop not confirmed: pane did not exit${inspect}, log ${log}\n`);
  expect(sub(result.calls, "worker-stop")).toHaveLength(1);
});

posix("a ready worker whose process exited ends the seat and leaves its dispatch for inspection", () => {
  const { run, log } = fixture({ answer: undefined, shows: [{ state: "ready", stage: "input_accepted", liveness: "exited" }] });
  const result = run("orca/codex");
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker process exited without reporting, dispatch ctx_1 left for inspection, log ${log}\n`);
  expect(sub(result.calls, "worker-show")).toHaveLength(1);
  expect(sub(result.calls, "worker-stop")).toEqual([]);
});

posix("a stop Orca answers as still stopping is reported as not confirmed", () => {
  const stopping = { stdout: { ok: true, result: { dispatchId: "ctx_1", state: "stopping" } }, exit: 0 };
  const { run, log } = fixture({ shows: [{ stdout: "not json", exit: 0 }], stop: stopping });
  const result = run("orca/codex");
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker-show failed 3 times: exit 0, dispatch ctx_1, stop not confirmed: state stopping${inspect}, log ${log}\n`);
  expect(sub(result.calls, "worker-stop")).toHaveLength(1);
});

posix("a start that times out names its dispatch in the error, and the seat reports and logs it", () => {
  const timedOut = { ok: false, error: { code: "timeout", message: "start timed out", data: { dispatchId: "ctx_8" } } };
  const { run, log } = fixture({ start: { stdout: timedOut, exit: 1 } });
  const result = run("orca/codex");
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker-start: start timed out, dispatch ctx_8 left for inspection, log ${log}\n`);
  expect(readFileSync(log, "utf8")).toContain("dispatch ctx_8\n");
  expect(sub(result.calls, "worker-stop")).toEqual([]);
  expect(sub(result.calls, "worker-release")).toEqual([]);
});

test("a record the fake has created and not yet written reads as no calls", () => {
  const { calls, record } = fixture();
  writeFileSync(record, "");
  expect(calls()).toEqual([]);
});

// Wait for the record to show `name`, then signal the seat.
async function signalAfter(seat, calls, name, signal = "SIGTERM") {
  for (let i = 0; i < 400 && !sub(calls(), name).length; i++) await new Promise((r) => setTimeout(r, 10));
  seat.child.kill(signal);
  return seat.exit;
}

posix("SIGTERM after dispatch stops the worker once, says so, and exits 143", async () => {
  const { start, calls, log } = fixture({ shows: [{ state: "ready", stage: "input_accepted" }] });
  const { status, stderr } = await signalAfter(start("orca/codex"), calls, "worker-show");
  expect(status).toBe(143);
  expect(stderr).toBe(`orca seat failed: cancelled by SIGTERM, dispatch ctx_1, log ${log}\n`);
  const stops = sub(calls(), "worker-stop");
  expect(stops).toHaveLength(1);
  expect(after(stops[0], "--dispatch")).toBe("ctx_1");
  expect(after(stops[0], "--environment")).toBe("local");
});

posix("SIGINT whose stop Orca cannot confirm exits 130 and reports the unconfirmed stop", async () => {
  const { start, calls, log } = fixture({ shows: [{ state: "ready", stage: "input_accepted" }], stop: stopUnknown });
  const { status, stderr } = await signalAfter(start("orca/codex"), calls, "worker-show", "SIGINT");
  expect(status).toBe(130);
  expect(stderr).toBe(`orca seat failed: cancelled by SIGINT, dispatch ctx_1, stop not confirmed: pane did not exit${inspect}, log ${log}\n`);
  expect(sub(calls(), "worker-stop")).toHaveLength(1);
});

posix("SIGTERM during a worker-start that succeeds stops the dispatch its receipt names, once, and exits 143", async () => {
  const { start, calls, log } = fixture({ startDelayMs: 600, shows: [{ state: "ready", stage: "input_accepted" }] });
  const { status, stderr } = await signalAfter(start("orca/codex"), calls, "worker-start");
  expect(status).toBe(143);
  expect(stderr).toBe(`orca seat failed: cancelled by SIGTERM, dispatch ctx_1, log ${log}\n`);
  const stops = sub(calls(), "worker-stop");
  expect(stops).toHaveLength(1);
  expect(after(stops[0], "--dispatch")).toBe("ctx_1");
});

posix("SIGTERM during a worker-start whose outcome is unknown stops the dispatch its receipt names, once, and exits 143", async () => {
  const unknown = { ok: false, result: { dispatchId: "ctx_7", state: "outcome_unknown", lastError: "timed out" } };
  const { start, calls, log } = fixture({ startDelayMs: 600, start: { stdout: unknown, exit: 1 } });
  const { status, stderr } = await signalAfter(start("orca/codex"), calls, "worker-start");
  expect(status).toBe(143);
  expect(stderr).toBe(`orca seat failed: cancelled by SIGTERM, dispatch ctx_7, log ${log}\n`);
  const stops = sub(calls(), "worker-stop");
  expect(stops).toHaveLength(1);
  expect(after(stops[0], "--dispatch")).toBe("ctx_7");
});

posix("SIGTERM during a final worker-show that reports success exits 143, names the dispatch, and never says ok", async () => {
  const { start, calls, log } = fixture({ shows: [{ state: "succeeded", stage: "settled", delayMs: 600 }] });
  const { status, stderr, stdout } = await signalAfter(start("orca/codex"), calls, "worker-show");
  expect(status).toBe(143);
  expect(stdout).toBe("");
  expect(stderr).toBe(`orca seat failed: cancelled by SIGTERM, dispatch ctx_1, log ${log}\n`);
  expect(sub(calls(), "worker-stop")).toHaveLength(1);
});

posix("SIGTERM during a worker-start Orca confirms as failed releases its dispatch once, stops nothing, and exits 143", async () => {
  const { start, calls, log } = fixture({ startDelayMs: 600, start: failedStart });
  const { status, stderr } = await signalAfter(start("orca/codex"), calls, "worker-start");
  expect(status).toBe(143);
  expect(stderr).toBe(`orca seat failed: cancelled by SIGTERM, dispatch ctx_9, log ${log}\n`);
  const releases = sub(calls(), "worker-release");
  expect(releases).toHaveLength(1);
  expect(after(releases[0], "--dispatch")).toBe("ctx_9");
  expect(sub(calls(), "worker-stop")).toEqual([]);
});

posix("a signal during the stop of an accepted idle answer is ignored, so the seat still passes", async () => {
  const { start, calls, out } = fixture({ shows: idleTooLong, stopDelayMs: 600 });
  const { status, stderr, stdout } = await signalAfter(start("orca/codex", idleMs), calls, "worker-stop");
  expect(status).toBe(0);
  expect(stdout).toBe(`orca seat ok: ${out}\n`);
  expect(stderr).toBe("");
  expect(sub(calls(), "worker-stop")).toHaveLength(1);
});

posix("a stop Orca answers with an already failed dispatch is reported as not confirmed", async () => {
  const settledFailed = { stdout: { ok: true, result: { dispatchId: "ctx_1", state: "failed", alreadySettled: true, processAction: "none" } } };
  const { start, calls, log } = fixture({ shows: [{ state: "ready", stage: "input_accepted" }], stop: settledFailed });
  const { status, stderr } = await signalAfter(start("orca/codex"), calls, "worker-show");
  expect(status).toBe(143);
  expect(stderr).toBe(`orca seat failed: cancelled by SIGTERM, dispatch ctx_1, stop not confirmed: state failed${inspect}, log ${log}\n`);
});

posix("a second run to the same --out starts a fresh log", () => {
  const { run, log } = fixture();
  expect(run("orca/codex").status).toBe(0);
  expect(run("orca/codex").status).toBe(0);
  expect(readFileSync(log, "utf8").match(/^dispatch /gm)).toHaveLength(1);
});

posix("a --cd that is not a directory exits 2 and calls no Orca", () => {
  const { run, root } = fixture();
  for (const cd of [join(root, "missing"), join(root, "prompt.md")]) {
    const result = run("orca/codex", { omit: ["--cd"], flags: ["--cd", cd] });
    expect(result.status).toBe(2);
    expect(result.calls).toEqual([]);
  }
});

posix("a --prompt that names <out>.spec or <out>.log exits 2, calls no Orca, and writes nothing", () => {
  const { run, out, spec, log } = fixture();
  for (const file of [spec, log]) {
    writeFileSync(file, "prompt text");
    const result = run("orca/codex", { omit: ["--prompt"], flags: ["--prompt", file] });
    expect(result.status).toBe(2);
    expect(result.calls).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe("prompt text");
  }
  expect(existsSync(out)).toBe(false);
});

posix("a --prompt reached through a symlink is still the file beside --out, so it exits 2 and keeps the prompt", () => {
  const { run, root, out, prompt } = fixture();
  symlinkSync(root, join(root, "link"));
  const viaLink = join(root, "link", "out.md.spec");
  writeFileSync(`${out}.spec`, "prompt text");
  const linked = run("orca/codex", { omit: ["--prompt"], flags: ["--prompt", viaLink] });
  expect(linked.status).toBe(2);
  expect(linked.calls).toEqual([]);
  rmSync(`${out}.spec`);
  // A symlink at <out>.log that points at the prompt would be truncated through the link.
  symlinkSync(prompt, `${out}.log`);
  const pointed = run("orca/codex");
  expect(pointed.status).toBe(2);
  expect(pointed.calls).toEqual([]);
  expect(readFileSync(prompt, "utf8")).toContain("Judge this.");
});

posix("a --prompt that is a hard link to <out>.log exits 2 and calls no Orca", () => {
  const { run, prompt, log } = fixture();
  linkSync(prompt, log);
  const result = run("orca/codex");
  expect(result.status).toBe(2);
  expect(result.calls).toEqual([]);
  expect(readFileSync(prompt, "utf8")).toContain("Judge this.");
});

posix("a symlink left at <out>.spec is replaced, so the spec never lands in --out", () => {
  const { run, out, spec } = fixture({ answer: undefined });
  symlinkSync(out, spec);
  const result = run("orca/codex");
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("left no answer");
  expect(existsSync(out)).toBe(false);
  expect(lstatSync(spec).isFile()).toBe(true);
});

posix("an --out that exists and is not a regular file exits 2 and calls no Orca", () => {
  const { run, out } = fixture();
  mkdirSync(out);
  const result = run("orca/codex");
  expect(result.status).toBe(2);
  expect(result.calls).toEqual([]);
});

posix("--out on the prompt file exits 2 and keeps the prompt", () => {
  const { run, prompt } = fixture();
  const before = readFileSync(prompt, "utf8");
  const result = run("orca/codex", { flags: ["--out", prompt] });
  expect(result.status).toBe(2);
  expect(result.calls).toEqual([]);
  expect(readFileSync(prompt, "utf8")).toBe(before);
});

for (const seat of ["opus", "codex", "orca", "orca/", "orca/Codex", "orca/codex/", "orca/codex/X", "orca/codex @bogus", "orca/codex/m @max extra"]) {
  posix(`malformed seat ${JSON.stringify(seat)} exits 2 and calls no Orca`, () => {
    const result = fixture().run(seat);
    expect(result.status).toBe(2);
    expect(result.stderr.trim().split("\n")).toHaveLength(1);
    expect(result.calls).toEqual([]);
  });
}

for (const flag of ["--cd", "--prompt", "--out"]) {
  posix(`a missing ${flag} exits 2 and calls no Orca`, () => {
    const result = fixture().run("orca/codex", { omit: [flag] });
    expect(result.status).toBe(2);
    expect(result.calls).toEqual([]);
  });
}

posix.each([["--network"], ["--add-dir"], ["--bogus"]])("unknown flag %s exits 2 and calls no Orca", (flag) => {
  const result = fixture().run("orca/codex", { flags: [flag] });
  expect(result.status).toBe(2);
  expect(result.calls).toEqual([]);
});
