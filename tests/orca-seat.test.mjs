import { afterEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
// knows, the worker-start reply, the worker-show replies (the last repeats), and
// the text the fake seat "writes" to its out file when it starts.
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
  if (s.start) reply(s.start.stdout, s.start.exit ?? 0);
  if (s.answer !== undefined) fs.writeFileSync(s.out, s.answer);
  if (s.startDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s.startDelayMs);
  ok({ dispatchId: "ctx_1", state: "ready" });
}
if (sub === "worker-stop") ok({ state: "stopped" });
if (sub === "worker-release") s.releaseFails ? bad("release refused") : ok({ state: "released" });
if (sub === "worker-show") {
  const countFile = process.env.FAKE_RECORD + ".shows";
  const n = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, "utf8")) : 0;
  fs.writeFileSync(countFile, String(n + 1));
  const shows = s.shows ?? [{ state: "succeeded", stage: "settled" }];
  const step = shows[Math.min(n, shows.length - 1)];
  if (step.stdout !== undefined) reply(step.stdout, step.exit ?? 0);
  ok({ dispatchId: "ctx_1", liveness: "live", waitingOnHuman: false, ...step });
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
  const calls = () => (existsSync(record) ? readFileSync(record, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
  const run = (seat, { flags, omit, path = bin, cwd, extra = {} } = {}) => {
    const result = spawnSync(process.execPath, argsFor(seat, { flags, omit }), { encoding: "utf8", env: env(extra, path), cwd });
    return { ...result, calls: calls() };
  };
  const start = (seat) => spawn(process.execPath, argsFor(seat), { env: env({}, bin), stdio: "pipe" });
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

posix("a worker stopped from outside fails the seat, though its stage never reads settled", () => {
  const { run, log } = fixture({ shows: [{ state: "ready", stage: "input_accepted" }, { state: "stopping", stage: "input_accepted" }, { state: "stopped", stage: "process_stopped" }] });
  const result = run("orca/codex");
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker stopped, log ${log}\n`);
  expect(sub(result.calls, "worker-show")).toHaveLength(3);
});

posix("a failed worker-start fails the seat and is not retried", () => {
  const { run, log } = fixture({ start: { stdout: { ok: false, error: { code: "x", message: "no room" } }, exit: 1 } });
  const result = run("orca/codex");
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker-start: no room, log ${log}\n`);
  expect(sub(result.calls, "worker-start")).toHaveLength(1);
  expect(sub(result.calls, "worker-release")).toEqual([]);
});

posix("a start that fails after Orca opened the session releases it and reports Orca's reason", () => {
  const failed = { ok: false, result: { dispatchId: "ctx_9", state: "failed", failedStage: "dispatch_input", lastError: "unknown model id" } };
  const { run, log } = fixture({ start: { stdout: failed, exit: 1 } });
  const result = run("orca/codex/nope");
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker-start: unknown model id, log ${log}\n`);
  expect(sub(result.calls, "worker-start")).toHaveLength(1);
  const [release] = sub(result.calls, "worker-release");
  expect(after(release, "--dispatch")).toBe("ctx_9");
  expect(after(release, "--environment")).toBe("local");
});

posix("a start whose outcome Orca does not know releases nothing and names its dispatch", () => {
  const unknown = { ok: false, result: { dispatchId: "ctx_7", state: "outcome_unknown", lastError: "timed out" } };
  const { run, log } = fixture({ start: { stdout: unknown, exit: 1 } });
  const result = run("orca/codex");
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker-start: timed out, dispatch ctx_7 left for inspection, log ${log}\n`);
  expect(sub(result.calls, "worker-release")).toEqual([]);
  expect(sub(result.calls, "worker-stop")).toEqual([]);
});

posix("a failed start whose release fails says so and names the dispatch", () => {
  const failed = { ok: false, result: { dispatchId: "ctx_9", state: "failed", lastError: "unknown model id" } };
  const { run, log } = fixture({ start: { stdout: failed, exit: 1 }, releaseFails: true });
  const result = run("orca/codex");
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker-start: unknown model id, dispatch ctx_9 left for inspection, release failed: release refused, log ${log}\n`);
  expect(sub(result.calls, "worker-release")).toHaveLength(1);
});

posix("a worker that settles failed fails the seat", () => {
  const { run, log } = fixture({ shows: [{ state: "failed", stage: "settled" }] });
  const result = run("orca/codex");
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker failed, log ${log}\n`);
  expect(result.stdout).not.toContain("orca seat ok");
});

