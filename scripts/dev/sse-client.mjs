#!/usr/bin/env node
// Development SSE client of the chat and job-offer endpoints (tasks 20 and 21,
// docs/03-api-contract.md §4.1, §6, §7, §8): creates a session with Cloudflare's dummy Turnstile
// token (accepted by the test secret only), posts one chat message or one job offer (a text file
// as pasted text, or a PDF file as a multipart upload), and prints one JSON line per event of the
// stream, decoded with the shared `SseParser` and checked against the shared event schemas. A
// `result` event is followed by a line saying whether its report passes `JobOfferReport`.
// Comments (`: open`, `: keepalive`) are not printed. The session token is never printed. Needs
// `pnpm build` first: it imports the built @askfolio/shared.
//
//   node scripts/dev/sse-client.mjs --url <base> --origin <origin> --scope <scope> \
//     --message <text> [--conversation <id>]
//   node scripts/dev/sse-client.mjs --url <base> --origin <origin> --job-offer-text <file>
//   node scripts/dev/sse-client.mjs --url <base> --origin <origin> --job-offer-pdf <file>
//
// Prints `{"status":<code>,"error":{…}}` and exits 1 when a request is refused before the stream;
// exits 0 once the stream ended with `done` (for a job offer, after a `result` whose report passes
// `JobOfferReport`), 1 otherwise, 2 on a usage error.

import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { decodeSseEvent, JobOfferReportSchema, SseParser } from "@askfolio/shared";

const USAGE = [
  "usage: node scripts/dev/sse-client.mjs --url <base> --origin <origin> --scope <scope> --message <text> [--conversation <id>]",
  "       node scripts/dev/sse-client.mjs --url <base> --origin <origin> (--job-offer-text <file> | --job-offer-pdf <file>)",
].join("\n");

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

/** The request of the chosen endpoint, with the session's bearer token. */
async function post(base, values, token) {
  const authorization = { Authorization: `Bearer ${token}` };
  const json = { Origin: values.origin, "Content-Type": "application/json", ...authorization };
  if (values["job-offer-text"] !== undefined) {
    const text = await readFile(values["job-offer-text"], "utf8");
    return fetch(`${base}/v1/job-offer`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ text }),
    });
  }
  if (values["job-offer-pdf"] !== undefined) {
    const path = values["job-offer-pdf"];
    const form = new FormData();
    form.set("file", new Blob([await readFile(path)], { type: "application/pdf" }), basename(path));
    // `fetch` writes the multipart Content-Type with its boundary.
    return fetch(`${base}/v1/job-offer`, {
      method: "POST",
      headers: { Origin: values.origin, ...authorization },
      body: form,
    });
  }
  return fetch(`${base}/v1/chat`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({
      scope: values.scope,
      message: values.message,
      ...(values.conversation === undefined ? {} : { conversationId: values.conversation }),
    }),
  });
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
        "job-offer-text": { type: "string" },
        "job-offer-pdf": { type: "string" },
      },
    }));
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    return 2;
  }
  const offers = [values["job-offer-text"], values["job-offer-pdf"]].filter((v) => v !== undefined);
  const chat = values.scope !== undefined || values.message !== undefined;
  const jobOffer = offers.length === 1;
  if (
    !values.url ||
    !values.origin ||
    offers.length > 1 ||
    (jobOffer && chat) ||
    (!jobOffer && (!values.scope || values.message === undefined))
  ) {
    console.error(USAGE);
    return 2;
  }
  const base = values.url.replace(/\/+$/, "");

  const session = await fetch(`${base}/v1/sessions`, {
    method: "POST",
    headers: { Origin: values.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ turnstileToken: DUMMY_TURNSTILE_TOKEN }),
  });
  if (session.status !== 201) return refusal(session);
  const { token } = await session.json();

  const response = await post(base, values, token);
  const type = response.headers.get("content-type") ?? "";
  if (response.status !== 200 || !type.startsWith("text/event-stream")) return refusal(response);

  const parser = new SseParser();
  let done = false;
  let validReport = false;
  const handle = (raw) => {
    const decoded = decodeSseEvent(raw);
    if (!decoded.ok) {
      print({ event: raw.event, invalid: decoded.reason });
      return;
    }
    print(decoded.event);
    if (decoded.event.event === "result") {
      validReport = JobOfferReportSchema.safeParse(decoded.event.data.report).success;
      print({ check: "JobOfferReport", ok: validReport });
    }
    if (decoded.event.event === "done") done = true;
  };
  const reader = response.body.getReader();
  for (;;) {
    const { done: ended, value } = await reader.read();
    if (ended) break;
    for (const raw of parser.push(value)) handle(raw);
  }
  for (const raw of parser.end()) handle(raw);
  return done && (!jobOffer || validReport) ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`sse-client: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
