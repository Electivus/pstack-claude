// An interactive pi in a Windows Terminal pane: it takes its prompt and messages from
// the inbox through the pstack extension's own code, and writes its session file.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { deliver, takeFromInbox } from "../../plugins/pstack/pi/inbox.ts";

const dir = process.env.FAKE_ORCA_DIR;
const argv = process.argv.slice(2);
const flag = (name) => argv[argv.indexOf(name) + 1];
const script = existsSync(join(dir, "script.json")) ? JSON.parse(readFileSync(join(dir, "script.json"), "utf8")) : {};
const log = (record) => appendFileSync(join(dir, "pi.jsonl"), `${JSON.stringify({ pid: process.pid, ...record })}\n`);
const session = join(flag("--session-dir"), `2026-01-01T00-00-00-000Z_${flag("--session-id")}.jsonl`);
const append = (entry) => appendFileSync(session, `${JSON.stringify(entry)}\n`);
const write = (role, text, extra) => append({ type: "message", message: { role, content: [{ type: "text", text }], ...extra } });

log({ argv, cwd: process.cwd(), env: { PSTACK_PROBE: process.env.PSTACK_PROBE, WT_SESSION: process.env.WT_SESSION, inbox: Boolean(process.env.PSTACK_INBOX) } });
if (script.exit !== undefined) {
  process.stderr.write(script.stderr ?? "");
  process.exit(script.exit);
}

let idle = true;
const received = [];
const pi = { sendUserMessage: (text, options) => received.push({ text, deliverAs: options?.deliverAs }) };
const take = async (count) => {
  while (received.length < count) {
    for (const text of takeFromInbox(process.env.PSTACK_INBOX)) deliver(pi, { isIdle: () => idle }, text);
    await sleep(20);
  }
};

await take(1);
idle = false;
const prompt = received[0].text;
write("user", prompt);
if (script.hang) {
  write("assistant", "working", { stopReason: "toolUse" });
  log({ tool: spawn("sleep", ["30"], { stdio: "ignore" }).pid });
} else if (script.steers) {
  await take(1 + script.steers);
  for (const { text } of received.slice(1)) write("user", text);
  write("assistant", `steered: ${received.slice(1).map(({ text }) => text).join(" | ")}`, { stopReason: "stop" });
} else {
  write("assistant", `reply to ${prompt}`, { stopReason: script.stopReason ?? "stop" });
}
log({ received });
idle = true;
setInterval(() => {}, 1000);
