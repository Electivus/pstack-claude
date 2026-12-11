import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, win32 } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { alive, type ChildExit, signalGroup, terminateGroup } from "./child.ts";
import { sizeOf } from "./hc-child.ts";
import { askToStop, INBOX_ENV, postToInbox } from "./inbox.ts";
import { driveTabRun, type LaunchFiles, removeLaunchFiles, type SteerResult, waitProcessExit } from "./tab-child.ts";

const CALL_TIMEOUT_MS = 15_000;
const START_TIMEOUT_MS = 30_000;
const START_POLL_MS = 100;

export interface WtSession {
  cli: string;
  // WT_SESSION, the parent's pane, so the agents a session starts are counted per pane.
  parent: string;
  // The runtime pi runs on, which also runs the launcher in the new pane.
  runtime: string;
  launcher: string;
}

// Windows Terminal exports WT_SESSION into every pane it starts. Its panes are opened
// by wt.exe, which only Windows has, and the launcher needs node or bun to run on.
export function wtSession(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, execPath = process.execPath): WtSession | undefined {
  const parent = env.WT_SESSION?.trim();
  if (platform !== "win32" || !parent || !/^(node|bun)(\.exe)?$/i.test(win32.basename(execPath))) return undefined;
  return { cli: "wt.exe", parent, runtime: execPath, launcher: join(dirname(fileURLToPath(import.meta.url)), "wt-launch.mjs") };
}

// wt.exe reads a ; anywhere in its command line as the start of its next command, unless it is escaped.
export const wtText = (text: string): string => text.replaceAll(";", "\\;");

// The first agent splits the parent's pane in two, side by side. A later one moves to the
// column beside it and splits the pane there, so the agents stack beside the parent. Each
// command ends by moving the focus back left, to the parent's pane. Windows Terminal names
// no pane to a caller, so it works on the window's focused pane, as the person left it.
export function splitArgs(o: { stack: boolean; title: string; cwd: string; runtime: string; launcher: string; run: string }): string[] {
  const pane = ["--title", wtText(o.title.replace(/\s+/g, " ")), "--suppressApplicationTitle", "-d", wtText(o.cwd), wtText(o.runtime), wtText(o.launcher), wtText(o.run)];
  const split = o.stack ? ["move-focus", "right", ";", "split-pane", "-H", ...pane] : ["split-pane", "-V", "-s", "0.5", ...pane];
  return ["-w", "0", ...split, ";", "move-focus", "left"];
}

// pi is asked to shut down first, so it stops the agents it started, whose panes are outside
// its process tree. Only a pi still running after the grace period is ended with its tree.
async function stopTree(pid: number, inbox: string, graceMs: number, exited: Promise<unknown>): Promise<void> {
  try {
    askToStop(inbox);
  } catch {}
  const ended = await Promise.race([exited.then(() => true), sleep(graceMs).then(() => false)]);
  if (!ended && alive(pid)) execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { timeout: CALL_TIMEOUT_MS }, () => undefined);
}

// Agents that start together would each see no agent beside the parent and each split it.
// Opening, and waiting for the pane's pi, run one at a time per parent pane.
const opening = new Map<string, Promise<void>>();
function oneAtATime<T>(key: string, step: () => Promise<T>): Promise<T> {
  const result = (opening.get(key) ?? Promise.resolve()).then(step);
  const done = result.then(
    () => undefined,
    () => undefined,
  );
  opening.set(key, done);
  void done.then(() => {
    if (opening.get(key) === done) opening.delete(key);
  });
  return result;
}
// The agents of each parent pane whose panes are open, so a new one knows to stack.
const open = new Map<string, number>();

export interface WtOptions {
  session: WtSession;
  title: string;
  cwd: string;
  env: Record<string, string | undefined>;
  files: string;
  graceMs: number;
  transcript: () => string | undefined;
  onStart: (pid: number) => void;
  // How long the pane's pi may take to start before the run fails.
  startTimeoutMs?: number;
}

export class WtChild {
  readonly pid = undefined;
  readonly activity = undefined;
  readonly exited: Promise<ChildExit>;
  private readonly session: WtSession;
  private begin!: () => void;
  private readonly begun = new Promise<void>((resolve) => {
    this.begin = resolve;
  });
  // The launch's files: env is the run file the launcher takes, and prompt and script are unused.
  private readonly files: LaunchFiles;
  private readonly inbox: string;
  private terminalPid?: number;
  private counted = false;
  private steers = 0;
  private settled = false;
  private ending = false;

  constructor(command: string, args: string[], opts: WtOptions, prompt: string) {
    this.session = opts.session;
    const run = `${opts.files}.${randomUUID()}`;
    this.files = { env: `${run}.json`, prompt: `${run}.prompt`, script: `${run}.script`, err: `${run}.err`, pid: `${run}.pid` };
    this.inbox = `${run}.inbox`;
    mkdirSync(this.inbox, { recursive: true });
    // The prompt is the first message in the inbox, not an argument: Windows caps a command line at 32,767 characters.
    postToInbox(this.inbox, prompt);
    // WT_SESSION and the rest come from the new pane, so the agent's own agents open beside its pane, not the parent's.
    const env = Object.fromEntries(Object.entries({ ...process.env, ...opts.env }).filter(([name, value]) => value !== undefined && !name.startsWith("WT_")));
    writeFileSync(this.files.env, JSON.stringify({ argv: [command, ...args], cwd: opts.cwd, env: { ...env, [INBOX_ENV]: this.inbox }, pid: this.files.pid, err: this.files.err }), { mode: 0o600 });
    const from = sizeOf(opts.transcript());
    this.exited = driveTabRun({
      host: "Windows Terminal",
      created: this.open(opts),
      from,
      files: this.files,
      transcript: () => opts.transcript(),
      onBegin: () => this.begin(),
      getSteers: () => this.steers,
      isEnding: () => this.ending,
      onSettled: (settled) => {
        this.settled = settled;
      },
      // Windows Terminal cannot read back a pane's screen.
      screen: () => Promise.resolve(""),
      close: () => this.close(opts.graceMs),
      formatError: wtError,
    });
  }

