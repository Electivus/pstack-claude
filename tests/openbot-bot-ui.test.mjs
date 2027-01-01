import { describe, expect, onTestFinished, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";

import { scratch } from "./scratch.mjs";

const SCRIPT = join(import.meta.dir, "../plugins/pstack/openbot/skills/make-bot-ui/scripts/server.mjs");
const noNode = spawnSync("node", ["--version"]).status !== 0;
const SECRET = `whsec_${Buffer.from("not a real secret, 32 bytes long").toString("base64")}`;
const ROUTE = "/v1/webhooks/route-1";
const DELIVERY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

// A fake OpenBot. Each answer is a status, or a function that takes over the
// response. The last one repeats. A request it gets must verify against SECRET.
async function openbot(...answers) {
  const events = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const { headers } = request;
    const timestamp = headers["x-openbot-timestamp"];
    const id = headers["x-openbot-delivery-id"];
    const signed = Buffer.concat([Buffer.from(`${timestamp}.${id}.`), body]);
    events.push({
      id,
      timestamp,
      path: request.url,
      method: request.method,
      type: headers["content-type"],
      signature: headers["x-openbot-signature"],
      verified: headers["x-openbot-signature"] === `sha256=${createHmac("sha256", SECRET).update(signed).digest("hex")}`,
      body: JSON.parse(body.toString("utf8")),
    });
    const answer = answers[Math.min(events.length, answers.length) - 1];
    if (typeof answer === "function") return answer(request, response);
    response.writeHead(answer).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  return { events, url: `http://127.0.0.1:${server.address().port}${ROUTE}` };
}

// A clock that is a second later each time the server reads it, for what would
// otherwise take seconds to see.
const FAST_CLOCK = { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent("const now = Date.now; let reads = 0; Date.now = () => now() + 1000 * ++reads;")}` };

const hangUp = (request) => request.socket.destroy();

function keyFile(text = SECRET) {
  const path = join(scratch("bot-ui-"), "WEBHOOK_SECRET_ROUTE1");
  writeFileSync(path, text, { mode: 0o600 });
  return path;
}

function launch(env, { script = SCRIPT, args = [] } = {}) {
  const child = spawn("node", [script, ...args], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PORT: "0", ...env },
  });
  const ui = { child, output: "" };
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (ui.output += chunk));
  ui.exit = new Promise((resolve) => child.on("close", resolve));
  onTestFinished(async () => {
    child.kill();
    await ui.exit;
  });
  return ui;
}

async function start(url, { env = {}, script } = {}) {
  const ui = launch(
    {
      OPENBOT_WEBHOOK_URL: url,
      OPENBOT_WEBHOOK_SECRET_FILE: keyFile(),
      UI_RETRY_WAITS_MS: "5,5,5",
      UI_DOUBLE_CLICK_MS: "10000",
      ...env,
    },
    { script },
  );
  const port = await Promise.race([
    ui.exit.then((code) => Promise.reject(new Error(`exit ${code}: ${ui.output}`))),
    new Promise((resolve) => {
      const look = () => {
        const found = /Open http:\/\/127\.0\.0\.1:(\d+)/.exec(ui.output);
        if (found) resolve(Number(found[1]));
      };
      ui.child.stdout.on("data", look);
      look();
    }),
  ]);
  const origin = `http://127.0.0.1:${port}`;
  const answers = [];
  const call = (method, path, headers, body) =>
    new Promise((resolve, reject) => {
      const request = http.request({ host: "127.0.0.1", port, method, path, headers, agent: false }, async (response) => {
        let text = "";
        for await (const chunk of response) text += chunk;
        const answer = { status: response.statusCode, headers: response.headers, text };
        answers.push(answer);
        resolve(answer);
      });
      request.on("error", reject);
      request.end(body);
    });
  const press = (action = "approve-report", headers = {}, body = JSON.stringify({ action })) => {
    const sent = { Host: `127.0.0.1:${port}`, Origin: origin, "Content-Type": "application/json", ...headers };
    const kept = Object.entries({ "Content-Length": Buffer.byteLength(body), ...sent }).filter(([, value]) => value !== null);
    return call("POST", "/press", Object.fromEntries(kept), body);
  };
  // Everything a person, a page, or a log could have seen from this server.
  const seen = () => ui.output + JSON.stringify(answers);
  return { ...ui, port, origin, call, press, seen, output: () => ui.output };
}

