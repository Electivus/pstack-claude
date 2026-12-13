import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Type } from "typebox";
import { Value } from "typebox/value";

import { AGENTS_ENTRY, NOTICE_TYPE } from "./agent-text.ts";
import { alive, type ChildExit } from "./child.ts";
import { envScript, jsonLines, replyOf } from "./hc-child.ts";

export const SETTLE_POLL_MS = 500;
export const TAB_RUN_FLAG = "pstack-tab-run";
export const TAB_SETTLED_ENTRY = "pstack-tab-settled";
const CLOSE_POLL_MS = 200;
export const E2BIG_STEER_ERROR = "the message is longer than one command-line argument can be; put it in a file and name the file";

const messageEntry = Type.Object({
  type: Type.Literal("message"),
  id: Type.Optional(Type.String()),
  message: Type.Object({ role: Type.String(), stopReason: Type.Optional(Type.String()) }),
});
const droppedEntry = Type.Object({ type: Type.Literal("context_edit"), targetId: Type.String(), replacement: Type.Null() });
const agentEntry = Type.Object({
  type: Type.Literal("custom"),
  customType: Type.Literal(AGENTS_ENTRY),
  data: Type.Object({ agent: Type.Object({ id: Type.String() }), status: Type.String() }),
});
const noticeEntry = Type.Object({
  type: Type.Literal("custom_message"),
  customType: Type.Literal(NOTICE_TYPE),
  details: Type.Object({ triggerTurn: Type.Boolean() }),
});
const settledEntry = Type.Object({
  type: Type.Literal("custom"),
  customType: Type.Literal(TAB_SETTLED_ENTRY),
  data: Type.Object({ runId: Type.String(), aborted: Type.Boolean() }),
});

export const userMessage = (entry: unknown): boolean => Value.Check(messageEntry, entry) && entry.message.role === "user";

export function settledRun(entries: unknown[], steers: number, host = "Orca", runId?: string): Pick<ChildExit, "interruption"> | undefined {
  const last = entries.filter((entry) => Value.Check(messageEntry, entry) || (Value.Check(noticeEntry, entry) && entry.details.triggerTurn)).at(-1);
  // A final-looking reply can sit unchanged throughout agent_before_settle.
  // Only a settle after the latest turn can finish this launch.
  if (runId !== undefined) {
    const signal = entries.slice(entries.lastIndexOf(last) + 1).find((e) => Value.Check(settledEntry, e) && e.data.runId === runId);
    if (!Value.Check(settledEntry, signal)) return undefined;
    if (signal.data.aborted) return { interruption: `stopped in ${host}` };
  }
  if (!Value.Check(messageEntry, last) || last.message.role !== "assistant" || last.message.stopReason === "toolUse") return undefined;
  // Pi drops a failed reply it is about to retry with a context edit.
  if (entries.some((entry) => Value.Check(droppedEntry, entry) && entry.targetId === last.id)) return undefined;
  // Pi puts a steer still queued at an abort back in its editor, so it never arrives.
  if (last.message.stopReason === "aborted") return { interruption: `stopped in ${host}` };
  // Counted, not matched by text: a TUI may reshape pasted text.
  const users = entries.filter(userMessage).length;
  if (users < 1 + steers) return undefined;
  const agents = new Map(entries.filter((entry) => Value.Check(agentEntry, entry)).map(({ data }) => [data.agent.id, data.status]));
  return [...agents.values()].includes("running") ? undefined : { interruption: undefined };
}

export interface SteerResult {
  response: { success: boolean; error?: string } | undefined;
  taken: boolean;
}

export function validateTabSteer(message: string, host: string): SteerResult | undefined {
  if (/^\s*[!/]/.test(message)) {
    return {
      response: { success: false, error: `the message starts with ! or /, which pi's editor in the ${host} tab would run as a shell or slash command; reword it` },
      taken: false,
    };
  }
  if (!message.trim()) {
    return { response: { success: false, error: "the message is empty once pi's editor trims it, so pi would drop it" }, taken: false };
  }
  return undefined;
}

export interface LaunchFiles {
  env: string;
  prompt: string;
  script: string;
  err: string;
  pid: string;
}

export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

