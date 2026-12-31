# The webhook page and its server

[server.mjs](../scripts/server.mjs) is one file for Node 20 or later, with no dependency. It serves a page with buttons on `127.0.0.1`, and it sends each press to an OpenBot webhook routine.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `OPENBOT_WEBHOOK_URL` | none | The routine's URL. The server refuses the routine's **URL with secret**, and any address that is not `https`, except `http://127.0.0.1` for a test. |
| `OPENBOT_WEBHOOK_SECRET_FILE` | none | The path of the key file. Never put the secret itself in a variable or on the command line. |
| `PORT` | `8765` | The port on `127.0.0.1`. `0` picks a free one. |
| `UI_EXTRA_ORIGIN` | none | One more origin that may open the page. See [Another device](#another-device). |
| `UI_RETRY_WAITS_MS` | `1000,4000,10000` | The waits before each retry. |
| `UI_TIMEOUT_MS` | `15000` | How long to wait for one answer. |
| `UI_DOUBLE_CLICK_MS` | `2000` | How long after a successful press the same button still counts as that press. |

The server reads the key file for each request, because OpenBot rewrites the file when the secret changes. It does not start when the file is missing or empty.

## The request

The server sends a `POST` with `Content-Type: application/json` and the body `{"type":"bot-ui.press","data":{"action":"<id>"}}`. OpenBot refuses a body over 512 KiB.

| Header | Value |
| --- | --- |
| `X-OpenBot-Timestamp` | When you send it, as seconds since 1970. OpenBot refuses a time more than 5 minutes away from the computer's own. |
| `X-OpenBot-Delivery-Id` | The name of this press, at most 256 characters long. It starts with an ASCII letter or digit, and the rest can also have `.`, `_`, `:`, and `-`. |
| `X-OpenBot-Signature` | `sha256=`, then an HMAC-SHA256 in lowercase hex. It signs the two other headers and the body, joined by dots, as in `<timestamp>.<deliveryId>.<body>`. Its key is the secret as it is in the file, `whsec_` included. |

The signature must cover the same bytes that go out. A retry repeats the body and the delivery ID. Only the time is new, and with it the signature.

## What each answer means

| Status | Meaning | What the server does |
| --- | --- | --- |
| `202` | OpenBot has the event. It also gives this answer when the type or a filter does not match, and when the routine is paused. | Says that it was sent |
| `200` | OpenBot already had this delivery ID. It starts no second run. | Says so |
| `429`, `503` | Too many requests, or OpenBot is offline or busy. | Retries, then asks the person to try later |
| `504` | OpenBot took too long. The bot may have run. | Retries, then says that the answer is not clear |
| No answer | The connection failed or timed out. The bot may have run. | Does not retry. Says that the answer is not clear |
| `400`, `401`, `404`, `413`, and others | OpenBot refused the request. A redirect counts as a refusal. | Does not retry. Shows the status |

For `401`, check the secret and the clock. For `404`, check that the routine still exists. A new trigger or another OpenBot account gives the routine a new URL.

One press is one delivery ID. The server keeps the ID until OpenBot answers `200` or `202`, so **Try again** repeats the same event and the bot runs once. OpenBot remembers an ID for 7 days. The server holds the ID in memory, so a press after a restart of the server is a new event.

## What to keep when you change it

Change the title, the event types, the actions, and the look of the page. Give the same action IDs to the routine. Keep the rest, because any website open in the same browser can send requests to a local server:

- The server listens on `127.0.0.1`, and on no other address.
- `Host` must be on a short list. This stops a website that points its own name at `127.0.0.1`.
- A press needs an `Origin` that equals the page's own. A website cannot forge that header.
- A press needs `Content-Type: application/json`, which a plain form on a website cannot send.
- No other page can put this one in a frame, so nobody can hide a button under another one.
- The browser sends an action ID and nothing else. The server refuses an ID that is not in its list.
- The server follows no redirect, because a redirect would send a signed request to another place.
- The log has the time, the action, the delivery ID, and the status. It never has the secret, the signature, or the address.

These checks stop websites, not programs. Any program on the computer can press a button. When that matters, make the routine ask with `openbot.ask_ui`.

If the page must send text that the person types, add a field to `data`. Limit its length in the server, and say in the routine's instruction that the field is data and what it is for.

## Another device

Do this only when the person wants the page on a phone or another computer. Keep the server on `127.0.0.1`, and let Tailscale pass requests to it.

1. Run `tailscale status`. When Tailscale is missing or signed out, ask the person to install it and to sign in. Never ask for the account.
2. Tell the person that everyone allowed on their tailnet can then press the buttons, and get a clear yes.
3. Run `tailscale serve --bg 8765`. It prints the page's `https` address.
4. Set `UI_EXTRA_ORIGIN` to that address, without a slash at the end, and restart the server.
5. Open the address on the other device and press one harmless button.

Never use `tailscale funnel`, which puts the page on the public internet. These steps were not run for this skill. When a command differs, follow `tailscale serve --help`.
