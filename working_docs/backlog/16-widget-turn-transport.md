# 16 — Widget: one turn transport for the element and the client

**Status:** done
**Depends on:** 13
**Human required:** no
**Size:** M-L

Read `00-overview.md` first.

## Goal

The element (`packages/widget/src/lifecycle.ts`) and the headless client (`packages/widget/src/client.ts`)
share the low-level modules (health, session, Turnstile, HTTP and SSE reading, the resend decision, the
offer checks, the day-usage rule). The layer just above is written four times: sending a request with a
session and one resend, and reading a turn's stream to its outcome. Give that layer one implementation,
used by both. The two keep their own controller, as decision D13 requires.

## What is duplicated

- **Send with a session and one resend.** `client.ts` has it once (`#postWithSession`, a loop used for chat
  and offers). `lifecycle.ts` has it twice, recursively: `#runTurn` with `#turnFailure` and
  `#expireConversation` for chat, `#runOffer` with `#offerFailure` for offers.
- **Read the stream and decide how the turn ended.** `client.ts` has it twice (`#runMessage`, `#runOffer`,
  near copies of each other); `lifecycle.ts` has it twice (`#readTurn`, `#readOffer`). All four accumulate
  the same things (the text or the report, a refusal, the sources, the `done` payload, an error code) and
  apply the same rule: failed on an `error` event, on a missing `done`, or on no final message or report.
- **The copies have started to differ.** After a second `401` (the resend is refused too) the client drops
  the session; the element keeps the refused token, so its next send costs one more refused request before
  it renews. The client also treats `done.status === "error"` as a failure; the element does not read it
  (harmless only because the API always sends an `error` event first).
- The header of `client.ts` and the justification text of `size-budget.json` say the contract has one
  implementation shared by both, which overstates what is shared today.

## Governing documents

- `docs/decisions/D13-separate-project-widget-and-headless-client.md`: a state machine shared by the
  element and the client was rejected; a shared transport is the decision
- `docs/03-api-contract.md` sections 8.3 and 11 (terminal events, the one resend)
- `docs/08-widget.md` sections 5, 7 and 12; `docs/14-headless-client.md`
- `AGENTS.md` rules 1 and 13, and the exception for the client's restated public types

## Scope

### In

Two steps, each its own commit, the second only if the first went cleanly.

**Step 1: inside the client.** One collector for the stream of a turn, used by `#runMessage` and
`#runOffer`. It returns what was received (final text or report, refusal, sources, `done`, error code) and
the shared "did it fail" verdict.

**Step 2: shared by both.** A small module (for example `turn.ts`) with two functions:

- send with a session and one resend: ensure a session, take the send time just before the request, post,
  ask `resendPlan` on a failure, drop a refused session, drop the conversation, send once more;
- collect a turn: the collector of step 1, with a callback per event so that the element can react while
  the stream runs.

The element and the client call both. At the same time, align the two differences noted above on the
client's behaviour: a refused session is dropped even when the request is not resent, and
`done.status === "error"` counts as a failure.

Also in this task, because it is the same code: a session response without a readable `expiresAt` has two
behaviours today (the element carries on with a session it does not persist; the client discards it and
reports an `internal_error`), although the shared schema makes the field required. Check `expiresAt` in the
session guard (`src/session.ts`), so that such a response is the same malformed body for both, and remove
the two special branches.

### Out

- What stays outside the transport, in each controller: everything about the interface (rendering, the
  waking label, focus, announcements), persistence of the session, the generation counter that guards a
  conversation id written after `done`, the reset on a scope change, the client's mapping to its `Result`
  type.
- Running the element on `AskfolioClient` itself; splitting `lifecycle.ts` further: not retained.
- The public API of the client: no method, option, event or type changes; `askfolio-client.d.ts` stays
  byte-identical.

## Acceptance criteria

1. `resendPlan` is called from one place; the stream of a turn is read to its verdict in one place.
2. The send time is still taken per attempt, just before each request, and a turn is still resent at most
   once.
3. After a second `401` the element drops the session, asserted by a test in the element's family.
4. The waking label still watches the first request of the page, and only that one.
5. `askfolio-client.d.ts` and the example of `docs/14` are unchanged; the client still makes no request
   when it loads, throws nothing and rejects nothing (rule 1, D13): `test/client-boundary.test.ts`,
   `client-build.test.ts` and `client-types.test.ts` pass without edit.
6. The three bundles stay single files with no import and under their size budget (`pnpm build` runs the
   size check); the justification text of `size-budget.json` and the header of `client.ts` now describe
   what is true.
7. The element's and the client's turn tests (`turns`, `transcripts`, `job-offer`, `midnight`, `usage`,
   `client`, `client-transcripts`, `client-midnight`, `client-example`) pass; an assertion changes only
   where one of the two alignments above changes the behaviour, and the execution notes list each.
8. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- The shared module takes its dependencies as arguments (the session, how to ensure it, how to send): it
  holds no state of its own and knows nothing of the DOM.