export function prepareLaunchFiles(base: string, env: Record<string, string | undefined>, stripPrefix: string, prompt: string): LaunchFiles {
  // The host opens the script by path whenever the tab starts, which can be after this launch failed and the agent's next one began.
  const run = `${base}.${randomUUID()}`;
  const files: LaunchFiles = { env: `${run}.env`, prompt: `${run}.prompt`, script: `${run}.sh`, err: `${run}.err`, pid: `${run}.pid` };
  writeFileSync(files.env, envScript({ ...process.env, ...env }, stripPrefix), { mode: 0o600 });
  // Pi reads an argument that starts with @ as a file, even after --, and one that starts with / as a command.
  writeFileSync(files.prompt, /^[@/]/.test(prompt) ? ` ${prompt}` : prompt, { mode: 0o600 });
  return files;
}

export function writeLaunchScript(files: LaunchFiles, cwd: string, argv: string[], runId?: string): void {
  const { env, prompt, script, err, pid } = files;
  if (runId !== undefined) argv = [...argv, `--${TAB_RUN_FLAG}`, runId];
  const launch = `echo $$ > ${shellQuote(pid)} && . ${shellQuote(env)} && rm -- ${shellQuote(env)} && p=$(cat ${shellQuote(prompt)}; printf x) && p=\${p%x} && rm -- ${shellQuote(prompt)} && cd ${shellQuote(cwd)} && exec ${argv.map(shellQuote).join(" ")} -- "$p" 2>>${shellQuote(err)}\n`;
  writeFileSync(script, launch, { mode: 0o600 });
}

export function removeLaunchFiles(files: LaunchFiles): void {
  for (const file of Object.values(files)) remove(file);
}

// Until the host names the tab's process, the pid the launch script wrote is the only handle on a pi the tab has started.
// The other files go first, so a tab that starts from here on runs nothing.
export function stopLaunch(files: LaunchFiles): number | undefined {
  const { pid, ...launch } = files;
  for (const file of Object.values(launch)) remove(file);
  const launched = readText(pid).trim();
  remove(pid);
  return groupOf(launched);
}

// The script's shell may not lead the tab's process group: on macOS Orca runs it under login, which does, and is the processId Orca reports.
function groupOf(pid: string): number | undefined {
  if (!pid) return undefined;
  try {
    return Number.parseInt(execFileSync("ps", ["-o", "pgid=", "-p", pid], { encoding: "utf8" }), 10) || undefined;
  } catch {
    return undefined;
  }
}

function remove(file: string): void {
  try {
    unlinkSync(file);
  } catch {}
}

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

export async function waitProcessExit(getPid: () => number | undefined, running: (pid: number) => boolean = alive): Promise<void> {
  for (;;) {
    const pid = getPid();
    if (pid === undefined || !running(pid)) return;
    await sleep(CLOSE_POLL_MS);
  }
}

export async function driveTabRun(opts: {
  host: string;
  runId?: string;
  created: Promise<number>;
  from: number;
  files: LaunchFiles;
  transcript: () => string | undefined;
  onBegin: () => void;
  getSteers: () => number;
  isEnding: () => boolean;
  onSettled: (settled: boolean) => void;
  screen: () => Promise<string>;
  close: () => Promise<void>;
  formatError: (e: unknown) => string;
  // Whether the terminal's process still runs, where the host needs more than a signal 0 to tell.
  running?: (pid: number) => boolean;
}): Promise<ChildExit> {
  const running = opts.running ?? alive;
  const written = () => {
    const file = opts.transcript();
    return file ? jsonLines(readFileSync(file).subarray(opts.from).toString("utf8")) : [];
  };
  try {
    const pid = await opts.created;
    let run: Pick<ChildExit, "interruption"> | undefined;
    // Pi writes a failed reply before the context edit that drops it for a retry.
    let seen = -1;
    while (!run && running(pid)) {
      await sleep(SETTLE_POLL_MS);
      if (!running(pid)) break;
      const entries = written();
      if (entries.some(userMessage)) opts.onBegin();
      const ready = settledRun(entries, opts.getSteers(), opts.host, opts.runId);
      run = ready && entries.length === seen ? ready : undefined;
      seen = ready ? entries.length : -1;
    }
    const settled = run !== undefined;
    opts.onSettled(settled);
    const entries = written();
    const stderr = settled || opts.isEnding() ? "" : readText(opts.files.err) || (await opts.screen());
    await opts.close();
    return { exitCode: null, settled, ...replyOf(entries), interruption: run?.interruption, stderr };
  } catch (e) {
    await opts.close();
    return { exitCode: null, settled: false, finalText: replyOf(written()).finalText, errorMessage: opts.formatError(e), stderr: "" };
  } finally {
    removeLaunchFiles(opts.files);
  }
}
