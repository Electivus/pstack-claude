#!/usr/bin/env node
// A local page with buttons. Each press sends one signed event to an OpenBot
// webhook routine. Copy this file into the bot's own folder and adapt the four
// constants below.
//
//   node server.mjs          serve the page on 127.0.0.1
//   node server.mjs check    send one signed event that the routine ignores
//
// Environment:
//   OPENBOT_WEBHOOK_URL          the routine's URL, not its "URL with secret"
//   OPENBOT_WEBHOOK_SECRET_FILE  the key file path from openbot.list_api_keys
//   PORT                         default 8765, and 0 picks a free port
//   UI_EXTRA_ORIGIN              one more origin that may open the page, such
//                                as https://my-mac.example.ts.net
//   UI_RETRY_WAITS_MS            default 1000,4000,10000
//   UI_TIMEOUT_MS                default 15000
//   UI_DOUBLE_CLICK_MS           default 2000
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import process from "node:process";

const TITLE = "Weekly report";
const EVENT_TYPE = "bot-ui.press";
const CHECK_TYPE = "bot-ui.check";
const ACTIONS = new Map([
  ["approve-report", "Approve the report"],
  ["hold-report", "Hold it until Monday"],
]);

// An action ID starts the delivery ID, and OpenBot answers 401 to other characters.
const ACTION_ID = /^[A-Za-z0-9][\w.:-]{0,99}$/;
const RETRY_STATUSES = new Set([429, 503, 504]);
const PRESS_BYTES_LIMIT = 1024;

class SetupError extends Error {}

function milliseconds(name, fallback) {
  const value = process.env[name] ?? fallback;
  if (!/^\d{1,7}$/.test(value)) throw new SetupError(`${name} must be a whole number of milliseconds.`);
  return Number(value);
}

// An error here never quotes the value: a person can paste the secret, or the
// URL that contains it, into the wrong variable.
function webhookUrl(text = "") {
  const url = URL.canParse(text) ? new URL(text) : null;
  const safe = url?.protocol === "https:" || (url?.protocol === "http:" && url.hostname === "127.0.0.1");
  const plain = url && !url.username && !url.password && !url.search && !url.hash;
  if (!safe || !plain || !/^\/v1\/webhooks\/[\w-]+$/.test(url.pathname)) {
    throw new SetupError("OPENBOT_WEBHOOK_URL must be the routine's https URL, without a secret in it.");
  }
  return url;
}

// Read for each request, because OpenBot rewrites the file when the secret changes.
function readSecret() {
  let secret = "";
  try {
    secret = readFileSync(process.env.OPENBOT_WEBHOOK_SECRET_FILE ?? "", "utf8").trim();
  } catch {}
  if (!secret) throw new SetupError("The key file in OPENBOT_WEBHOOK_SECRET_FILE is missing or empty.");
  return secret;
}

function settings() {
  readSecret();
  if (![...ACTIONS.keys()].every((id) => ACTION_ID.test(id))) throw new SetupError("An action ID is not valid.");
  const port = process.env.PORT ?? "8765";
  if (!/^\d{1,5}$/.test(port) || Number(port) > 65535) throw new SetupError("PORT must be 0 to 65535.");
  const extra = process.env.UI_EXTRA_ORIGIN;
  if (extra && (!/^https?:\/\//.test(extra) || !URL.canParse(extra) || new URL(extra).origin !== extra)) {
    throw new SetupError("UI_EXTRA_ORIGIN must be one origin, such as https://my-mac.example.ts.net.");
  }
  return {
    url: webhookUrl(process.env.OPENBOT_WEBHOOK_URL),
    port: Number(port),
    extraOrigin: extra,
    retryWaits: (process.env.UI_RETRY_WAITS_MS ?? "1000,4000,10000").split(",").map((wait) => {
      if (!/^\d{1,7}$/.test(wait)) throw new SetupError("UI_RETRY_WAITS_MS must be whole numbers with commas.");
      return Number(wait);
    }),
    timeout: milliseconds("UI_TIMEOUT_MS", "15000"),
    doubleClick: milliseconds("UI_DOUBLE_CLICK_MS", "2000"),
  };
}

// What OpenBot checks a request by. The time counts, so every try is signed again.
function signedHeaders(deliveryId, body) {
  const seconds = Math.trunc(Date.now() / 1000);
  const mac = createHmac("sha256", readSecret());
  mac.update([seconds, deliveryId, body].join("."));
  return {
    "X-OpenBot-Signature": `sha256=${mac.digest("hex")}`,
    "X-OpenBot-Delivery-Id": deliveryId,
    "X-OpenBot-Timestamp": String(seconds),
  };
}

// Returns the HTTP status, or null when no answer came. Then the bot may have run.
async function send(config, body, deliveryId, label) {
  const signed = signedHeaders(deliveryId, body);
  let status = null;
  try {
    const response = await fetch(config.url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(config.timeout),
      headers: { ...signed, "Content-Type": "application/json" },
      body,
    });
    status = response.status;
    await response.body?.cancel();
  } catch {}
  console.log(`${new Date().toISOString()} action=${label} delivery=${deliveryId} status=${status ?? "no-answer"}`);
  return status;
}

