import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { sessionFile } from "../../plugins/pstack/pi/agents.ts";
import { askedToStop, askToStop, deliver, postToInbox, takeFromInbox, watchInbox } from "../../plugins/pstack/pi/inbox.ts";
import { splitArgs, WtChild, wtSession, wtText } from "../../plugins/pstack/pi/wt-child.ts";
import { alive, readEntries, waitFor } from "./harness.mjs";

const FAKE_WT = fileURLToPath(new URL("./fake-wt.mjs", import.meta.url));
const FAKE_PI = fileURLToPath(new URL("./fake-wt-pi.mjs", import.meta.url));
const LAUNCHER = fileURLToPath(new URL("../../plugins/pstack/pi/wt-launch.mjs", import.meta.url));
const GRACE = 300;

const scratch = [];
const children = [];
afterEach(() => {
  for (const child of children.splice(0)) child.signal("SIGKILL");
  for (const dir of scratch.splice(0)) {
    for (const { pid, tool } of logged(dir, "pi.jsonl")) for (const p of [pid, tool]) if (p) kill(p);
    rmSync(dir, { recursive: true, force: true });
  }
  delete process.env.FAKE_ORCA_DIR;
});

const kill = (pid) => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {}
  try {
    process.kill(pid, "SIGKILL");
  } catch {}
};
const logged = (dir, name) => (existsSync(join(dir, name)) ? readEntries(join(dir, name)) : []);

function scratchRoot(script = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pstack wt;")));
  scratch.push(root);
  writeFileSync(join(root, "script.json"), JSON.stringify(script));
  process.env.FAKE_ORCA_DIR = root;
  return root;
}

function launch(prompt, { root = scratchRoot(), env = {}, title = "a title (a0123456789abcdef)", startTimeoutMs, name = "a1" } = {}) {
  const cwd = join(root, `work ${name}`);
  const identity = { sessionDir: join(root, `agents-${name}`), sessionId: randomUUID() };
  mkdirSync(cwd);
  mkdirSync(identity.sessionDir);
  const started = [];
  const child = new WtChild(
    process.execPath,
    [FAKE_PI, "--session-id", identity.sessionId, "--session-dir", identity.sessionDir],
    {
      session: { cli: FAKE_WT, parent: "parent-pane", runtime: process.execPath, launcher: LAUNCHER },
      title,
      cwd,
      env: { FAKE_ORCA_DIR: root, ...env },
      files: join(identity.sessionDir, name),
      graceMs: GRACE,
      transcript: () => sessionFile(identity),
      onStart: (pid) => started.push(pid),
      startTimeoutMs,
    },
    prompt,
  );
  children.push(child);
  const calls = () => logged(root, "calls.jsonl");
  const leftovers = () => readdirSync(identity.sessionDir).filter((file) => file.startsWith(`${name}.`));
  return { child, root, cwd, started, calls, leftovers, pi: () => logged(root, "pi.jsonl") };
}

