#!/usr/bin/env node
// Checks each seat on a sheet's `orca seats:` line before an Orca worker starts.
// A seat is `<agent> <provider>/<model> [effort]`. It passes only when it equals
// an offer, one model that Orca lists joined with the provider that serves it.
// A seat that equals no offer is refused with the offers it resembles, so the
// caller never picks a provider the sheet does not name.
//
// Usage: check-seats.mjs <sheet>       exits 1 when a seat is refused
//        check-seats.mjs --list <agent>
// Exits 2 when it cannot check. Then start no seat.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const WORD = /^[A-Za-z0-9._][A-Za-z0-9._/:-]*$/;

function fail(message) {
  console.log(`cannot check seats: ${message}`);
  process.exit(2);
}

function output(command, args) {
  const run = spawnSync(command, args, { encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "ignore"] });
  return run.stdout ?? "";
}

function json(command, args) {
  try {
    return JSON.parse(output(command, args));
  } catch {
    return undefined;
  }
}

function orca(...args) {
  const { ORCA_TERMINAL_HANDLE, ORCA_STRUCTURED_SESSION, ORCA_CLI_COMMAND } = process.env;
  if (!ORCA_TERMINAL_HANDLE && !ORCA_STRUCTURED_SESSION) fail("this session does not run in Orca");
  // On Linux a bare orca is the screen reader.
  const cli = ORCA_CLI_COMMAND || (process.platform === "darwin" ? "orca" : fail("ORCA_CLI_COMMAND is not set"));
  // Seats start on this machine's Orca, whatever ORCA_ENVIRONMENT selects.
  const reply = json(cli, [...args, "--environment", "local", "--json"]);
  return reply?.ok ? reply.result : fail(`\`orca ${args.join(" ")}\` failed`);
}

const UNKNOWN = "unknown, treat as paid";

// What serves an agent whose model IDs name no provider, from the agent's own CLI.
// An agent with no row reports nothing, so its provider is its own ID.
const SIGN_INS = {
  claude() {
    // `claude auth status` still reports claude.ai when this variable redirects requests.
    if (process.env.ANTHROPIC_BASE_URL) return { provider: "ANTHROPIC_BASE_URL", billing: UNKNOWN };
    const status = json("claude", ["auth", "status", "--json"]);
    if (!status?.loggedIn) return { provider: "signed-out", billing: UNKNOWN };
    const provider = status.apiProvider === "firstParty" ? status.authMethod : status.apiProvider;
    return { provider, billing: { "claude.ai": "subscription", api_key: "paid", api_key_helper: "paid" }[provider] ?? UNKNOWN };
  },
  antigravity() {
    // `agy usage` reports a quota only for a signed-in account, not for an API key.
    const usage = json("agy", ["usage", "--json"]);
    const groups = usage?.command?.data?.groups;
    if (!groups?.length) return { provider: /API key/i.test(usage?.error) ? "api_key" : "unverified", billing: UNKNOWN };
    const spent = groups.filter((group) => group.buckets?.some((bucket) => bucket.remaining_fraction === 0));
    return {
      provider: "antigravity",
      billing: "plan quota, then AI credits if the account allows them",
      spent: spent.flatMap((group) => group.description?.split(/:\s*|,\s*/) ?? []),
    };
  },
};

function offersOf({ agent, models }) {
  const signIn = SIGN_INS[agent]?.() ?? { provider: agent, billing: UNKNOWN };
  return models.map(({ id, label, efforts = [] }) => ({
    agent,
    id,
    name: id.includes("/") ? id : `${signIn.provider}/${id}`,
    efforts: efforts.map((effort) => effort.value),
    billing: signIn.billing,
    spent: signIn.spent?.includes(label) ?? false,
  }));
}

const describe = (offer) => `${offer.agent} ${offer.name} (billing: ${offer.billing})`;

function refusal(reason, offers, name = "") {
  const model = name.slice(name.indexOf("/") + 1);
  const matches = offers.filter((offer) => offer.name.slice(offer.name.indexOf("/") + 1).includes(model));
  return { reason: `${reason}. ${matches.length ? `Matches: ${matches.map(describe).join("; ")}` : "Nothing matches"}` };
}

function checkSeat(seat, installed) {
  const words = seat.split(/\s+/);
  if (words.length > 3 || !words.every((word) => WORD.test(word))) return { reason: "not in the form `<agent> <provider>/<model> [effort]`" };
  const [agent, name, effort] = words;
  if (!installed.has(agent)) return refusal(`\`${agent}\` is not an agent installed in Orca`, orca("agent", "models").flatMap(offersOf), name ?? agent);
  const offers = offersOf({ agent, models: orca("agent", "models", "--agent", agent).models });
  if (!name?.includes("/")) return refusal(`\`${seat}\` names no provider`, offers, name);
  const offer = offers.find((candidate) => candidate.name === name);
  if (!offer) return refusal(`\`${agent}\` does not offer \`${name}\` here`, offers, name);
  if (effort && !offer.efforts.includes(effort)) return { reason: `\`${name}\` has no effort \`${effort}\`. Efforts: ${offer.efforts.join(", ") || "none"}` };
  if (offer.spent) return { reason: `\`${agent} ${name}\` is out of quota` };
  return { offer, effort };
}

const [target, listed] = process.argv.slice(2);
if (!target || (target === "--list" && !WORD.test(listed ?? ""))) fail("usage: check-seats.mjs <sheet> | --list <agent>");

if (target === "--list") {
  for (const offer of offersOf({ agent: listed, models: orca("agent", "models", "--agent", listed).models })) {
    console.log(`${describe(offer)} efforts: ${offer.efforts.join(", ") || "none"}`);
  }
} else {
  const reader = join(dirname(fileURLToPath(import.meta.url)), "read-sheet.sh");
  const line = output("sh", [reader, target]).split("\n").findLast((text) => text.startsWith("orca seats:"));
  const seats = line?.slice("orca seats:".length).split(",").map((seat) => seat.trim()).filter(Boolean) ?? [];
  if (!seats.length) fail("the sheet has no `orca seats:` line with a seat");
  const installed = new Set(orca("agent", "installed").agents.map((agent) => agent.id));
  const signIn = SIGN_INS.claude();
  console.log(`session: Claude members run on ${signIn.provider} (billing: ${signIn.billing})`);
  seats.forEach((seat, i) => {
    const { offer, effort, reason } = checkSeat(seat, installed);
    if (offer) console.log(`ok: seat ${i + 1}, ${describe(offer)}, start with --agent ${offer.agent} --model ${offer.id}${effort ? ` --effort ${effort}` : ""}`);
    else {
      console.log(`refused: seat ${i + 1}, ${reason}`);
      process.exitCode = 1;
    }
  });
}
