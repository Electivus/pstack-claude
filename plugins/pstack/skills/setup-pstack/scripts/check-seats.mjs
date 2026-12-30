#!/usr/bin/env node
// Checks each seat on a sheet's `t3 seats:` line in T3 Code, or on its
// `orca seats:` line in Orca, before the seat's agent starts. A seat is
// `<agent> <provider>/<model> [effort]`, and T3 Code's agents are its provider
// instances. A seat passes only when it equals an offer, one model that the host
// lists joined with the provider that serves it. A seat that equals no offer is
// refused with the offers it resembles, so the caller never picks a provider the
// sheet does not name.
//
// Usage: check-seats.mjs <sheet>       exits 1 when a seat is refused
//        check-seats.mjs --list [agent]
//        check-seats.mjs <sheet> --start <agent> [model] [effort]
// The last form is for orca-start.mjs, which guards any worker start in Orca. It
// exits 1 unless a plan covers the start or the sheet names it.
// Exits 2 when it cannot check. Then start nothing.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const WORD = /^[A-Za-z0-9._][A-Za-z0-9._/:@[\]-]*$/;

function fail(message) {
  console.log(`cannot check seats: ${message}`);
  process.exit(2);
}

function output(command, args, env = process.env) {
  const run = spawnSync(command, args, { env, encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "ignore"] });
  return run.stdout ?? "";
}

function json(command, args, env) {
  try {
    return JSON.parse(output(command, args, env));
  } catch {
    return undefined;
  }
}

function orca(...args) {
  const { ORCA_CLI_COMMAND } = process.env;
  // On Linux a bare orca is the screen reader.
  const cli = ORCA_CLI_COMMAND || (process.platform === "darwin" ? "orca" : fail("ORCA_CLI_COMMAND is not set"));
  // Seats start on this machine's Orca, whatever ORCA_ENVIRONMENT selects.
  const reply = json(cli, [...args, "--environment", "local", "--json"]);
  return reply?.ok ? reply.result : fail(`\`orca ${args.join(" ")}\` failed`);
}

const UNKNOWN = "unknown, treat as paid";
const SUBSCRIPTION = "subscription";
const PLAN_THEN_CREDITS = "plan quota, then AI credits if the account allows them";

