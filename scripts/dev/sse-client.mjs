#!/usr/bin/env node
// Development SSE client of the chat endpoint (task 20, docs/03-api-contract.md §4.1, §6, §8):
// creates a session with Cloudflare's dummy Turnstile token (accepted by the test secret only),
// posts one chat message, and prints one JSON line per event of the stream, decoded with the
// shared `SseParser` and checked against the shared event schemas. Comments (`: open`,
// `: keepalive`) are not printed. The session token is never printed. Needs `pnpm build` first:
// it imports the built @askfolio/shared.
//
//   node scripts/dev/sse-client.mjs --url <base> --origin <origin> --scope <scope> \
//     --message <text> [--conversation <id>]
//
// Prints `{"status":<code>,"error":{…}}` and exits 1 when a request is refused before the stream;
// exits 0 once the stream ended with `done`, 1 otherwise, 2 on a usage error.

import { parseArgs } from "node:util";
import { decodeSseEvent, SseParser } from "@askfolio/shared";

const USAGE =
  "usage: node scripts/dev/sse-client.mjs --url <base> --origin <origin> --scope <scope> --message <text> [--conversation <id>]";

/** Cloudflare's dummy token, accepted only by the test secrets (docs/03 §4.3). */
const DUMMY_TURNSTILE_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";

function print(line) {
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

async function refusal(response) {
  let error = null;
  try {
    error = (await response.json()).error ?? null;
  } catch {
    error = null;
  }
  print({ status: response.status, error });
  return 1;
}

async function main() {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        url: { type: "string" },
        origin: { type: "string" },
        scope: { type: "string" },
        message: { type: "string" },
        conversation: { type: "string" },
      },
    }));
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    return 2;
  }
  if (!values.url || !values.origin || !values.scope || values.message === undefined) {
    console.error(USAGE);
    return 2;
  }
  const base = values.url.replace(/\/+$/, "");
  const json = { Origin: values.origin, "Content-Type": "application/json" };

  const session = await fetch(`${base}/v1/sessions`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({ turnstileToken: DUMMY_TURNSTILE_TOKEN }),
  });
  if (session.status !== 201) return refusal(session);
  const { token } = await session.json();

  const chat = await fetch(`${base}/v1/chat`, {
    method: "POST",
    headers: { ...json, Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      scope: values.scope,
      message: values.message,
      ...(values.conversation === undefined ? {} : { conversationId: values.conversation }),
    }),
  });
  const type = chat.headers.get("content-type") ?? "";
  if (chat.status !== 200 || !type.startsWith("text/event-stream")) return refusal(chat);

  const parser = new SseParser();
  let done = false;
  const handle = (raw) => {
    const decoded = decodeSseEvent(raw);
    if (!decoded.ok) {
      print({ event: raw.event, invalid: decoded.reason });
      return;
    }
    print(decoded.event);
    if (decoded.event.event === "done") done = true;
  };
  const reader = chat.body.getReader();
  for (;;) {
    const { done: ended, value } = await reader.read();
    if (ended) break;
    for (const raw of parser.push(value)) handle(raw);
  }
  for (const raw of parser.end()) handle(raw);
  return done ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`sse-client: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