describe("WtChild", () => {
  test("a run splits the parent's pane, hands pi its prompt through the inbox, settles on the reply, and ends pi", async () => {
    const run = launch("count the files; then stop", { env: { PSTACK_PROBE: "it's %USERPROFILE%", WT_SESSION: "parent-pane" } });
    const exit = await run.child.exited;
    expect(exit).toEqual({ exitCode: null, settled: true, finalText: "reply to count the files; then stop", errorMessage: "", interruption: undefined, stderr: "" });
    const [call] = run.calls();
    const runFile = call.at(-4);
    expect(runFile).toMatch(/a1\.[0-9a-f-]{36}\.json$/);
    expect(call).toEqual([
      "-w", "0", "split-pane", "-V", "-s", "0.5",
      "--title", "a title (a0123456789abcdef)", "--suppressApplicationTitle",
      "-d", wtText(run.cwd), wtText(process.execPath), wtText(LAUNCHER), runFile,
      ";", "move-focus", "left",
    ]);
    const [started] = run.pi();
    // The prompt is not an argument, the caller's environment reaches pi, and WT_SESSION is the new pane's.
    expect(started.argv.some((arg) => arg.includes("count the files"))).toBe(false);
    expect(started.cwd).toBe(run.cwd);
    expect(started.env).toEqual({ PSTACK_PROBE: "it's %USERPROFILE%", WT_SESSION: "pane-of-the-agent", inbox: true });
    expect(run.started).toEqual([started.pid]);
    await waitFor(() => !alive(started.pid));
    expect(run.leftovers()).toEqual([]);
  });

  test("a later agent moves to the column beside the parent and stacks there, while the first is still open", async () => {
    const root = scratchRoot({ hang: true });
    const first = launch("first", { root, name: "a1" });
    await waitFor(() => first.started.length === 1);
    const second = launch("second", { root, name: "a2" });
    await waitFor(() => second.started.length === 1);
    const [, call] = first.calls();
    expect(call.slice(0, 7)).toEqual(["-w", "0", "move-focus", "right", ";", "split-pane", "-H"]);
    expect(call.slice(-3)).toEqual([";", "move-focus", "left"]);
    first.child.end(GRACE);
    second.child.end(GRACE);
    await Promise.all([first.child.exited, second.child.exited]);
    // With both closed, the next agent splits beside the parent again.
    writeFileSync(join(root, "script.json"), "{}");
    const third = launch("third", { root, name: "a3" });
    await third.child.exited;
    expect(third.calls().at(-1).slice(0, 4)).toEqual(["-w", "0", "split-pane", "-V"]);
  });

  test("a steer reaches pi through the inbox as a steer while it works, and the run settles only once its turn is in", async () => {
    const run = launch("start", { root: scratchRoot({ steers: 1 }) });
    await waitFor(() => run.pi().length > 0);
    expect(await run.child.steer("also check the tests")).toEqual({ response: { success: true }, taken: true });
    const exit = await run.child.exited;
    expect(exit.finalText).toBe("steered: also check the tests");
    expect(run.pi().find((entry) => entry.received).received).toEqual([
      { text: "start", deliverAs: undefined },
      { text: "also check the tests", deliverAs: "steer" },
    ]);
  });

  test("an empty steer is refused, and a steer after the run settled is not taken", async () => {
    const run = launch("count");
    expect(await run.child.steer("  \n")).toEqual({ response: { success: false, error: "the message is empty once trimmed, so pi would drop it" }, taken: false });
    await run.child.exited;
    expect(await run.child.steer("too late")).toEqual({ response: undefined, taken: false });
  });

  test("end during a run ends pi and the command it runs, and leaves no file", async () => {
    const run = launch("work", { root: scratchRoot({ hang: true }) });
    await waitFor(() => run.pi().some((entry) => entry.tool));
    const { pid } = run.pi()[0];
    const { tool } = run.pi().find((entry) => entry.tool);
    run.child.end(GRACE);
    const exit = await run.child.exited;
    expect(exit.settled).toBe(false);
    await waitFor(() => !alive(pid) && !alive(tool));
    expect(run.leftovers()).toEqual([]);
  });

  test("a wt.exe failure is the run's error, and no file is left", async () => {
    const run = launch("count", { root: scratchRoot({ wtFail: "0x80070002 The system cannot find the file specified." }) });
    const exit = await run.child.exited;
    expect(exit.settled).toBe(false);
    expect(exit.errorMessage).toBe("0x80070002 The system cannot find the file specified.");
    expect(run.leftovers()).toEqual([]);
  });

  test("a pane that never starts fails the run, and its run file is taken back so a late pane runs nothing", async () => {
    const run = launch("count", { root: scratchRoot({ noPane: true }), startTimeoutMs: 400 });
    const exit = await run.child.exited;
    expect(exit.errorMessage).toBe("Windows Terminal did not start the agent's pane within 0.4 s");
    expect(run.leftovers()).toEqual([]);
  });

  test("a pi that exits before replying fails the run with what it wrote to stderr", async () => {
    const run = launch("count", { root: scratchRoot({ exit: 3, stderr: "No API key for the model\n" }) });
    const exit = await run.child.exited;
    expect(exit.settled).toBe(false);
    expect(exit.stderr).toBe("No API key for the model\n");
  });
});

