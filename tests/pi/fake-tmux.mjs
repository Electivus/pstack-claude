#!/usr/bin/env node
// `split-window` runs its command as tmux does: in a session of its own, with the pane's environment and not the caller's.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.FAKE_ORCA_DIR;
const argv = process.argv.slice(2);
const script = existsSync(join(dir, "script.json")) ? JSON.parse(readFileSync(join(dir, "script.json"), "utf8")) : {};
const panesFile = join(dir, "tmux-panes.txt");
const editor = join(dir, "tmux-editor.txt");
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

if (argv[0] !== "-S") fail("no socket");
const args = argv.slice(2);
appendFileSync(join(dir, "calls.jsonl"), `${JSON.stringify(args)}\n`);
const command = args[0];
if (script.fail?.[command]) fail(script.fail[command]);
if (script.delay?.[command]) await new Promise((resolve) => setTimeout(resolve, script.delay[command]));
const stdin = () => readFileSync(0, "utf8");
const option = (name) => args[args.indexOf(name) + 1];

if (command === "list-panes") {
  console.log(existsSync(panesFile) ? readFileSync(panesFile, "utf8") : (script.panes ?? `${option("-t")} `));
} else if (command === "split-window") {
  const run = args.slice(args.indexOf("--") + 1);
  const terminal = spawn(run[0], run.slice(1), { detached: true, stdio: "ignore", env: { PATH: process.env.PATH, TMUX: `${argv[1]},1,0`, TMUX_PANE: "%7" } });
  terminal.unref();
  // tmux can start the pane and still fail split-window, as when it answers after the call gave up.
  if (script.failAfter?.[command]) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    fail(script.failAfter[command]);
  }
  console.log(`%7 ${terminal.pid}`);
} else if (command === "load-buffer") {
  writeFileSync(join(dir, `buffer-${option("-b")}`), stdin());
} else if (command === "paste-buffer") {
  // Pi's editor holds a paste until Enter submits it, so two pastes before an Enter become one message.
  const buffer = join(dir, `buffer-${option("-b")}`);
  appendFileSync(editor, readFileSync(buffer, "utf8"));
  if (args.includes("-d")) unlinkSync(buffer);
} else if (command === "send-keys" && args.at(-1) === "Enter") {
  const taken = `${editor}.${process.pid}`;
  try {
    renameSync(editor, taken);
  } catch {
    process.exit(0);
  }
  const text = readFileSync(taken, "utf8");
  unlinkSync(taken);
  if (text.trim()) appendFileSync(join(dir, "inbox.jsonl"), `${JSON.stringify(text)}\n`);
} else if (command === "capture-pane") {
  console.log("screen line one\nscreen line two\n");
} else if (!["set-option", "select-pane", "select-layout", "kill-pane", "delete-buffer"].includes(command)) {
  fail(`unknown command ${command}`);
}
