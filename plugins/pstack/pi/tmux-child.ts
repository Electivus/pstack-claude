import { execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { alive, type ChildExit, signalGroup, terminateGroup } from "./child.ts";
import { sizeOf } from "./hc-child.ts";
import {
  driveTabRun,
  type LaunchFiles,
  prepareLaunchFiles,
  removeLaunchFiles,
  type SteerResult,
  stopLaunch,
  validateTabSteer,
  waitProcessExit,
  writeLaunchScript,
} from "./tab-child.ts";

const CALL_TIMEOUT_MS = 10_000;
const SCREEN_LINES = 30;
// A pane user option, set on each agent pane to the pane of the pi that started it.
export const AGENT_OF = "@pstack-agent-of";

export interface TmuxSession {
  cli: string;
  // The server's socket, from TMUX, so every call reaches the parent's server whatever the caller's environment.
  socket: string;
  pane: string;
}

// tmux exports TMUX ("<socket>,<server pid>,<session>") and TMUX_PANE into every pane it starts.
export function tmuxSession(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): TmuxSession | undefined {
  const socket = env.TMUX?.split(",")[0];
  const pane = env.TMUX_PANE?.trim();
  if (platform === "win32" || !socket || !pane || !/^%\d+$/.test(pane)) return undefined;
  return { cli: "tmux", socket, pane };
}

// The first agent splits the parent's pane in two, side by side, and each later one
// splits the last agent pane of the column, so the agents stack beside the parent.
export function splitTarget(panes: string, parent: string): { target: string; beside: boolean } {
  const agents = panes
    .split("\n")
    .map((line) => line.trim().split(" "))
    .filter(([id, of]) => id && of === parent)
    .map(([id]) => id);
  const last = agents.at(-1);
  return last ? { target: last, beside: false } : { target: parent, beside: true };
}

// tmux can leave the process of a pane it has closed unreaped, as when pi is killed
// as the pane's terminal closes, until another of its children exits. A signal 0
// still reaches that zombie, so the run would wait on it for good.
export function running(pid: number): boolean {
  if (!alive(pid)) return false;
  let stat = "";
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  } catch {}
  // The state follows the command name, which is in parentheses and may hold any character.
  const state = stat ? stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) : spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).stdout?.trim()[0];
  return state !== "Z";
}

// Agents that start together would each read the parent's panes before any of them is
// tagged, and each split the parent beside it. Finding the target, splitting, and
// tagging run one at a time per server and parent pane, so the next agent sees the last.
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

export interface TmuxOptions {
  session: TmuxSession;
  title: string;
  cwd: string;
  env: Record<string, string | undefined>;
  files: string;
  graceMs: number;
  transcript: () => string | undefined;
  onStart: (pid: number) => void;
}

export class TmuxChild {
  readonly pid = undefined;
  readonly activity = undefined;
  readonly exited: Promise<ChildExit>;
  private readonly session: TmuxSession;
  private begin!: () => void;
  private readonly begun = new Promise<void>((resolve) => {
    this.begin = resolve;
  });
  private readonly files: LaunchFiles;
  private pane?: string;
  private terminalPid?: number;
  private steers = 0;
  private sending: Promise<void> = Promise.resolve();
  private settled = false;
  private ending = false;

  constructor(command: string, args: string[], opts: TmuxOptions, prompt: string) {
    this.session = opts.session;
    // TMUX and TMUX_PANE come from the new pane, so the agent's own agents split its pane, not the parent's.
    this.files = prepareLaunchFiles(opts.files, opts.env, "TMUX", prompt);
    const from = sizeOf(opts.transcript());
    this.exited = driveTabRun({
      host: "tmux",
      created: this.open([command, ...args], opts),
      from,
      files: this.files,
      transcript: () => opts.transcript(),
      onBegin: () => this.begin(),
      getSteers: () => this.steers,
      isEnding: () => this.ending,
      onSettled: (settled) => {
        this.settled = settled;
      },
      screen: () => this.screen(),
      close: () => this.close(opts.graceMs),
      formatError: tmuxError,
      running,
    });
  }

  async steer(message: string): Promise<SteerResult> {
    const invalid = validateTabSteer(message, "tmux");
    if (invalid) return invalid;
    if (!this.settled && !this.ending) {
      // Counted before the send, so the run cannot settle while the message is on its way.
      this.steers++;
      // One message at a time: pi's editor joins two pastes made before an Enter into one message.
      const result = this.sending.then(() => this.send(message));
      this.sending = result.then(() => undefined, () => undefined);
      return result;
    }
    return { response: undefined, taken: false };
  }

