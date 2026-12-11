import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { sessionFile } from "../../plugins/pstack/pi/agents.ts";
import { SETTLE_POLL_MS } from "../../plugins/pstack/pi/orca-child.ts";
import { AGENT_OF, running, splitTarget, TmuxChild, tmuxSession } from "../../plugins/pstack/pi/tmux-child.ts";
import { alive, readEntries, waitFor } from "./harness.mjs";
import { expectNoneLeft, recordTimers, stopRecording } from "./timer-recorder.mjs";

const FAKE_TMUX = fileURLToPath(new URL("./fake-tmux.mjs", import.meta.url));
const FAKE_PI = fileURLToPath(new URL("./fake-interactive-pi.mjs", import.meta.url));
const GRACE = 300;
const PARENT = "%3";

const scratch = [];
const children = [];
const servers = [];
afterEach(stopRecording);
afterEach(() => {
  for (const child of children.splice(0)) child.signal("SIGKILL");
  for (const socket of servers.splice(0)) spawnSync("tmux", ["-S", socket, "kill-server"]);
  for (const dir of scratch.splice(0)) {
    for (const { pid } of logged(dir, "pi.jsonl")) if (pid) kill(pid);
    rmSync(dir, { recursive: true });
  }
  delete process.env.FAKE_ORCA_DIR;
});

const kill = (pid) => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {}
};
const logged = (dir, name) => (existsSync(join(dir, name)) ? readEntries(join(dir, name)) : []);

function launch(prompt, { script = {}, env = {}, title = "a title (a0123456789abcdef)", session } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pstack-tmux-")));
  scratch.push(root);
  const cwd = join(root, "work");
  const identity = { sessionDir: join(root, "agents"), sessionId: randomUUID() };
  mkdirSync(cwd);
  mkdirSync(identity.sessionDir);
  writeFileSync(join(root, "script.json"), JSON.stringify({ pollMs: SETTLE_POLL_MS, ...script }));
  process.env.FAKE_ORCA_DIR = root;
  const started = [];
  const child = new TmuxChild(
    FAKE_PI,
    ["--session-id", identity.sessionId, "--session-dir", identity.sessionDir],
    {
      session: session ?? { cli: FAKE_TMUX, socket: join(root, "sock"), pane: PARENT },
      title,
      cwd,
      env: { FAKE_ORCA_DIR: root, ...env },
      files: join(identity.sessionDir, "a1"),
      graceMs: GRACE,
      transcript: () => sessionFile(identity),
      onStart: (pid) => started.push(pid),
    },
    prompt,
  );
  children.push(child);
  const calls = (...command) => logged(root, "calls.jsonl").filter((argv) => command.every((word, i) => argv[i] === word));
  const leftovers = () => readdirSync(identity.sessionDir).filter((name) => name.startsWith("a1."));
  return { child, root, cwd, started, calls, leftovers, pi: () => logged(root, "pi.jsonl") };
}