- The client takes options from untyped page JavaScript and guards every one; the element does not need
  those guards in its bundle. Check the size report after step 2.
- If step 2 needs the element's controller to change shape beyond its four methods, stop after step 1 and
  the two alignments, and report.

## Execution notes

Done:

- `collectTurn(response, onEvent, signal)` in `src/stream.ts`, next to `readStream`: keeps the deltas
  joined, the last `message`, `result` report, `sources` and `done`, calls `onEvent(event, content)`
  for each event, and returns them with `end` and `failure` (null when delivered; else the `error`
  event's code, or `internal_error` on no `done`, `done.status === "error"`, or neither a message
  nor a report). The element's `#readTurn` and `#readOffer` and the client's `#runMessage` and
  `#runOffer` all read their stream with it; they keep only what they do with the events.
- `sendWithSession(session, conversationId, signal, { ensure, send, dropSession,
  expireConversation? })` in `src/resend.ts`, next to `resendPlan`, its only caller now. It holds
  the loop: ensure a session, take `sentAt` just before each request, post, ask `resendPlan`, drop a
  refused session on any `401`, call `expireConversation` before the resend of a request that
  carried a conversation, send once more. It returns `{ kind: "response" | "refused" | "no_session" }`
  or `"aborted"`. The element's `#runTurn`/`#turnFailure` and `#runOffer`/`#offerFailure` resend
  branches are gone (no more recursion); the client's `#postWithSession` is an adapter that maps the
  result to its `AskfolioError`.
- Both alignments are on the client's behaviour: the element now drops a refused session after a
  second `401` (new test in `test/turns.test.ts`, "after a second 401 the refused session is dropped:
  the next send starts with a new one"), and treats `done.status === "error"` as a failure.
- The header of `client.ts` now names the shared reading of a turn's stream and the shared send
  with its resend.
- `expiresAt` is checked by the session guard (`isSessionResponse` in `src/session.ts`): a session
  response whose `expiresAt` is missing or does not parse is the same malformed body as any other,
  `{ kind: "http", status: 201, code: "internal_error", retryAfter: null }`, and no session. The two
  special branches are gone: `Session.#create` no longer keeps a usable session with a null expiry,
  and the client's `#createSession` no longer discards it and builds the `internal_error` itself.
  The comments of `Session` that described the unreadable expiry went with them.
  `test/session.test.ts` "an unreadable expiry: a usable session that is not persisted" became "an
  unreadable expiry: a malformed body, internal_error, and no session" (`create` gives the failure
  instead of `{ ok: true }`, `bearer()` is null instead of the token, `onChange` is not called
  instead of once with `null`), and the file's header says the same; `test/client.test.ts` "a
  session response whose expiresAt cannot be parsed" passes unchanged through the shared guard. For
  the element such a response is now a session failure (`askfolio:error` `internal_error` with
  `httpStatus` 201, state `error`, Retry), where it carried on with an unpersisted session.
  For the client, the usage the malformed body carried is no longer recorded, and the Turnstile
  challenge is no longer removed, as for any other malformed session body.

Differently, with the reason:

- **Placement.** The two functions went into existing client modules, where their concept lives
  (the collector beside `readStream`, the send beside `resendPlan`), not a new `turn.ts`: a new
  client module would have needed an edit of `CLIENT_MODULES` in `test/client-boundary.test.ts`,
  which acceptance criterion 5 requires to pass without edit.
- **Two commits.** Step 1 (the collector inside the client) and step 2 are in one uncommitted tree;
  the collector was written directly as the shared function.
- **The size justification of `size-budget.json` was not edited.** Its entries are append-only, and
  its text ("one transport shared with the headless client (D13), not a second copy of it") is now
  true. See the sizes below.
- A chat caller still checks that the message is present after `failure === null`: a chat answer is
  a message, never a report, and the check also narrows the type. The client's offer path reads the
  report with a cast where the collector's verdict guarantees it.

Sizes (gzipped bytes, before → after): `askfolio-chat.js` 37886 → 38113 (+227, 232 bytes over the
validated threshold, inside the 2048-byte margin: a warning); `askfolio-client.js` 10207 → 10385
(+178); `askfolio-markdown.js` 16500 → 16500. Each bundle already held one copy of each surface's
code, so sharing removes no copy from either bundle; the generic collector (which keeps every
event for both kinds of turn), the `Sent` result and the callback objects cost more than the
duplicated lines they replace. Flatter result shapes saved only 10 to 40 bytes and read worse; they
were not kept.

Follow-ups:

- `resendPlan` still returns `new_session` or `drop_conversation`, which only `test/resend.test.ts`
  tells apart: `sendWithSession` needs only whether to resend, the session being dropped on any
  `401`.
- The element's job-offer `401` drops the session but keeps the conversation id, which belongs to
  the dropped session; the client drops both. The next chat send then costs a `404`/`401` and the
  one resend in the element.