  private async send(message: string): Promise<SteerResult> {
    // Pi keeps text typed into the pane before it has started in its editor, unsubmitted.
    const begun = await Promise.race([this.begun.then(() => true), this.exited.then(() => false)]);
    const pane = begun && !this.settled && !this.ending ? this.pane : undefined;
    if (pane) {
      // The text goes through a buffer read from stdin, so its length is not bound by an argument's.
      // -p pastes it bracketed, as pi asks its terminal to, so a newline in it does not submit it; -r keeps newlines as LF.
      const buffer = `pstack-${randomUUID()}`;
      try {
        await this.exec(["load-buffer", "-b", buffer, "-"], message);
        await this.exec(["paste-buffer", "-d", "-p", "-r", "-b", buffer, "-t", pane]);
        await this.exec(["send-keys", "-t", pane, "Enter"]);
        if (!this.ending) return { response: { success: true }, taken: true };
      } catch {
        await this.exec(["delete-buffer", "-b", buffer]).catch(() => undefined);
      }
    }
    this.steers--;
    return { response: undefined, taken: false };
  }

  end(graceMs: number): void {
    this.ending = true;
    this.stop(graceMs);
  }

  signal(signal: NodeJS.Signals): void {
    this.terminalPid ??= stopLaunch(this.files);
    // The caller is exiting, so the run never reaches the cleanup that removes these.
    removeLaunchFiles(this.files);
    if (this.terminalPid !== undefined) signalGroup(this.terminalPid, signal);
  }

  private async open(argv: string[], opts: TmuxOptions): Promise<number> {
    writeLaunchScript(this.files, opts.cwd, argv);
    const parent = this.session.pane;
    const { pane, processId, beside } = await oneAtATime(`${this.session.socket}\n${parent}`, async () => {
      const panes = await this.exec(["list-panes", "-t", parent, "-F", `#{pane_id} #{${AGENT_OF}}`]);
      const { target, beside } = splitTarget(panes, parent);
      // -d leaves the focus on the pane the person is in.
      const created = await this.exec([
        "split-window",
        "-d",
        beside ? "-h" : "-v",
        ...(beside ? ["-l", "50%"] : []),
        "-t",
        target,
        "-c",
        opts.cwd,
        "-P",
        "-F",
        "#{pane_id} #{pane_pid}",
        "--",
        "sh",
        this.files.script,
      ]);
      const [pane, pid] = created.trim().split(" ");
      const processId = Number.parseInt(pid, 10);
      if (!/^%\d+$/.test(pane ?? "") || !processId) throw new Error(`tmux split-window answered: ${created.trim().slice(0, 300)}`);
      // Kept as soon as each is known, so a failure from here on still closes the pane and a stop still reaches pi.
      this.pane = pane;
      this.terminalPid = processId;
      opts.onStart(processId);
      if (this.ending) this.stop(opts.graceMs);
      // The mark, the title and the even column are for the person watching; a run never fails on them.
      await this.exec(["set-option", "-p", "-t", pane, AGENT_OF, parent]).catch(() => undefined);
      return { pane, processId, beside };
    });
    await this.exec(["select-pane", "-t", pane, "-T", opts.title]).catch(() => undefined);
    if (!beside) await this.exec(["select-layout", "-E", "-t", pane]).catch(() => undefined);
    return processId;
  }

  private stop(graceMs: number): void {
    const pid = this.terminalPid;
    if (pid !== undefined) void terminateGroup(pid, () => running(pid), graceMs, this.exited);
  }

  // tmux removes a pane whose program exits, unless remain-on-exit keeps it.
  private async close(graceMs: number): Promise<void> {
    // tmux can start the pane and still fail split-window, as when it answers after the call gave up.
    this.terminalPid ??= stopLaunch(this.files);
    this.stop(graceMs);
    await waitProcessExit(() => this.terminalPid, running);
    // tmux never reuses a pane id on a server, so this cannot close another pane.
    if (this.pane !== undefined) await this.exec(["kill-pane", "-t", this.pane]).catch(() => undefined);
  }

  private screen(): Promise<string> {
    if (this.pane === undefined) return Promise.resolve("");
    return this.exec(["capture-pane", "-p", "-J", "-t", this.pane, "-S", `-${SCREEN_LINES}`]).then(
      (stdout) => stdout.trimEnd().split("\n").slice(-SCREEN_LINES).join("\n"),
      () => "",
    );
  }

  private exec(args: string[], input?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const call = execFile(this.session.cli, ["-S", this.session.socket, ...args], { timeout: CALL_TIMEOUT_MS }, (e, stdout, stderr) => {
        if (!e) return resolve(stdout);
        if ((e as { killed?: boolean }).killed) return reject(new Error(`tmux ${args[0]} did not answer within ${CALL_TIMEOUT_MS / 1000} s`));
        reject(Object.assign(e, { stderr }));
      });
      call.stdin?.on("error", () => undefined);
      call.stdin?.end(input ?? "");
    });
  }
}

function tmuxError(e: unknown): string {
  return (e as { stderr?: string }).stderr?.trim() || (e as Error).message;
}