// What serves an agent whose model IDs name no provider, from the agent's own CLI.
// An agent with no row reports nothing, so its provider is its own ID.
const SIGN_INS = {
  claude() {
    // `claude auth status` still reports claude.ai when this variable redirects requests.
    if (process.env.ANTHROPIC_BASE_URL) return { provider: "ANTHROPIC_BASE_URL", billing: UNKNOWN };
    const status = json("claude", ["auth", "status", "--json"]);
    if (!status?.loggedIn) return { provider: "signed-out", billing: UNKNOWN };
    const provider = status.apiProvider === "firstParty" ? status.authMethod : status.apiProvider;
    return { provider, billing: { "claude.ai": SUBSCRIPTION, api_key: "paid", api_key_helper: "paid" }[provider] ?? UNKNOWN };
  },
  antigravity() {
    // `agy usage` reports a quota only for a signed-in account, not for an API key.
    const usage = json("agy", ["usage", "--json"]);
    const groups = usage?.command?.data?.groups;
    if (!groups?.length) return { provider: /API key/i.test(usage?.error) ? "api_key" : "unverified", billing: UNKNOWN };
    const spent = groups.filter((group) => group.buckets?.some((bucket) => bucket.remaining_fraction === 0));
    return {
      provider: "antigravity",
      billing: PLAN_THEN_CREDITS,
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

const EFFORT_OPTIONS = ["effort", "reasoningEffort", "thinking", "variant"];
// The drivers whose sign-in decides the provider, whatever their model IDs say.
const SIGN_IN_SERVES = ["claudeAgent", "codex", "antigravity"];
// Names that stay the same when another company takes over the requests.
// `custom` is what GitHub Copilot calls any endpoint set in its environment.
const UNIDENTIFIED = ["unverified", "project_settings", "custom_endpoint", "custom"];

// What makes Claude Code send or bill requests elsewhere, as a settings key or a
// variable. A name that is not known to be harmless counts.
const CLAUDE_CLOUD = "CLAUDE_CODE_USE_(?!\\w*(TOOL|SEARCH|PLUGINS|CCR))\\w+";
const CLAUDE_ROUTE = `ANTHROPIC_(?!\\w*MODEL|BETAS|LOG)\\w+|${CLAUDE_CLOUD}|CLAUDE_CODE_OAUTH_TOKEN\\w*`;

// T3 Code probes an instance outside the project, so its snapshot misses the
// routes in the repository's own Claude settings. Those win over the instance.
function projectRoutesClaude() {
  const [top, common] = output("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]).split("\n");
  const folders = [process.cwd()];
  if (common) {
    while (folders[0].startsWith(`${top}/`)) folders.unshift(dirname(folders[0]));
    // A linked worktree's main checkout, which holds the uncommitted settings.
    folders.push(dirname(common));
  }
  const route = new RegExp(`"(apiKeyHelper|${CLAUDE_ROUTE})"\\s*:`);
  const unescaped = (text) => text.replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return folders
    .flatMap((dir) => ["settings.json", "settings.local.json"].map((file) => join(dir, ".claude", file)))
    .some((path) => existsSync(path) && route.test(unescaped(readFileSync(path, "utf8"))));
}

// The variable that routes this session's Claude somewhere its snapshot does not show.
function unseenRoute(provider) {
  const host = URL.parse(process.env.ANTHROPIC_BASE_URL ?? "")?.host;
  const endpoint = provider !== "claude.ai" && /[.:]/.test(provider);
  if (host && host !== (endpoint ? provider : "api.anthropic.com")) return "ANTHROPIC_BASE_URL";
  // An API key or an endpoint comes with variables of its own, but not a cloud's.
  const others = provider === "claude.ai" ? CLAUDE_ROUTE : endpoint || provider === "api_key" ? CLAUDE_CLOUD : "(?!)";
  const route = new RegExp(`^(${others})$`);
  return Object.keys(process.env).find((name) => name !== "ANTHROPIC_BASE_URL" && process.env[name] && route.test(name));
}

// The instances whose launch arguments pass Claude Code a settings file or text.
// T3 Code's probe leaves out a key helper or a cloud provider that those set.
function withLaunchSettings(home) {
  const path = join(home, "userdata", "settings.json");
  if (!existsSync(path)) return [];
  try {
    const instances = Object.entries(JSON.parse(readFileSync(path, "utf8")).providerInstances ?? {});
    return instances.filter(([, { config }]) => /--settings\b/.test(config?.launchArgs)).map(([id]) => id);
  } catch {
    return fail("T3 Code's settings.json is not readable");
  }
}

// T3 Code's own snapshot of a provider instance, as an instance that serves
// offers, or nothing when the file is not one that this script can read.
function t3Instance(caches, file, projectRoutes, launchSettings) {
  try {
    const { driver, instanceId, enabled, installed, status, auth, models, usageLimits } = JSON.parse(readFileSync(join(caches, file), "utf8"));
    if (typeof driver !== "string" || `${instanceId}.json` !== file) return [];
    const windows = usageLimits?.windows ?? [];
    const signIn = driver === "claudeAgent" && projectRoutes ? { provider: "project_settings", billing: UNKNOWN } : t3SignIn(driver, auth, windows, launchSettings.includes(instanceId));
    const startable = enabled && installed && !["error", "disabled"].includes(status) && auth.status !== "unauthenticated";
    const spent = SIGN_IN_SERVES.includes(driver) ? spentWindows(windows) : [];
    const offers = models.map(({ slug, capabilities }) => {
      const options = capabilities?.optionDescriptors ?? [];
      const effort = options.find(({ id, type, role }) => type === "select" && (role === "reasoning" || EFFORT_OPTIONS.includes(id)));
      const { name, billing } = t3Name(driver, signIn, slug);
      const unidentified = UNIDENTIFIED.includes(name.split("/")[0]);
      return {
        agent: instanceId,
        id: slug,
        name,
        billing: unidentified ? "unknown, so it cannot be a seat" : billing,
        unidentified,
        // A child on the session's own model inherits Fast Mode, which bills usage credits.
        fixedOptions: options.some(({ id }) => id === "fastMode") ? { fastMode: false } : undefined,
        efforts: effort?.options.map(({ id }) => id).filter((id) => !effort.promptInjectedValues?.includes(id)) ?? [],
        effortOption: effort?.id,
        spent: spent.some((window) => covers(window, slug)),
      };
    });
    return [{ id: instanceId, driver, signIn, startable, offers }];
  } catch {
    return [];
  }
}

function t3Name(driver, { provider, billing }, slug) {
  // Without an endpoint, only the model ID of these agents can name a provider.
  if (!SIGN_IN_SERVES.includes(driver) && provider === driver) {
    if (slug.includes("/")) return { name: slug, billing };
    // An agent's `default` runs whatever provider the agent is set to.
    if (slug === "default") return { name: "unverified/default", billing };
  }
  return { name: `${provider}/${slug}`, billing };
}

function t3SignIn(driver, { type, label, endpoint, endpointUnknown }, windows, launchSettings) {
  if (endpointUnknown) return { provider: "unverified", billing: UNKNOWN };
  // Codex reports its ChatGPT label even when a custom endpoint gets the requests.
  if (endpoint) return { provider: new URL(endpoint).host, billing: UNKNOWN };
  if (type === "customEndpoint") return { provider: "custom_endpoint", billing: UNKNOWN };
  if (!SIGN_IN_SERVES.includes(driver)) return { provider: driver, billing: UNKNOWN };
  if (["apiKey", "api-key", "gemini-api-key"].includes(type)) return { provider: "api_key", billing: "paid" };
  if (driver === "antigravity" && type === "oauth-personal") return { provider: "antigravity", billing: PLAN_THEN_CREDITS };
  if (label?.endsWith("Subscription")) {
    if (launchSettings) return { provider: "unverified", billing: UNKNOWN };
    // Any other plan, such as Business or Enterprise, can bill by use.
    const flat = /^(Claude|ChatGPT) (Free|Go|Plus|Pro|Max|Ultra|Team|Edu)\b/.test(label) && (windows.some(isPlan) || !windows.some(isSpendCap));
    return { provider: driver === "codex" ? "chatgpt" : "claude.ai", billing: flat ? "subscription" : UNKNOWN };
  }
  return { provider: (type ?? "unverified").replace(/[^A-Za-z0-9._:-]+/g, "_"), billing: UNKNOWN };
}

const isPlan = ({ id }) => ["five_hour", "seven_day", "primary", "secondary"].includes(id);
const isSpendCap = ({ id }) => ["monthly_spend", "individual"].includes(id);

function spentWindows(windows) {
  // Next to a plan, a spend cap limits only what is bought on top of it.
  const limits = windows.some(isPlan) ? windows.filter((window) => !isSpendCap(window)) : windows;
  // A full window counts even if T3 Code would go on at extra cost.
  return limits.filter(({ usedPercent, resetsAt }) => usedPercent >= 100 && !(Date.parse(resetsAt) <= Date.now()));
}

function covers({ id }, slug) {
  if (id.startsWith("gemini-")) return !/^(claude|gpt)-/.test(slug);
  if (id.startsWith("3p-")) return !slug.startsWith("gemini");
  const family = id.match(/^seven_day_(.+)/)?.[1];
  return !family || slug.toLowerCase().replace(/[^a-z0-9]+/g, "_").includes(family);
}

// What each host gives the checks below. `start` prints the arguments that start
// an offer. A host that cannot be read ends the script.
const HOSTS = {
  t3() {
    const { T3CODE_THREAD_ID, T3CODE_CLI_PATH, T3CODE_HOME } = process.env;
    const home = (T3CODE_HOME || "~/.t3").replace(/^~(?=\/|$)/, homedir());
    // The CLI finds this thread only in the home of the server that runs it.
    const thread = json(T3CODE_CLI_PATH || "t3", ["thread", "configure", T3CODE_THREAD_ID, "--json"], { ...process.env, T3CODE_HOME: home });
    if (!thread?.instanceId) fail("`t3 thread configure` did not find this thread");
    const caches = join(home, "caches");
    const projectRoutes = projectRoutesClaude();
    const launchSettings = withLaunchSettings(home);
    const instances = existsSync(caches) ? readdirSync(caches).flatMap((file) => t3Instance(caches, file, projectRoutes, launchSettings)) : [];
    const own = instances.find(({ id }) => id === thread.instanceId) ?? fail(`T3 Code has no usable snapshot of \`${thread.instanceId}\``);
    const unseen = own.driver === "claudeAgent" && !projectRoutes && unseenRoute(own.signIn.provider);
    if (unseen) fail(`this session sets ${unseen}, which T3 Code's report of ${own.signIn.provider} for \`${own.id}\` does not show`);
    const fast = thread.options?.some(({ id, value }) => id === "fastMode" && value);
    const startable = instances.filter((instance) => instance.startable);
    return {
      line: "t3 seats:",
      form: "<instance> <provider>/<model> [effort]",
      agentKind: "a provider instance T3 Code can start here",
      signIn: () => (fast ? { ...own.signIn, billing: UNKNOWN } : own.signIn),
      agents: () => startable.map(({ id }) => id),
      offers: (agent) => startable.filter(({ id }) => !agent || id === agent).flatMap(({ offers }) => offers),
      start: ({ agent, id, effortOption, fixedOptions }, effort) =>
        `target ${JSON.stringify({ providerInstanceId: agent, model: id, options: effort ? { [effortOption]: effort, ...fixedOptions } : fixedOptions })}`,
    };
  },
  orca() {
    return {
      line: "orca seats:",
      form: "<agent> <provider>/<model> [effort]",
      agentKind: "an agent installed in Orca",
      signIn: SIGN_INS.claude,
      agents: () => orca("agent", "installed").agents.map((agent) => agent.id),
      offers: (agent) => (agent ? offersOf({ agent, models: orca("agent", "models", "--agent", agent).models }) : orca("agent", "models").flatMap(offersOf)),
      start: ({ agent, id }, effort) => `--agent ${agent} --model ${id}${effort ? ` --effort ${effort}` : ""}`,
    };
  },
};

function currentHost() {
  const { T3CODE_THREAD_ID, ORCA_TERMINAL_HANDLE, ORCA_STRUCTURED_SESSION } = process.env;
  // A T3 Code started from an Orca terminal inherits Orca's variables.
  if (T3CODE_THREAD_ID) return HOSTS.t3();
  if (ORCA_TERMINAL_HANDLE || ORCA_STRUCTURED_SESSION) return HOSTS.orca();
  return fail("this session runs in neither T3 Code nor Orca");
}

const describe = (offer) => `${offer.agent} ${offer.name} (billing: ${offer.billing})`;

function refusal(reason, offers, name = "") {
  const model = name.slice(name.indexOf("/") + 1);
  const matches = offers.filter((offer) => offer.name.slice(offer.name.indexOf("/") + 1).includes(model));
  return { reason: `${reason}. ${matches.length ? `Matches: ${matches.map(describe).join("; ")}` : "Nothing matches"}` };
}

function checkSeat(seat, host, agents) {
  const words = seat.split(/\s+/);
  if (words.length > 3 || !words.every((word) => WORD.test(word))) return { reason: `not in the form \`${host.form}\`` };
  const [agent, name, effort] = words;
  if (!agents.includes(agent)) return refusal(`\`${agent}\` is not ${host.agentKind}`, host.offers(), name ?? agent);
  const offers = host.offers(agent);
  if (!name?.includes("/")) return refusal(`\`${seat}\` names no provider`, offers, name);
  const offer = offers.find((candidate) => candidate.name === name);
  if (!offer) return refusal(`\`${agent}\` does not offer \`${name}\` here`, offers, name);
  return checkOffer(offer, effort);
}

function checkOffer(offer, effort) {
  const { agent, name } = offer;
  if (offer.unidentified) return { reason: `T3 Code does not tell who serves \`${agent} ${name}\`` };
  if (effort && !offer.efforts.includes(effort)) return { reason: `\`${name}\` has no effort \`${effort}\`. Efforts: ${offer.efforts.join(", ") || "none"}` };
  if (offer.spent) return { reason: `\`${agent} ${name}\` is out of quota` };
  return { offer, effort };
}

// What SIGN_INS reports when it cannot tell who serves the agent.
const NOBODY = ["ANTHROPIC_BASE_URL", "signed-out", "unverified"];
const onPlan = ({ billing, spent }) => !spent && [SUBSCRIPTION, PLAN_THEN_CREDITS].includes(billing);

// Why a start may not run, or nothing when it may. `named` holds the seats that
// the sheet names, whose billing the user accepted.
function startRefusal([agent, model, effort], host, agents, named) {
  const offers = agents.includes(agent) ? host.offers(agent) : [];
  // A sign-in on a plan serves every model of its agent, the default one included.
  if (!model && offers.length && offers.every(onPlan)) return undefined;
  if (!model) return `\`${agent}\` without --model does not tell who serves the worker. Name the model with --model`;
  const offer = offers.find(({ id }) => id === model);
  const { reason } = offer ? checkOffer(offer, effort) : { reason: `\`${agent}\` does not offer \`${model}\` here` };
  const seat = offer && [agent, offer.name, effort].filter(Boolean).join(" ");
  const provider = offer?.name.split("/")[0];
  const known = !NOBODY.includes(provider);
  if (!reason && (onPlan(offer) || (known && named.includes(seat)))) return undefined;
  const name = model.slice(model.indexOf("/") + 1);
  const passing = host.offers().filter((other) => onPlan(other) && other.name.slice(other.name.indexOf("/") + 1).includes(name));
  const flags = passing.map((other) => `\`${host.start(other, other.efforts.includes(effort) && effort)}\` (${other.name.split("/")[0]}, billing: ${other.billing})`);
  return [
    reason ?? `\`${agent}\` runs \`${model}\` on \`${provider}\` (billing: ${offer.billing}), ${known ? "and the sheet does not name it" : "which does not tell who serves it"}`,
    flags.length ? `Starts with this model that pass: ${flags.join("; ")}` : "No start with this model passes",
    ...(reason || !known ? [] : [`To allow this one, the user can add \`${seat}\` to the \`orca workers:\` line of the sheet`]),
  ].join(". ");
}

const [target, listed, ...start] = process.argv.slice(2);
const starting = listed === "--start" && start.length > 0;
if (!target || !(listed === undefined || starting || WORD.test(listed))) fail("usage: check-seats.mjs <sheet> | --list [agent] | <sheet> --start <agent> [model] [effort]");
const host = currentHost();
const printSession = ({ provider, billing }) => console.log(`session: Claude members run on ${provider} (billing: ${billing})`);

function seatsOn(...names) {
  const reader = join(dirname(fileURLToPath(import.meta.url)), "read-sheet.sh");
  const lines = output("sh", [reader, target]).split("\n");
  return names.flatMap((name) => {
    const line = lines.findLast((text) => text.startsWith(name));
    return line?.slice(name.length).split(",").map((seat) => seat.trim().replace(/\s+/g, " ")).filter(Boolean) ?? [];
  });
}

if (starting) {
  const reason = startRefusal(start, host, host.agents(), seatsOn("orca seats:", "orca workers:"));
  console.log(reason ? `refused: ${reason}` : "ok");
  process.exitCode = reason ? 1 : 0;
} else if (target === "--list") {
  const offers = host.offers(listed);
  printSession(host.signIn());
  for (const offer of offers) console.log(`${describe(offer)} efforts: ${offer.efforts.join(", ") || "none"}`);
} else {
  const seats = seatsOn(host.line);
  if (!seats.length) fail(`the sheet has no \`${host.line}\` line with a seat`);
  const agents = host.agents();
  printSession(host.signIn());
  seats.forEach((seat, i) => {
    const { offer, effort, reason } = checkSeat(seat, host, agents);
    if (offer) console.log(`ok: seat ${i + 1}, ${describe(offer)}, start with ${host.start(offer, effort)}`);
    else {
      console.log(`refused: seat ${i + 1}, ${reason}`);
      process.exitCode = 1;
    }
  });
}
