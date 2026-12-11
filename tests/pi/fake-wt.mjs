#!/usr/bin/env node
// Runs `split-pane` as Windows Terminal does: the pane's program starts in the terminal's
// environment, not the caller's, and wt.exe answers before it runs anything.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.FAKE_ORCA_DIR;
const argv = process.argv.slice(2);
const script = existsSync(join(dir, "script.json")) ? JSON.parse(readFileSync(join(dir, "script.json"), "utf8")) : {};
appendFileSync(join(dir, "calls.jsonl"), `${JSON.stringify(argv)}\n`);
if (script.wtFail) {
  console.error(script.wtFail);
  process.exit(1);
}

// wt.exe splits its command line into commands at each ; that is not escaped.
const commands = [[]];
for (const arg of argv) {
  if (arg === ";") commands.push([]);
  else commands.at(-1).push(arg);
}
const withValue = new Set(["-w", "--window", "-s", "--size", "-d", "--startingDirectory", "--title", "-p", "--profile"]);
for (const command of commands) {
  const name = command.find((arg, i) => !arg.startsWith("-") && !withValue.has(command[i - 1]));
  if (name !== "split-pane" || script.noPane) continue;
  const rest = command.slice(command.indexOf(name) + 1);
  let i = 0;
  const opts = {};
  while (i < rest.length && rest[i].startsWith("-")) {
    if (withValue.has(rest[i])) {
      opts[rest[i]] = rest[i + 1];
      i += 2;
    } else i += 1;
  }
  const program = rest.slice(i).map((arg) => arg.replaceAll("\\;", ";"));
  const pane = spawn(program[0], program.slice(1), {
    cwd: opts["-d"]?.replaceAll("\\;", ";"),
    detached: true,
    stdio: "ignore",
    env: { PATH: process.env.PATH, WT_SESSION: "pane-of-the-agent" },
  });
  pane.unref();
}
