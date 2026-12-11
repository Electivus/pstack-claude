// Runs in a Windows Terminal pane that the pstack extension opened for an agent.
// Windows Terminal starts the pane with its own environment, not the caller's, and
// gives the caller no handle on what it started, so the caller leaves a run file and
// this launcher takes it from there: it starts the agent's pi with the caller's
// environment, writes pi's pid for the caller, and ends when pi ends. It always exits
// with 0, so Windows Terminal closes the pane, as its profiles do by default.
import { spawn } from "node:child_process";
import { openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";

const runFile = process.argv[2];
let run;
try {
  run = JSON.parse(readFileSync(runFile, "utf8"));
  // A run file that is gone was stopped before the pane started, so the pane runs nothing.
  unlinkSync(runFile);
} catch {
  process.exit(0);
}

// The pane's own WT_SESSION and WT_PROFILE_ID name this pane, so the agent's own agents open beside it.
const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith("WT_")));
let err = "ignore";
try {
  err = openSync(run.err, "a");
} catch {}
let child;
try {
  child = spawn(run.argv[0], run.argv.slice(1), {
    cwd: run.cwd,
    env: { ...run.env, ...own },
    stdio: ["inherit", "inherit", err],
    // On Windows a detached child gets a console of its own; elsewhere, as in tests, its own group lets a stop reach what it runs.
    detached: process.platform !== "win32",
    windowsHide: false,
  });
} catch (e) {
  try {
    writeFileSync(run.err, `${e?.message ?? e}\n`, { flag: "a" });
  } catch {}
  process.exit(0);
}
child.on("error", (e) => {
  try {
    writeFileSync(run.err, `${e?.message ?? e}\n`, { flag: "a" });
  } catch {}
  process.exit(0);
});
// Written whole, then renamed, so the caller never reads half a pid.
if (child.pid) {
  writeFileSync(`${run.pid}.part`, String(child.pid));
  renameSync(`${run.pid}.part`, run.pid);
}
child.on("exit", () => process.exit(0));
// The pane's console sends Ctrl+C to every process on it; pi handles its own.
process.on("SIGINT", () => undefined);