describe("TmuxChild", () => {
  test("a run splits the parent's pane, settles on the reply, ends pi, and closes the pane", async () => {
    const run = launch("count the files", { env: { PSTACK_PROBE: "it's $HOME", TMUX: "/tmp/parent,1,0", TMUX_PANE: PARENT } });
    const exit = await run.child.exited;
    expect(exit).toEqual({ exitCode: null, settled: true, finalText: "reply to count the files", errorMessage: "", interruption: undefined, stderr: "" });
    const [split] = run.calls("split-window");
    expect(split.at(-1)).toMatch(/\/a1\.[0-9a-f-]{36}\.sh$/);
    expect(split).toEqual(["split-window", "-d", "-h", "-l", "50%", "-t", PARENT, "-c", run.cwd, "-P", "-F", "#{pane_id} #{pane_pid}", "--", "sh", split.at(-1)]);
    expect(run.calls("set-option")).toEqual([["set-option", "-p", "-t", "%7", AGENT_OF, PARENT]]);
    expect(run.calls("select-pane")).toEqual([["select-pane", "-t", "%7", "-T", "a title (a0123456789abcdef)"]]);
    expect(run.calls("select-layout")).toEqual([]);
    const [pi] = run.pi();
    expect(run.started).toEqual([pi.pid]);
    expect(pi.cwd).toBe(run.cwd);
    expect(pi.argv.slice(-2)).toEqual(["--", "count the files"]);
    expect(pi.env).toMatchObject({ PSTACK_PROBE: "it's $HOME" });
    // The pane's own TMUX_PANE, not the parent's, so the agent's agents split its pane.
    expect(pi.tmuxPane).toBe("%7");
    // Ended: the process that started it may not have reaped it yet.
    expect(running(pi.pid)).toBe(false);
    expect(run.calls("kill-pane")).toEqual([["kill-pane", "-t", "%7"]]);
    expect(run.leftovers()).toEqual([]);
  });

  test("a later agent stacks under the last agent pane of the parent, and the column is evened out", async () => {
    const run = launch("x", { script: { panes: `${PARENT} \n%4 ${PARENT}\n%5 %4\n%6 ${PARENT}\n` } });
    await run.child.exited;
    expect(run.calls("split-window")[0].slice(0, 5)).toEqual(["split-window", "-d", "-v", "-t", "%6"]);
    expect(run.calls("select-layout")).toEqual([["select-layout", "-E", "-t", "%7"]]);
  });

  test("a steer is pasted bracketed through a buffer and submitted, and the run settles only once its turn is in", async () => {
    const run = launch("start", { script: { awaitSteer: true } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 1);
    expect(await run.child.steer("--help me\ninstead")).toEqual({ response: { success: true }, taken: true });
    expect(await run.child.exited).toMatchObject({ settled: true, finalText: "steered: --help me\ninstead" });
    const [load] = run.calls("load-buffer");
    expect(load.slice(0, 2)).toEqual(["load-buffer", "-b"]);
    expect(run.calls("paste-buffer")).toEqual([["paste-buffer", "-d", "-p", "-r", "-b", load[2], "-t", "%7"]]);
    expect(run.calls("send-keys")).toEqual([["send-keys", "-t", "%7", "Enter"]]);
    expect(await run.child.steer("too late")).toEqual({ response: undefined, taken: false });
  }, 15_000);

  test("two steers sent at once reach pi as two messages, and the run settles on both", async () => {
    // Enter lags its paste, so unordered steers would paste twice before either Enter.
    const run = launch("start", { script: { steers: 2, delay: { "send-keys": 500 } } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 1);
    const taken = { response: { success: true }, taken: true };
    expect(await Promise.all([run.child.steer("first"), run.child.steer("second")])).toEqual([taken, taken]);
    expect(await run.child.exited).toMatchObject({ settled: true, finalText: "steered: first | second" });
  }, 15_000);

  test("a steer that pi's editor would run as a shell or slash command is refused, not typed", async () => {
    const run = launch("start", { script: { hang: true } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 2);
    for (const message of ["!rm -rf x", "  /quit"]) {
      expect((await run.child.steer(message)).response.error).toContain("starts with ! or /");
    }
    expect(run.calls("load-buffer")).toEqual([]);
    run.child.end(GRACE);
    await run.child.exited;
  });

  test("a steer whose paste fails is not taken, and its buffer is deleted", async () => {
    const run = launch("start", { script: { hang: true, fail: { "paste-buffer": "can't find pane: %7" } } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 2);
    expect(await run.child.steer("go on")).toEqual({ response: undefined, taken: false });
    expect(run.calls("delete-buffer")).toHaveLength(1);
    run.child.end(GRACE);
    await run.child.exited;
  });

  test("end during a run kills pi and the command it runs, and closes the pane", async () => {
    const run = launch("start", { script: { hang: true } });
    await waitFor(() => run.pi().length === 2);
    const [pi, { tool }] = run.pi();
    run.child.end(GRACE);
    expect(await run.child.exited).toMatchObject({ settled: false, stderr: "" });
    expect(running(pi.pid)).toBe(false);
    expect(running(tool)).toBe(false);
    expect(run.calls("kill-pane")).toHaveLength(1);
  });

  test("a stopped run leaves no grace timer armed once it has exited", async () => {
    const run = launch("start", { script: { hang: true } });
    await waitFor(() => run.pi().length === 2);
    recordTimers();
    run.child.end(5000);
    await run.child.exited;
    expectNoneLeft();
  });

  test("a pi that exits silently before replying fails the run with the pane's screen", async () => {
    const run = launch("x", { script: { exit: 1 } });
    expect(await run.child.exited).toMatchObject({ settled: false, stderr: "screen line one\nscreen line two" });
    expect(run.leftovers()).toEqual([]);
  });

  test("a tmux failure is the run's error, and no file is left", async () => {
    const run = launch("x", { script: { fail: { "split-window": "can't find pane: %3" } } });
    expect(await run.child.exited).toMatchObject({ settled: false, errorMessage: "can't find pane: %3" });
    expect(run.pi()).toEqual([]);
    expect(run.leftovers()).toEqual([]);
  });

  test("a split-window that fails after tmux started the pane ends the pane's pi before the run fails", async () => {
    const run = launch("x", { script: { hang: true, failAfter: { "split-window": "lost" } } });
    expect(await run.child.exited).toMatchObject({ settled: false, errorMessage: "lost" });
    expect(run.pi()).toHaveLength(2);
    const [{ pid }, { tool }] = run.pi();
    expect([running(pid), running(tool)]).toEqual([false, false]);
    expect(run.leftovers()).toEqual([]);
  });

  test("pi's pid is known before the pane is labelled, so a stop then reaches pi", async () => {
    const run = launch("start", { script: { hang: true, delay: { "set-option": 6000 } } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 2);
    const [pi] = run.pi();
    run.child.end(GRACE);
    await waitFor(() => !alive(pi.pid));
    await run.child.exited;
  }, 15_000);

  test("a signal after tmux has named the pane's process, as when the parent exits, ends the pane's pi and leaves no launch file", async () => {
    const run = launch("x", { script: { hang: true } });
    await waitFor(() => run.started.length === 1 && run.pi().length === 2);
    const [{ pid }, { tool }] = run.pi();
    run.child.signal("SIGTERM");
    // Read before anything else runs: an exiting parent runs nothing after the signal.
    expect(run.leftovers()).toEqual([]);
    await waitFor(() => !alive(pid) && !alive(tool));
    await run.child.exited;
  });

  test("an aborted turn is a run stopped in tmux", async () => {
    const run = launch("x", { script: { stopReason: "aborted" } });
    expect(await run.child.exited).toMatchObject({ settled: true, interruption: "stopped in tmux" });
  });
});

test("the first agent splits the parent's pane beside it, and a later one splits the parent's last agent pane", () => {
  expect(splitTarget("%3 \n", "%3")).toEqual({ target: "%3", beside: true });
  expect(splitTarget("%3 \n%4 %3\n%5 %9\n", "%3")).toEqual({ target: "%4", beside: false });
  expect(splitTarget("%1 \n%4 %3\n%6 %3\n", "%3")).toEqual({ target: "%6", beside: false });
});

test("a tmux session needs TMUX and a pane id in TMUX_PANE, takes the socket from TMUX, and is off on Windows", () => {
  const env = { TMUX: "/private/tmp/tmux-501/default,4242,0", TMUX_PANE: "%12" };
  expect(tmuxSession(env, "darwin")).toEqual({ cli: "tmux", socket: "/private/tmp/tmux-501/default", pane: "%12" });
  expect(tmuxSession({ ...env, TMUX: undefined }, "linux")).toBeUndefined();
  expect(tmuxSession({ ...env, TMUX_PANE: " " }, "linux")).toBeUndefined();
  expect(tmuxSession({ ...env, TMUX_PANE: "12" }, "linux")).toBeUndefined();
  expect(tmuxSession(env, "win32")).toBeUndefined();
});

test("a process its parent has not reaped is not running, as tmux can leave a pane's pi it killed", async () => {
  // sleep 30 never reaps the child that sh started before exec'ing it.
  const parent = spawn("sh", ["-c", "sleep 0 & echo $!; exec sleep 30"], { stdio: ["ignore", "pipe", "ignore"], detached: true });
  try {
    const zombie = Number((await new Promise((resolve) => parent.stdout.once("data", resolve))).toString());
    await waitFor(() => !running(zombie), 3000);
    expect(alive(zombie)).toBe(true);
    expect(running(parent.pid)).toBe(true);
  } finally {
    kill(parent.pid);
  }
  expect(running(2 ** 22 + 1)).toBe(false);
});

// The same run against a real tmux server on a private socket, when tmux is installed.
const hasTmux = spawnSync("tmux", ["-V"]).status === 0;
describe.skipIf(!hasTmux)("TmuxChild in a real tmux", () => {
  function server(root) {
    const socket = join(root, "tmux.sock");
    servers.push(socket);
    execFileSync("tmux", ["-S", socket, "-f", "/dev/null", "new-session", "-d", "-x", "200", "-y", "50", "sleep 600"]);
    const parent = execFileSync("tmux", ["-S", socket, "list-panes", "-F", "#{pane_id}"], { encoding: "utf8" }).trim();
    return { cli: "tmux", socket, pane: parent };
  }
  const panes = (session) =>
    execFileSync("tmux", ["-S", session.socket, "list-panes", "-t", session.pane, "-F", `#{pane_id}|#{${AGENT_OF}}|#{pane_title}|#{pane_width}`], { encoding: "utf8" })
      .trim()
      .split("\n")
      .map((line) => line.split("|"));

  test("two agents open side by side with the parent, titled, take a typed steer, and their panes close when they end", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "pstack-tmux-live-")));
    scratch.push(root);
    const session = server(root);
    const first = launch("start", { session, script: { awaitSteer: true }, title: "review the diff (a1111111111111111)" });
    await waitFor(() => first.started.length === 1 && first.pi().length === 1, 8000);
    const second = launch("x", { session, script: { hang: true }, title: "scout (a2222222222222222)" });
    await waitFor(() => second.started.length === 1, 8000);
    await waitFor(() => panes(session).length === 3, 8000);
    const [parent, a, b] = panes(session);
    expect(parent[1]).toBe("");
    expect([a[1], a[2]]).toEqual([session.pane, "review the diff (a1111111111111111)"]);
    expect([b[1], b[2]]).toEqual([session.pane, "scout (a2222222222222222)"]);
    // Beside the parent: the parent keeps half the width, and the two agents share the other half.
    expect(Number(parent[3])).toBeGreaterThan(90);
    expect(a[3]).toBe(b[3]);
    expect(await first.child.steer("line one\nline two")).toEqual({ response: { success: true }, taken: true });
    expect(await first.child.exited).toMatchObject({ settled: true, finalText: "steered: line one\nline two" });
    second.child.end(GRACE);
    await second.child.exited;
    await waitFor(() => panes(session).length === 1, 8000);
  }, 30_000);

  test("two agents started together still stack in one column beside the parent", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "pstack-tmux-live-")));
    scratch.push(root);
    const session = server(root);
    const runs = [launch("x", { session, script: { hang: true }, title: "one (a1111111111111111)" }), launch("x", { session, script: { hang: true }, title: "two (a2222222222222222)" })];
    await waitFor(() => runs.every((run) => run.started.length === 1), 8000);
    await waitFor(() => panes(session).filter(([, of]) => of === session.pane).length === 2, 8000);
    const [parent, a, b] = panes(session);
    // One split beside the parent, then one under it: the parent keeps half the width.
    expect(Number(parent[3])).toBeGreaterThan(90);
    expect(a[3]).toBe(b[3]);
    for (const run of runs) run.child.end(GRACE);
    await Promise.all(runs.map((run) => run.child.exited));
    await waitFor(() => panes(session).length === 1, 8000);
  }, 30_000);
});