for (const answer of ["", " \n\t\n"]) {
  posix(`a worker that succeeds and leaves --out as ${JSON.stringify(answer)} fails the seat`, () => {
    const { run, log } = fixture({ answer });
    const result = run("orca/codex");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("left no answer");
    expect(result.stderr).toContain(`log ${log}`);
  });
}

const wait = "agent-trust-workspace (via hook)";
const waiting = { state: "ready", stage: "input_accepted", waitingOnHuman: wait };

posix("a confirmed wait on a person that outlasts the limit stops the worker once and fails the seat", () => {
  const { run, log } = fixture({ shows: [waiting] });
  const result = run("orca/codex", { extra: { ORCA_SEAT_WAIT_MS: "100" } });
  expect(result.status).toBe(1);
  expect(result.stderr).toBe(`orca seat failed: worker waited on a person: ${wait}, dispatch ctx_1, log ${log}\n`);
  expect(sub(result.calls, "worker-stop")).toHaveLength(1);
});

posix("a wait that clears before the limit resets the clock", () => {
  const clear = { state: "ready", stage: "input_accepted" };
  const shows = [waiting, waiting, clear, waiting, waiting, clear, { state: "succeeded", stage: "settled" }];
  const result = fixture({ shows }).run("orca/codex", { extra: { ORCA_SEAT_WAIT_MS: "70" } });
  expect(result.status).toBe(0);
  expect(sub(result.calls, "worker-stop")).toEqual([]);
});

posix("waitingOnHuman unknown, absent, or false is not a wait", () => {
  const shows = [{ state: "ready", waitingOnHuman: "unknown" }, { state: "ready" }, { state: "ready", waitingOnHuman: false }, { state: "ready", waitingOnHuman: "unknown" }, { state: "succeeded", stage: "settled" }];
  const result = fixture({ shows }).run("orca/codex", { extra: { ORCA_SEAT_WAIT_MS: "1" } });
  expect(result.status).toBe(0);
  expect(sub(result.calls, "worker-stop")).toEqual([]);
});

posix("one worker-show failure is retried and three in a row fail the seat", () => {
  const broken = { stdout: "not json", exit: 0 };
  const recovered = fixture({ shows: [broken, broken, { state: "succeeded", stage: "settled" }] }).run("orca/codex");
  expect(recovered.status).toBe(0);
  const dead = fixture({ shows: [broken] }).run("orca/codex");
  expect(dead.status).toBe(1);
  expect(dead.stderr).toContain("worker-show failed 3 times");
  expect(dead.stderr).toContain("dispatch ctx_1");
  expect(sub(dead.calls, "worker-show")).toHaveLength(3);
  expect(sub(dead.calls, "worker-stop")).toHaveLength(1);
});

posix("SIGTERM after dispatch stops the worker once and exits 143", async () => {
  const { start, calls } = fixture({ shows: [{ state: "ready", stage: "input_accepted" }] });
  const child = start("orca/codex");
  const code = new Promise((done) => child.on("exit", (status) => done(status)));
  for (let i = 0; i < 200 && !sub(calls(), "worker-show").length; i++) await new Promise((r) => setTimeout(r, 25));
  child.kill("SIGTERM");
  expect(await code).toBe(143);
  const stops = sub(calls(), "worker-stop");
  expect(stops).toHaveLength(1);
  expect(after(stops[0], "--dispatch")).toBe("ctx_1");
  expect(after(stops[0], "--environment")).toBe("local");
});

posix("SIGTERM during worker-start stops the dispatch the receipt names, once, and exits 143", async () => {
  const { start, calls } = fixture({ startDelayMs: 600, shows: [{ state: "ready", stage: "input_accepted" }] });
  const child = start("orca/codex");
  const code = new Promise((done) => child.on("exit", (status) => done(status)));
  for (let i = 0; i < 200 && !sub(calls(), "worker-start").length; i++) await new Promise((r) => setTimeout(r, 10));
  child.kill("SIGTERM");
  expect(await code).toBe(143);
  const stops = sub(calls(), "worker-stop");
  expect(stops).toHaveLength(1);
  expect(after(stops[0], "--dispatch")).toBe("ctx_1");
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
