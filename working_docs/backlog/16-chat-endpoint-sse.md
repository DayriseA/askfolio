# 16 — Chat endpoint and SSE protocol
**Status:** todo
**Depends on:** 12, 15
**Human required:** no
**Size:** L
## Goal
`POST /v1/chat` runs one agent turn end to end: full order of checks, server-side conversations, quota and budget accounting, the SSE transport and framing, the streaming policy with the mid-turn switch to buffered mode, validation through task 15, sources, persistence of the turn only after `message` is fully sent, spend ledger and question log rows, abort on disconnect and turn deadlines. A dev SSE client script exercises it live with R1.
## Governing documents
- `docs/03-api-contract.md` §2.1, §5 (conversation model), §6, §8 (transport, payloads, ordering, transcripts), §10, §11
- `docs/05-agent-runtime.md` §6 (streaming versus buffering), §7 (sources), §8 (turn persistence, question log, `finish`), §9 (ledger), §5.7 (observation after `done`)
- `docs/02-architecture.md` §8 (streaming policy, rewrite loop, sources)
- `docs/06-security-and-abuse.md` §4.4 (off-topic limit), §4.7 (abort, bounded streams, slots), §13 (streaming switch tests, kill switch)
- `AGENTS.md` rules 5, 6, 7, 10
- `00-spec-feedback.md` S22, S23 (off-topic detection and revocation)
## Scope
### In
- Route with the order of checks: origin → content type → body size → bearer token → `ChatRequest` schema with `normaliseVisitorText` and code-point limit (`413` above `ASKFOLIO_MAX_MESSAGE_CHARS`, `400` empty) → scope (`invalid_scope` against the pinned snapshot) → conversation (`not_found` for an unknown id of this session, `400 invalid_request` on scope mismatch, `409 conversation_limit`) → quotas (`ASKFOLIO_SESSION_MAX_MESSAGES` life, `ASKFOLIO_RATE_SESSION_PER_HOUR`, `ASKFOLIO_RATE_IP_PER_HOUR`, `ASKFOLIO_RATE_IP_PER_DAY`, slots) → budget gate → stream opens. Every accepted request counts one message whether or not it completes.
- SSE writer: headers immediately (`text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`, CORS), no compression, `: open\n\n` flushed, `: keepalive\n\n` every 15 s, `encodeSseEvent` framing, no `id:`/`retry:`, stream never outlives `ASKFOLIO_TURN_TIMEOUT_MS` + 10 s, `done` always last then end of body.
- Mode controller: buffered from the start for a private `project:<id>` scope; otherwise streamed (`delta` per text delta, `progress {stage:"exploring", tool, path}` per tool call between deltas) until `onTouch` reports a private project, then buffered for the rest of the turn (no further `delta`); buffered mode sends `exploring` per tool call, `writing` when the final step starts, `verifying` before each validation round, then `message`.
- `message { text, mode, validation }`; in streamed mode `text` equals the concatenated deltas (S22); `sources` per `docs/05` §7 (scope block file first unless the delivered text is a refusal; read files in first-read order; dedupe; max 50; kind, projectId, tier; empty on private-code refusal); `done { turnId, conversationId?, status }`.
- Persistence: one transaction after `message` was written successfully: create the conversation on first turn (`c_` + 128-bit base64url), two `conversation_messages` rows, `turns + 1`; nothing saved on `error` or disconnect; `done.conversationId` only when saved.
- Ledger rows per LLM and judge call (`agent`, `rewrite`, `judge`), including aborted calls (usage seen or `ceil(chars/3)` estimate); budget reservation released at the end.
- Question log row per turn: `kind: "chat"`, scope, normalised question, `answer_chars`, steps, tool calls, `touched_private`, judge verdict and probability, rewrites, pre-check flags, `finish` (`ok`, `step_limit`, `length`, `off_topic`, `client_abort`, `error`), `cost_usd`, `latency_ms`, model, `system_prompt_version`, `rubric_version`, `snapshot_version`.
- Off-topic: delivered text equal to the EN or FR off-topic sentence → `finish = 'off_topic'`, increment `session:<id>:offtopic`; at `ASKFOLIO_MAX_OFF_TOPIC_PER_SESSION` revoke the session (S23).
- Abort on disconnect: one `AbortController` per request wired to the LLM call, ripgrep, judge; spend recorded; nothing saved; slot released.
- Deadlines and failures after open: `error { code: "service_unavailable" | "internal_error", message }` then `done { status: "error" }`; mid-stream provider failure is not retried once deltas were sent.
- Observation mode hook after `done` (task 15).
- `scripts/dev/sse-client.mjs --url <base> --origin <origin> --scope <scope> --message <text> [--conversation <id>]`: creates a session with the dummy Turnstile token, posts the chat, prints one JSON line per event.
### Out (explicitly deferred to which task)
- `POST /v1/job-offer`: 17. Widget: 18.
## Deliverables
- `packages/service/src/routes/chat.ts`, `packages/service/src/sse/{writer,keepalive}.ts` (thin layer over `streamSSE`), `packages/service/src/chat/{turn,mode,sources,persist,question-log,off-topic}.ts`
- `packages/service/test/chat/*.test.ts` (mock model, judge fake, fixture snapshot, in-process HTTP client reading the stream)
- `scripts/dev/sse-client.mjs`
## Acceptance criteria
1. The event sequences of every row of `docs/03` §8.3 are produced and asserted by tests: streamed, buffered, switched mid-turn, refused, failure after open.
2. Streaming switch: a non-private scope turn that streams text, then reads a private file, emits no `delta` after that tool call and ends with a judged `message` (`mode: "buffered"`); a private `project:<id>` turn emits no `delta`; `progress` between deltas leaves `message.text` equal to the concatenated deltas.
3. First turn without `conversationId` returns `done.conversationId`; a turn ending in `error` or client abort writes no rows and a failed first turn creates no conversation; a scope change on an existing conversation is `400 invalid_request`.
4. The 41st turn of a conversation is `409 conversation_limit`; the 121st message of a session is `429` with `Retry-After` until session expiry.
5. Ledger at the budget refuses a new turn with `503 budget_exhausted` and `Retry-After` to 00:00 UTC (fake clock); a provider 402 mid-day does the same until midnight.
6. Client disconnect aborts the mock model and judge (abort observed), records spend, releases the slot, saves nothing, logs `finish = 'client_abort'`.
7. Sources match the §8.4 example shapes; for a private-code refusal `sources.files` is empty.
8. The tenth off-topic answer revokes the session; the next request is `401`.
9. Live (R1): with the service on a fixture store, `scripts/dev/sse-client.mjs` against scope `project:demo-public` prints `progress`/`delta` events, then `message` (`validation: "not_required"`), `sources`, `done` with `status: "ok"`.
## Verification
```bash
pnpm --filter @askfolio/service test -- chat
pnpm build
data=$(mktemp -d) && node scripts/dev/make-fixture-store.mjs "$data"
set -a; . ./.env; set +a
ASKFOLIO_ENV=development ASKFOLIO_DATA_DIR="$data" node packages/service/dist/main.js & pid=$!
node scripts/dev/sse-client.mjs --url http://localhost:8787 --origin http://localhost:5173 --scope project:demo-public --message "Which language is this project written in?"
kill -TERM $pid; wait $pid
pnpm lint && pnpm typecheck && pnpm test
```
## Notes for the implementer
- `onTouch` fires before the tool result goes back to the model (task 13); switch the mode there, not after the step.
- S09 answer: use Hono's `streamSSE` helper; write the `: open` and `: keepalive` comments and every event so the bytes match `docs/03` §8.1 exactly (one-line JSON `data:`, no `id:`/`retry:`), with an own 15 s keepalive timer; detect disconnects with `stream.onAbort`. "Fully sent" for persistence = the awaited write of the `message` event resolved without error.
- Release slots and the budget reservation in `finally`, including on abort and exceptions.
- S23 default: only exact EN/FR off-topic sentences (trimmed) count; other languages are not detected; revocation happens when the counter reaches the limit after the answer is delivered.
- The live call costs fractions of a cent with `ASKFOLIO_DAILY_BUDGET_USD` from `.env`.
- If the session runs out, split persistence and the question log into `16a`, keeping criteria 1-2 in this task.
## Execution notes