function expectNoSecret(ui, events) {
  const seen = ui.seen();
  expect(seen).not.toContain(SECRET);
  expect(seen).not.toContain(SECRET.slice(6, 30));
  expect(seen).not.toContain(ROUTE);
  for (const event of events) expect(seen).not.toContain(event.signature.slice(7));
}

const reachable = (host, port) =>
  new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 1000 });
    const end = (answer) => {
      socket.destroy();
      resolve(answer);
    };
    socket.on("connect", () => end(true));
    socket.on("error", () => end(false));
    socket.on("timeout", () => end(false));
  });

describe.skipIf(noNode)("the make-bot-ui server example", () => {
  test("a press sends one signed event in OpenBot's documented format", async () => {
    const bot = await openbot(202);
    const ui = await start(bot.url);
    const before = Math.floor(Date.now() / 1000);
    const answer = await ui.press();
    expect([answer.status, JSON.parse(answer.text).ok]).toEqual([200, true]);
    expect(bot.events).toHaveLength(1);
    const [event] = bot.events;
    expect(event).toMatchObject({ method: "POST", path: ROUTE, type: "application/json", verified: true });
    expect(event.body).toEqual({ type: "bot-ui.press", data: { action: "approve-report" } });
    expect(event.id).toMatch(DELIVERY_ID);
    expect(event.timestamp).toMatch(/^\d{10}$/);
    expect(Math.abs(Number(event.timestamp) - before)).toBeLessThan(30);
    expect(ui.output()).toMatch(new RegExp(`^\\S+Z action=approve-report delivery=${event.id} status=202$`, "m"));
    expectNoSecret(ui, bot.events);
  });

  test("the page holds the buttons and neither the secret nor the webhook address", async () => {
    const bot = await openbot(202);
    const ui = await start(bot.url);
    const page = await ui.call("GET", "/", { Host: `localhost:${ui.port}` });
    expect(page.status).toBe(200);
    expect(page.text).toContain('data-action="approve-report"');
    expect(page.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(page.text).not.toContain(new URL(bot.url).host);
    expectNoSecret(ui, []);
  });

  test("a label with HTML in it is shown as text", async () => {
    const source = readFileSync(SCRIPT, "utf8");
    const adapted = source.replace('"Approve the report"', JSON.stringify(`<img src=x onerror="alert('&')">`));
    expect(adapted).not.toBe(source);
    const script = join(scratch("bot-ui-copy-"), "server.mjs");
    writeFileSync(script, adapted);
    const ui = await start((await openbot(202)).url, { script });
    const { text } = await ui.call("GET", "/", { Host: `127.0.0.1:${ui.port}` });
    expect(text).not.toContain("<img");
    expect(text).toContain("&#60;img src=x onerror=&#34;alert(&#39;&#38;&#39;)&#34;&#62;");
  });

  test.each([429, 503, 504])("%d is retried with the same delivery ID and a fresh signature", async (status) => {
    const bot = await openbot(status, status, 202);
    const ui = await start(bot.url, { env: FAST_CLOCK });
    expect((await ui.press()).status).toBe(200);
    expect(bot.events).toHaveLength(3);
    expect(new Set(bot.events.map((event) => event.id)).size).toBe(1);
    expect(new Set(bot.events.map((event) => event.timestamp)).size).toBe(3);
    expect(new Set(bot.events.map((event) => event.signature)).size).toBe(3);
    expect(bot.events.every((event) => event.verified)).toBe(true);
    expectNoSecret(ui, bot.events);
  });

  test("the retries end, and a later press still uses the same delivery ID", async () => {
    const bot = await openbot(503, 503, 503, 503, 200);
    const ui = await start(bot.url);
    const first = await ui.press();
    expect([first.status, JSON.parse(first.text).ok]).toEqual([502, false]);
    expect(bot.events).toHaveLength(4);
    expect((await ui.press()).status).toBe(200);
    expect(bot.events).toHaveLength(5);
    expect(new Set(bot.events.map((event) => event.id)).size).toBe(1);
    expectNoSecret(ui, bot.events);
  });

  test.each([400, 401, 404, 413, 500])("%d is not retried", async (status) => {
    const bot = await openbot(status);
    const ui = await start(bot.url);
    const answer = await ui.press();
    expect(answer.status).toBe(502);
    expect(answer.text).toContain(String(status));
    expect(bot.events).toHaveLength(1);
    expectNoSecret(ui, bot.events);
  });

  test("a lost connection is not retried, and trying again reuses the delivery ID", async () => {
    const bot = await openbot(hangUp, 200);
    const ui = await start(bot.url);
    const lost = await ui.press();
    expect(lost.status).toBe(502);
    expect(JSON.parse(lost.text).message).toContain("may have this");
    expect(bot.events).toHaveLength(1);
    expect((await ui.press()).status).toBe(200);
    expect(bot.events.map((event) => event.id)).toEqual([bot.events[0].id, bot.events[0].id]);
    expectNoSecret(ui, bot.events);
  });

  test("a timeout is not retried, and trying again reuses the delivery ID", async () => {
    const bot = await openbot(() => {}, 202);
    const ui = await start(bot.url, { env: { UI_TIMEOUT_MS: "1000" } });
    const slow = await ui.press();
    expect([slow.status, JSON.parse(slow.text).message.includes("may have this")]).toEqual([502, true]);
    expect(bot.events).toHaveLength(1);
    expect((await ui.press()).status).toBe(200);
    expect(bot.events.map((event) => event.id)).toEqual([bot.events[0].id, bot.events[0].id]);
    expectNoSecret(ui, bot.events);
  });

  test("a double click is one event, during the request and right after it", async () => {
    const bot = await openbot((_request, response) => setTimeout(() => response.writeHead(202).end(), 100));
    const ui = await start(bot.url);
    const both = await Promise.all([ui.press(), ui.press()]);
    expect(both.map((answer) => answer.status)).toEqual([200, 200]);
    expect((await ui.press()).status).toBe(200);
    expect(bot.events).toHaveLength(1);
  });

  test("a later press is a new event, and so is another action", async () => {
    const bot = await openbot(202);
    const ui = await start(bot.url, { env: { UI_DOUBLE_CLICK_MS: "0" } });
    await ui.press();
    await Bun.sleep(50);
    await ui.press();
    await ui.press("hold-report");
    expect(bot.events.map((event) => event.body.data.action)).toEqual(["approve-report", "approve-report", "hold-report"]);
    expect(new Set(bot.events.map((event) => event.id)).size).toBe(3);
  });

  test("a redirect is not followed", async () => {
    const other = await openbot(202);
    const bot = await openbot((_request, response) => response.writeHead(307, { Location: other.url }).end());
    const ui = await start(bot.url);
    expect((await ui.press()).status).toBe(502);
    expect(bot.events).toHaveLength(1);
    expect(other.events).toHaveLength(0);
    expectNoSecret(ui, bot.events);
  });

  test("a request that another website could make is refused and sends nothing", async () => {
    const bot = await openbot(202);
    const ui = await start(bot.url);
    const status = async (...request) => (await ui.press(...request)).status;
    expect(await status("delete-everything")).toBe(400);
    expect(await status("constructor")).toBe(400);
    expect(await status(undefined, {}, "{not json")).toBe(400);
    expect(await status(undefined, {}, "null")).toBe(400);
    expect(await status(undefined, { Host: `evil.example:${ui.port}` })).toBe(403);
    expect(await status(undefined, { Host: `evil.example:${ui.port}`, Origin: `http://evil.example:${ui.port}` })).toBe(403);
    expect(await status(undefined, { Origin: "https://evil.example" })).toBe(403);
    expect(await status(undefined, { Origin: "null" })).toBe(403);
    expect(await status(undefined, { Origin: null })).toBe(403);
    expect(await status(undefined, { Origin: `http://127.0.0.1:${ui.port + 1}` })).toBe(403);
    expect(await status(undefined, { "Content-Type": "text/plain" })).toBe(415);
    expect(await status(undefined, { "Content-Type": "application/x-www-form-urlencoded" })).toBe(415);
    expect(await status(undefined, { "Content-Type": null })).toBe(415);
    expect(await status(undefined, {}, JSON.stringify({ action: "approve-report", pad: "x".repeat(2000) }))).toBe(413);
    const wrongHost = await ui.call("GET", "/", { Host: "evil.example" });
    expect([wrongHost.status, wrongHost.text.includes("button")]).toEqual([403, false]);
    expect((await ui.call("GET", "/press", { Host: `127.0.0.1:${ui.port}` })).status).toBe(404);
    expect(bot.events).toHaveLength(0);
    expectNoSecret(ui, []);
  });

  test("one extra origin works only when it is configured", async () => {
    const bot = await openbot(202);
    const extra = "https://my-mac.example.ts.net";
    const headers = { Host: "my-mac.example.ts.net", Origin: extra };
    expect((await (await start(bot.url)).press(undefined, headers)).status).toBe(403);
    const ui = await start(bot.url, { env: { UI_EXTRA_ORIGIN: extra } });
    expect((await ui.press(undefined, { ...headers, Origin: ui.origin })).status).toBe(403);
    expect(bot.events).toHaveLength(0);
    expect((await ui.press(undefined, headers)).status).toBe(200);
    expect(bot.events).toHaveLength(1);
  });

  test("it listens on 127.0.0.1 only", async () => {
    const ui = await start((await openbot(202)).url);
    expect(await reachable("127.0.0.1", ui.port)).toBe(true);
    const others = Object.values(networkInterfaces()).flat().filter((entry) => entry.address !== "127.0.0.1" && !entry.scopeid);
    for (const { address } of others) expect([address, await reachable(address, ui.port)]).toEqual([address, false]);
  });

  test("a secret that OpenBot replaces is used at the next press", async () => {
    const bot = await openbot(202);
    const path = keyFile("whsec_an-older-secret");
    const ui = await start(bot.url, { env: { OPENBOT_WEBHOOK_SECRET_FILE: path } });
    await ui.press("hold-report");
    writeFileSync(path, `${SECRET}\n`);
    await ui.press();
    expect(bot.events.map((event) => event.verified)).toEqual([false, true]);
  });

  test("a key file that empties later stops the press and prints no value", async () => {
    const bot = await openbot(202);
    const path = keyFile();
    const ui = await start(bot.url, { env: { OPENBOT_WEBHOOK_SECRET_FILE: path } });
    writeFileSync(path, "");
    expect((await ui.press()).status).toBe(500);
    expect(bot.events).toHaveLength(0);
    writeFileSync(path, SECRET);
    expect((await ui.press()).status).toBe(200);
    expectNoSecret(ui, bot.events);
  });

  test("it does not start with a bad key file or a bad address, and prints neither", async () => {
    const good = { OPENBOT_WEBHOOK_SECRET_FILE: keyFile(), OPENBOT_WEBHOOK_URL: `https://hooks.example.test${ROUTE}` };
    const bad = [
      { OPENBOT_WEBHOOK_SECRET_FILE: undefined },
      { OPENBOT_WEBHOOK_SECRET_FILE: join(scratch("bot-ui-"), "missing") },
      { OPENBOT_WEBHOOK_SECRET_FILE: keyFile(" \n") },
      { OPENBOT_WEBHOOK_SECRET_FILE: SECRET },
      { OPENBOT_WEBHOOK_URL: undefined },
      { OPENBOT_WEBHOOK_URL: SECRET },
      { OPENBOT_WEBHOOK_URL: `http://hooks.example.test${ROUTE}` },
      { OPENBOT_WEBHOOK_URL: `http://localhost.example.test${ROUTE}` },
      { OPENBOT_WEBHOOK_URL: `https://hooks.example.test${ROUTE}/${"t".repeat(43)}` },
      { UI_EXTRA_ORIGIN: "https://my-mac.example.ts.net/" },
    ];
    await Promise.all(
      bad.map(async (change) => {
        const ui = launch({ ...good, ...change });
        expect([change, await ui.exit]).toEqual([change, 1]);
        expect(ui.output).toMatch(/^(OPENBOT_WEBHOOK_URL|The key file|UI_EXTRA_ORIGIN).*\n$/);
        for (const value of [SECRET, ROUTE, "t".repeat(43)]) expect(ui.output).not.toContain(value);
      }),
    );
  });

  test("check sends one signed event of a type that the routine ignores", async () => {
    const run = async (status) => {
      const bot = await openbot(status);
      const ui = launch({ OPENBOT_WEBHOOK_URL: bot.url, OPENBOT_WEBHOOK_SECRET_FILE: keyFile() }, { args: ["check"] });
      return { code: await ui.exit, output: ui.output, events: bot.events };
    };
    const accepted = await run(202);
    expect(accepted.code).toBe(0);
    expect(accepted.events).toHaveLength(1);
    expect(accepted.events[0]).toMatchObject({ verified: true, body: { type: "bot-ui.check" } });
    expect(accepted.output).toContain("status=202");
    const refused = await run(401);
    expect([refused.code, refused.output.includes("status=401"), refused.events.length]).toEqual([1, true, 1]);
  });
});
