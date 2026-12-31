#!/usr/bin/env node
// Decides whether an Orca CLI command may start an agent. hooks/orca-cli/orca runs
// this before the real CLI, with the arguments the CLI would get. Exits 0 when
// the command starts no new agent, or one that check-seats.mjs confirms. Exits 1
// with the reason when it does not, or when it cannot check.
//
// This catches honest mistakes. It is no barrier to an agent that avoids it.
//
// Usage: orca-start.mjs <sheet> <orca arguments>
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The commands that name an agent to start, the flags that name it, and the
// flags that place it on another machine.
const STARTS = {
  "orchestration worker-start": { agent: ["agent"], elsewhere: ["on"] },
  "agent launch": { agent: ["agent"], elsewhere: [] },
  "worktree create": { agent: ["agent"], elsewhere: ["host"] },
  "automations create": { agent: ["agent", "provider"], elsewhere: ["host"] },
  "automations watch-pr": { agent: ["agent"], elsewhere: [] },
  "automations edit": { agent: ["agent", "provider"], elsewhere: ["host"] },
};
// The flags of those commands that take no value. Any other takes the next word.
const SWITCHES = [
  ...["json", "help", "full", "keep-open", "focus", "activate", "run-hooks", "no-parent"],
  ...["once", "enabled", "disabled", "reuse-session", "fresh-session"],
];
// Within the two minutes that Claude Code gives a Bash command by default.
const SECONDS = Number(process.env.PSTACK_ORCA_CHECK_SECONDS) || 60;

function parse(args) {
  const words = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--") {
      words.push(...args.slice(i + 1));
      break;
    }
    const [, name, value] = args[i].match(/^--([^=]*)(?:=([^]*))?$/) ?? [];
    if (args[i] === "-h") flags.help = true;
    else if (name === undefined) words.push(args[i]);
    else if (value !== undefined) flags[name] = value;
    else if (SWITCHES.includes(name) || (args[i + 1] ?? "--").startsWith("--")) flags[name] = true;
    else flags[name] = args[++i];
  }
  return { command: words.slice(0, 2).join(" "), flags };
}

const [sheet, ...args] = process.argv.slice(2);
const { command, flags } = parse(args);

function refuse(reason) {
  const message = `pstack started nothing. ${reason}`;
  if (flags.json) console.log(JSON.stringify({ ok: false, error: { code: "provider_unconfirmed", message } }));
  console.error(`error: provider_unconfirmed: ${message}`);
  process.exit(1);
}

const unchecked = (why) => refuse(`It could not check who serves this worker: ${why}. Tell the user, or run the same command again once the check can run.`);

// The agent, model, and effort of the Dispatch that a retry repeats.
function retried(dispatch) {
  const run = spawnSync(process.env.ORCA_CLI_COMMAND, ["orchestration", "worker-show", "--dispatch", dispatch, "--full", "--environment", "local", "--json"], { encoding: "utf8", timeout: 20000 });
  try {
    const { agent, launch } = JSON.parse(run.stdout).result.worker.startOptions;
    return { agent, ...launch?.requested };
  } catch {
    return unchecked(`Orca did not say what \`${dispatch}\` ran, so name the agent and the model with --agent and --model`);
  }
}

function startOf({ agent: names, elsewhere }) {
  const text = (name) => (typeof flags[name] === "string" ? flags[name] : "");
  // An automation for a project takes its model and effort inside this flag.
  const option = (name) => text(name) || text("extra-agent-args").match(new RegExp(`--${name}[= ]+["']?([^\\s"']+)`))?.[1] || "";
  const start = { agent: names.map(text).find(Boolean), model: option("model"), effort: option("effort") };
  if (text("retry-of") && !(start.agent && (start.model || start.effort))) {
    const prior = retried(text("retry-of"));
    start.agent ??= prior.agent;
    // Orca carries the model and the effort over together, and only to the same agent.
    if (start.agent === prior.agent && !start.model && !start.effort) Object.assign(start, { model: prior.model, effort: prior.effort });
  }
  const { ORCA_ENVIRONMENT, ORCA_PAIRING_CODE } = process.env;
  const server = text("environment") || text("pairing-code") || ORCA_ENVIRONMENT || ORCA_PAIRING_CODE || "local";
  return { ...start, remote: [server, ...elsewhere.map(text)].some((place) => place && place !== "local") };
}

// Orca itself refuses a start that names no agent, and --terminal gives the task
// to an agent that already runs.
if (!Object.hasOwn(STARTS, command) || flags.help || (command === "orchestration worker-start" && flags.terminal)) process.exit(0);
const { agent, model, effort, remote } = startOf(STARTS[command]);
// `--agent bot` gives an automation back to its bot's own agent.
if (!agent || (command === "automations edit" && agent === "bot")) process.exit(0);
if (remote) refuse("This worker would run on another machine, and the check reads only this machine's sign-ins. Ask the user to start it.");

const checker = join(dirname(fileURLToPath(import.meta.url)), "check-seats.mjs");
const run = spawnSync(process.execPath, [checker, sheet, "--start", agent, model || "", effort || ""], { encoding: "utf8", timeout: SECONDS * 1000 });
const answer = run.stdout?.trim();
if (run.status === 0) process.exit(0);
if (run.status === 1 && answer.startsWith("refused: ")) refuse(`${answer.slice("refused: ".length)}. Report this to the user. Do not pick another provider, model, or agent yourself.`);
unchecked(run.error?.code === "ETIMEDOUT" ? `the check took more than ${SECONDS} seconds` : answer.replace(/^cannot check seats: /, "") || "the check failed");