test("a Windows Terminal session needs Windows, WT_SESSION, and pi running on node or bun", () => {
  const node = "C:\\Program Files\\nodejs\\node.exe";
  expect(wtSession({ WT_SESSION: "abc" }, "win32", node)).toMatchObject({ cli: "wt.exe", parent: "abc", runtime: node });
  expect(wtSession({ WT_SESSION: "abc" }, "win32", "C:\\Users\\me\\bun.EXE")?.runtime).toBe("C:\\Users\\me\\bun.EXE");
  expect(wtSession({ WT_SESSION: "abc" }, "win32", "C:\\tools\\pi.exe")).toBeUndefined();
  expect(wtSession({ WT_SESSION: "abc" }, "linux", node)).toBeUndefined();
  expect(wtSession({}, "win32", node)).toBeUndefined();
  expect(wtSession({ WT_SESSION: "abc" }, "win32", node)?.launcher).toBe(LAUNCHER);
});

test("a ; in a title, a folder or a path is escaped, since wt.exe starts its next command at one", () => {
  const args = splitArgs({ stack: false, title: "fix a;b\nnow", cwd: "C:\\a;b", runtime: "C:\\node.exe", launcher: "C:\\l.mjs", run: "C:\\r;1.json" });
  expect(args).toEqual(["-w", "0", "split-pane", "-V", "-s", "0.5", "--title", "fix a\\;b now", "--suppressApplicationTitle", "-d", "C:\\a\\;b", "C:\\node.exe", "C:\\l.mjs", "C:\\r\\;1.json", ";", "move-focus", "left"]);
});

describe("inbox", () => {
  const dir = () => {
    const d = mkdtempSync(join(tmpdir(), "pstack-inbox-"));
    scratch.push(d);
    return d;
  };

  test("messages come out in the order they went in, once each, and a half-written one is not taken", () => {
    const d = dir();
    for (let i = 0; i < 12; i++) postToInbox(d, `message ${i}`);
    writeFileSync(join(d, "000-partial.part"), "half");
    expect(takeFromInbox(d)).toEqual(Array.from({ length: 12 }, (_, i) => `message ${i}`));
    expect(takeFromInbox(d)).toEqual([]);
    expect(takeFromInbox(join(d, "missing"))).toEqual([]);
  });

  test("an idle pi starts a turn with the message, and a working one takes it as a steer", () => {
    const sent = [];
    const pi = { sendUserMessage: (text, options) => sent.push([text, options]) };
    deliver(pi, { isIdle: () => true }, "go");
    deliver(pi, { isIdle: () => false }, "also this");
    expect(sent).toEqual([["go", undefined], ["also this", { deliverAs: "steer" }]]);
  });

  test("the watcher delivers what arrives once a session has started, and stops at shutdown", async () => {
    const d = dir();
    const handlers = {};
    const sent = [];
    const pi = { on: (event, handler) => (handlers[event] = handler), sendUserMessage: (text) => sent.push(text) };
    watchInbox(pi, d);
    postToInbox(d, "first");
    handlers.session_start({}, { isIdle: () => true });
    await waitFor(() => sent.length === 1);
    expect(sent).toEqual(["first"]);
    handlers.session_shutdown();
    postToInbox(d, "after shutdown");
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(sent).toEqual(["first"]);
  });

  test("asked to stop, the watcher shuts pi down once, so pstack stops the agents that pi started, and removes the inbox", async () => {
    const d = dir();
    const handlers = {};
    let shutdowns = 0;
    const pi = { on: (event, handler) => (handlers[event] = handler), sendUserMessage: () => undefined };
    watchInbox(pi, d);
    askToStop(d);
    expect(askedToStop(d)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 400));
    // No session yet, so nothing to shut down.
    expect(shutdowns).toBe(0);
    handlers.session_start({}, { isIdle: () => true, shutdown: () => shutdowns++ });
    await waitFor(() => shutdowns === 1);
    expect(existsSync(d)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(shutdowns).toBe(1);
    handlers.session_shutdown();
  });
});
