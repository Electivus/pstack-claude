import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// A folder an agent's pi reads messages from, for a host whose terminal can't type into
// its pane, as Windows Terminal can't. The parent writes each message as a file, and the
// pstack extension in the agent's pi submits it as the person would.
export const INBOX_ENV = "PSTACK_INBOX";
const POLL_MS = 250;
const SUFFIX = ".msg";

let sequence = 0;

// Named so a listing sorts them in the order they were posted; written whole, then renamed,
// so the reader never takes a file that is half written.
export function postToInbox(dir: string, text: string): void {
  const name = `${String(Date.now()).padStart(15, "0")}-${String(sequence++).padStart(6, "0")}-${randomUUID()}`;
  const partial = join(dir, `${name}.part`);
  writeFileSync(partial, text, { mode: 0o600 });
  renameSync(partial, join(dir, `${name}${SUFFIX}`));
}

// The messages waiting, oldest first, each removed as it is taken.
export function takeFromInbox(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(SUFFIX)).sort();
  } catch {
    return [];
  }
  const taken: string[] = [];
  for (const name of names) {
    const file = join(dir, name);
    let text: string;
    try {
      text = readFileSync(file, "utf8");
      unlinkSync(file);
    } catch {
      continue;
    }
    taken.push(text);
  }
  return taken;
}

type Sender = Pick<ExtensionAPI, "sendUserMessage">;

// While pi works, a message joins its turn as a steer, as Enter does in its editor; while idle, it starts a turn.
export function deliver(pi: Sender, ctx: Pick<ExtensionContext, "isIdle">, text: string): void {
  if (ctx.isIdle()) pi.sendUserMessage(text);
  else pi.sendUserMessage(text, { deliverAs: "steer" });
}

export function watchInbox(pi: ExtensionAPI, dir: string): void {
  let timer: ReturnType<typeof setInterval> | undefined;
  let ctx: ExtensionContext | undefined;
  const drain = () => {
    if (!ctx) return;
    for (const text of takeFromInbox(dir)) {
      try {
        deliver(pi, ctx, text);
      } catch {
        // A session replaced since the context was taken; the next session_start brings a fresh one.
      }
    }
  };
  pi.on("session_start", (_event, current) => {
    ctx = current;
    timer ??= setInterval(drain, POLL_MS);
    timer.unref?.();
  });
  pi.on("session_shutdown", () => {
    clearInterval(timer);
    timer = undefined;
    ctx = undefined;
  });
}