  async steer(message: string): Promise<SteerResult> {
    if (!message.trim()) return { response: { success: false, error: "the message is empty once trimmed, so pi would drop it" }, taken: false };
    if (this.settled || this.ending) return { response: undefined, taken: false };
    // Counted before the send, so the run cannot settle while the message is on its way.
    this.steers++;
    // The prompt goes first: until pi has taken it, a steer could reach pi ahead of it.
    const begun = await Promise.race([this.begun.then(() => true), this.exited.then(() => false)]);
    if (begun && !this.settled && !this.ending) {
      try {
        postToInbox(this.inbox, message);
        return { response: { success: true }, taken: true };
      } catch {}
    }
    this.steers--;
    return { response: undefined, taken: false };
  }

  end(graceMs: number): void {
    this.ending = true;
    this.stop(graceMs);
  }

  signal(signal: NodeJS.Signals): void {
    this.terminalPid ??= this.takeBack();
    // The caller is exiting, so the run never reaches the cleanup that removes these.
    removeLaunchFiles(this.files);
    const pid = this.terminalPid;
    if (pid === undefined || process.platform !== "win32") rmSync(this.inbox, { recursive: true, force: true });
    if (pid === undefined) return;
    // The caller cannot wait, so pi is asked to shut down, as SIGTERM asks elsewhere, and removes the inbox itself.
    if (process.platform === "win32") {
      try {
        askToStop(this.inbox);
      } catch {}
    } else signalGroup(pid, signal);
  }

  private open(opts: WtOptions): Promise<number> {
    const key = this.session.parent;
    return oneAtATime(key, async () => {
      const stack = (open.get(key) ?? 0) > 0;
      await this.exec(splitArgs({ stack, title: opts.title, cwd: opts.cwd, runtime: this.session.runtime, launcher: this.session.launcher, run: this.files.env }));
      // wt.exe answers once it has passed the command on, before the pane runs anything.
      const pid = await this.started(opts.startTimeoutMs ?? START_TIMEOUT_MS);
      this.terminalPid = pid;
      opts.onStart(pid);
      open.set(key, (open.get(key) ?? 0) + 1);
      this.counted = true;
      if (this.ending) this.stop(opts.graceMs);
      return pid;
    });
  }

  private async started(timeoutMs: number): Promise<number> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const pid = readPid(this.files.pid);
      if (pid !== undefined) return pid;
      const failed = readText(this.files.err).trim();
      if (failed && !existsSync(this.files.env)) throw new Error(`the agent's pi did not start in its Windows Terminal pane: ${failed.slice(0, 500)}`);
      if (Date.now() > deadline) {
        // A pane that starts later runs nothing once its run file is gone.
        const late = this.takeBack();
        if (late !== undefined) return late;
        throw new Error(`Windows Terminal did not start the agent's pane within ${timeoutMs / 1000} s`);
      }
      await sleep(START_POLL_MS);
    }
  }

  // Takes the run file back so a pane that has not started runs nothing, and returns the pid of a pi one has started.
  private takeBack(): number | undefined {
    remove(this.files.env);
    return readPid(this.files.pid);
  }

  private stop(graceMs: number): void {
    const pid = this.terminalPid;
    if (pid === undefined || !alive(pid)) return;
    if (process.platform === "win32") void stopTree(pid, this.inbox, graceMs, this.exited);
    else void terminateGroup(pid, () => alive(pid), graceMs, this.exited);
  }

  // The launcher ends when pi does, and Windows Terminal then closes the pane.
  private async close(graceMs: number): Promise<void> {
    this.terminalPid ??= this.takeBack();
    this.stop(graceMs);
    await waitProcessExit(() => this.terminalPid);
    rmSync(this.inbox, { recursive: true, force: true });
    if (this.counted) {
      this.counted = false;
      const left = (open.get(this.session.parent) ?? 1) - 1;
      if (left > 0) open.set(this.session.parent, left);
      else open.delete(this.session.parent);
    }
  }

  private exec(args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile(this.session.cli, args, { timeout: CALL_TIMEOUT_MS, windowsHide: true }, (e, stdout, stderr) => {
        if (!e) return resolve(stdout);
        if ((e as { killed?: boolean }).killed) return reject(new Error(`wt.exe did not answer within ${CALL_TIMEOUT_MS / 1000} s`));
        reject(Object.assign(e, { stderr }));
      });
    });
  }
}

function readPid(file: string): number | undefined {
  const pid = Number.parseInt(readText(file).trim(), 10);
  return pid > 0 ? pid : undefined;
}

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function remove(file: string): void {
  try {
    unlinkSync(file);
  } catch {}
}

function wtError(e: unknown): string {
  return (e as { stderr?: string }).stderr?.trim() || (e as Error).message;
}