async function deliver(config, action, deliveryId) {
  const body = JSON.stringify({ type: EVENT_TYPE, data: { action } });
  let status = await send(config, body, deliveryId, action);
  let mayHaveRun = status === null || status === 504;
  for (const wait of config.retryWaits) {
    if (!RETRY_STATUSES.has(status)) break;
    await new Promise((resolve) => setTimeout(resolve, wait));
    status = await send(config, body, deliveryId, action);
    mayHaveRun ||= status === null || status === 504;
  }
  if (status === 202) return { ok: true, message: "Sent to the bot." };
  if (status === 200) return { ok: true, message: "The bot already had this one. It does not run twice." };
  if (mayHaveRun) return { ok: false, message: "No clear answer. The bot may have this. Trying again is safe." };
  if (RETRY_STATUSES.has(status)) return { ok: false, message: "OpenBot is offline or busy. Try again later." };
  return { ok: false, message: `OpenBot refused the request (${status}). Ask the bot to check the page.` };
}

// One entry for each action whose press is not finished. The entry keeps its
// delivery ID until OpenBot accepts it, so OpenBot runs a repeat only once.
const presses = new Map();

function press(config, action) {
  const entry = presses.get(action) ?? { deliveryId: `${action}.${randomUUID()}`, result: null };
  presses.set(action, entry);
  entry.result ??= deliver(config, action, entry.deliveryId).then(
    (result) => {
      if (result.ok) setTimeout(() => presses.delete(action), config.doubleClick);
      else entry.result = null;
      return result;
    },
    (error) => {
      entry.result = null;
      throw error;
    },
  );
  return entry.result;
}

const escapeHtml = (text) => text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

const PAGE_SCRIPT = `
const status = document.querySelector("[role=status]");
for (const button of document.querySelectorAll("button")) {
  const label = button.textContent;
  button.addEventListener("click", async () => {
    button.disabled = true;
    status.textContent = "Sending...";
    let result = { ok: false, message: "This page lost its server. Ask the bot if it got this before you try again." };
    try {
      const response = await fetch("/press", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: button.dataset.action }),
      });
      result = await response.json();
    } catch {}
    status.textContent = result.message;
    button.textContent = result.ok ? label : "Try again: " + label;
    button.disabled = false;
  });
}`;

function page(nonce) {
  const buttons = [...ACTIONS].map(
    ([id, label]) => `<button type="button" data-action="${escapeHtml(id)}">${escapeHtml(label)}</button>`,
  );
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(TITLE)}</title>
<style nonce="${nonce}">
:root { color-scheme: light dark; font: 1rem/1.5 system-ui, sans-serif; }
body { max-width: 32rem; margin: 3rem auto; padding: 0 1rem; }
button { font: inherit; padding: 0.6rem 1rem; margin: 0 0.5rem 0.5rem 0; }
</style>
<h1>${escapeHtml(TITLE)}</h1>
${buttons.join("\n")}
<p role="status"></p>
<script nonce="${nonce}">${PAGE_SCRIPT}</script>
</html>`;
}

function reply(response, status, type, body, policy = "default-src 'none'; frame-ancestors 'none'") {
  response.writeHead(status, {
    "Content-Type": `${type}; charset=utf-8`,
    "Content-Security-Policy": policy,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  });
  response.end(body);
}

const refuse = (response, status, message) =>
  reply(response, status, "application/json", JSON.stringify({ ok: false, message }));

async function handle(config, origins, request, response) {
  // Any website open in the same browser can send requests here. Host stops one
  // that points its own name at 127.0.0.1. Origin stops one that posts directly.
  const origin = origins.get(request.headers.host);
  if (!origin) return refuse(response, 403, "This address is not allowed.");
  if (request.method === "GET" && request.url === "/") {
    const nonce = randomBytes(16).toString("base64");
    const policy =
      `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; ` +
      "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    return reply(response, 200, "text/html", page(nonce), policy);
  }
  if (request.method !== "POST" || request.url !== "/press") return refuse(response, 404, "Not found.");
  if (request.headers.origin !== origin) return refuse(response, 403, "This origin is not allowed.");
  if (request.headers["content-type"] !== "application/json") return refuse(response, 415, "Send JSON.");
  if (!(Number(request.headers["content-length"]) <= PRESS_BYTES_LIMIT)) return refuse(response, 413, "Too large.");
  let action;
  try {
    let text = "";
    for await (const chunk of request) text += chunk;
    action = JSON.parse(text)?.action;
  } catch {}
  if (!ACTIONS.has(action)) return refuse(response, 400, "Unknown action.");
  const result = await press(config, action);
  reply(response, result.ok ? 200 : 502, "application/json", JSON.stringify(result));
}

function serve(config) {
  const origins = new Map();
  const server = createServer((request, response) => {
    handle(config, origins, request, response).catch((error) => {
      const message = error instanceof SetupError ? error.message : "The page's server failed.";
      console.error(`${new Date().toISOString()} ${message}`);
      if (!response.headersSent) refuse(response, 500, message);
    });
  });
  server.on("error", (error) => {
    console.error(`The server cannot listen: ${error.code}`);
    process.exitCode = 1;
  });
  server.listen(config.port, "127.0.0.1", () => {
    const { port } = server.address();
    const allowed = [`http://127.0.0.1:${port}`, `http://localhost:${port}`, config.extraOrigin].filter(Boolean);
    for (const origin of allowed) origins.set(new URL(origin).host, origin);
    console.log(`Open http://127.0.0.1:${port}`);
  });
}

try {
  const config = settings();
  if (process.argv[2] === "check") {
    const body = JSON.stringify({ type: CHECK_TYPE });
    const status = await send(config, body, `check.${randomUUID()}`, "check");
    process.exitCode = status === 202 ? 0 : 1;
  } else {
    serve(config);
  }
} catch (error) {
  if (!(error instanceof SetupError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
