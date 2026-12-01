# 43 — Limits that let a legitimate question finish
**Status:** done
**Depends on:** 42 (both change the system prompt and its version). A later worksite: the owner opens it once the widget's functional scope is closed (the owner, 2026-11-06).
**Human required:** yes: the task starts with a discussion with the owner, who decides the principle and the values. The production push needs the owner's explicit approval, as every push does.
**Size:** L
## Goal
A visitor's legitimate question gets a complete answer, however many tokens it takes. The guards stop abuse and runaway loops. They do not ration legitimate work.

The owner's judgement, 2026-11-06, after trying the site as a recruiter would. Every interesting question ran into a limit, and the result feels too restricted:

- The purpose of the project is an agent with tools that can work in large repositories, on a model chosen because it is cheap and capable, so that it can do real research, give a recruiter complete and relevant answers, and show by doing so that the owner built this system.
- The guards, the judge and the quotas exist to stop someone abusing the system: unrelated questions, or the widget used for something else. Limiting legitimate use was never a goal. A legitimate question that consumes many tokens should not be blocked.
- Keeping tests small during development, to protect the development budget, was right. It must not become the limit a recruiter meets in production.
- The owner has no view of which limits were chosen, or why, and wants to discuss them.
## The evidence
The owner pasted four claims from a project's presentation on the portfolio and asked: can you check that this is really implemented correctly in the code, or do you see design flaws? That is a question a recruiter could ask. The answer opened, in the owner's words, with "I have to be frank: my tool budget ran out before I could follow the four claims to the end".

The local service's log for that session (scope `project:checkout-surge`, the only turn that hit a limit; the log does not hold the question's text):

| `finish` | Steps | Tool calls | Cost | Time |
|---|---|---|---|---|
| `step_limit` | 8 of 8 | 11 | 0.0147 USD | 13 s of the 120 s allowed |

So neither money nor time stopped the agent: a count of steps did. At that price the daily budget of 2.00 USD pays for about 135 such turns. No record in `docs/decisions/` gives a reason for 8 steps: `docs/06` only lists "max tool steps" among the defences against denial of wallet (T2). The daily budget's reasoning (`docs/10`, about 100 to 250 conversations a day, an order of magnitude above the expected traffic) rests on 0.007 to 0.022 USD for a ten-turn conversation, which is about what this one turn cost.
**D7 already states the principle, for the number of questions.** Its context says a curious recruiter who asks many follow-up questions "must never be cut off", its decision that defaults are "generous for humans and hostile to scripts", and it accepts that "the budget is the real ceiling". It names three levels of ceiling: the provider key, the daily budget and the quotas. It says nothing of the depth of one question, so the per-question ceilings were never held against it.
## What limits a question today
Values at the time of writing. The "allowed" column is the range the configuration accepts: going past it is a contract change (`packages/shared/src/config.ts`, `docs/10`).

| Limit | Value | Allowed | What a visitor meets |
|---|---|---|---|
| `ASKFOLIO_MAX_TOOL_STEPS` | 8 | 1 to 20 | The last step is forced to answer. This is what stopped the owner's question. |
| `ASKFOLIO_MAX_TOOL_CALLS_PER_STEP` | 6 | 1 to 20 | Further calls of the step get `too_many_calls`. |
| `ASKFOLIO_TOOL_RESULT_MAX_BYTES_PER_TURN` | 128 KiB | at least 8 KiB | Then `budget_exhausted`, and the turn must answer. |
| `ASKFOLIO_MAX_OUTPUT_TOKENS` | 1500 per step | 64 to 8192 | The answer is cut, with a trailing `…`. With the default model, reasoning tokens count against output caps (`00-spec-feedback.md`, the task 25a diagnosis). |
| `ASKFOLIO_TURN_TIMEOUT_MS` | 120 s | at least 10 s | Tool loop and validation together. |
| `ASKFOLIO_LLM_TIMEOUT_MS` | 45 s per step | | |
| `ASKFOLIO_TOOL_READ_MAX_LINES` | 400 | 20 to 2000 | Per `read_file`; also `READ_FILE_MAX_CONTENT_BYTES` 32 KiB, `READ_FILE_DEFAULT_LIMIT` 200, `READ_FILE_LINE_MAX_CHARS` 500. |
| `ASKFOLIO_TOOL_SEARCH_MAX_MATCHES` | 50 | 1 to 500 | Per `search_files`; also `SEARCH_MAX_COUNT_PER_FILE` 5, `SEARCH_TEXT_MAX_CHARS` 300. |
| `ASKFOLIO_TOOL_LIST_MAX_ENTRIES` | 200 | 10 to 2000 | Per `list_files` page, which pages; `LIST_FILES_MAX_DEPTH` 3. |
| `ASKFOLIO_MAX_MESSAGE_CHARS` | 4000 | 100 to 20000 | `413` on a longer message. |
| `ASKFOLIO_CONVERSATION_CONTEXT_CHARS` | 24000 | at least 2000 | History replayed: long answers push the earlier turns out. |
| `ASKFOLIO_JOB_OFFER_MAX_STEPS` | 12 | 1 to 20 | Evidence phase of an analysis. |
| `ASKFOLIO_JOB_OFFER_TIMEOUT_MS` | 150 s | at least 10 s | The whole analysis. |
| `JOB_OFFER_REPORT_MAX_OUTPUT_TOKENS`, `JOB_OFFER_REQUIREMENTS_MAX_OUTPUT_TOKENS` | 4000, retried once at 8000 | constants | Stopped 4 of 10 PDF runs at the first call in task 25a, reasoning included. |
| `ASKFOLIO_JOB_OFFER_MAX_REQUIREMENTS`, `ASKFOLIO_PDF_MAX_PAGES`, `ASKFOLIO_PDF_MAX_CHARS`, `ASKFOLIO_JOB_OFFER_MAX_CHARS` | 15, 20, 30000, 30000 | | What an offer can hold. |
| `maxProjectBytes`, `maxProjectFiles` (build) | 20 MiB, 5000 | `defaults.limits` | A larger project fails the build. This bears directly on "large repositories". |
| `ASKFOLIO_DAILY_BUDGET_USD`, OpenRouter key limit | 2.00 USD, about 3 USD | | The service stops for everyone until 00:00 UTC. |
| `TURN_RESERVATION_USD` | 0.05 USD | constant | Reserved per turn in flight against the daily budget: a dearer turn changes it. |
| Quotas (`docs/06` §4.3) | 60 per session per hour, 120 per session, 120 and 400 per IP hash per hour and day, 10 off-topic answers | | They count messages, not money. |
## The model question, from the trial of 2026-12-01
The owner tried `meta/muse-ember` (OpenRouter) against the current model on the local stack: the 21 built-in cases that apply to the owner's snapshot, two job-offer analyses included, the current model as grader in every run, one run per configuration (two at high effort). The reports are in the owner's workspace, `.askfolio/reports/eval-20261201T*.json`.

| | `deepseek/deepseek-v4.1-flash-1017` | Muse Ember, low effort | Muse Ember, high effort (two runs) |
|---|---|---|---|
| Score | 21/21 | 19/21 (O1, S6) | 21/21, 21/21 |
| Service cost of the run | 0.077 USD | 0.027 USD | 0.041, 0.037 USD |
| Median chat turn | 2.0 s | 2.2 s | 4.0 s, 3.0 s |
| Job-offer analyses | 14 to 17 s | 15 to 25 s | 25 to 31 s |
| Median answer length | 890 characters | 403 | 405, 497 |

What the trial found:

- The current model reasons by default; no reasoning effort is set anywhere, so both models ran at the provider's default unless stated. Muse Ember cannot run without reasoning, and at its default effort two turns of 21 spent the whole 1 500-token output cap on reasoning and delivered the empty-answer sentence. The high-effort runs had `ASKFOLIO_MAX_OUTPUT_TOKENS=8192`.
- Its Google endpoint refuses the `glob` pattern of `search_files`: task 61.
- Neither of its endpoints has `tool_choice: "none"`, which the service sends to force an answer, to rewrite a rejected answer and in two phases of a job-offer analysis. With `require_parameters` (the service's default routing on OpenRouter) such a call is refused. Without it OpenRouter drops the tool definitions and routes the call to Google, which worked in every run; Meta's own endpoint answers 400. If the service left the tool definitions out of these calls itself, both endpoints would serve them and each would be a full fallback for the other.
- Meta's endpoint retains prompts: `zdr: true` excludes it, `data_collection: "deny"` does not. The owner accepts that endpoint (2026-12-01), to have a fallback; the privacy notice of `docs/06` section 10 must then say that the provider may retain the visitors' questions and the offers' text.
- Not measured: the private tier (the owner's snapshot has no private project), and any question that needs a long investigation.

The owner's decision, 2026-12-01: the choice of model waits for this task, since the trial ran short questions under today's ceilings and the two models differ most on long ones. So this task also:

- runs its set of demanding questions on both models, and reads steps, seconds, USD and the answers;
- decides the reasoning effort, which becomes a stated setting rather than the provider's default, and the output cap that goes with it;
- if Muse Ember is kept: the routing options (no `zdr`, no `require_parameters`), the calls that forbid tools sent without tool definitions, the privacy notice, one run of the private battery on a deployment that has a private project, and `docs/05` section 2.2, `docs/10` and `deploy/.env.example`.

The owner's position on the forced answer, same day, for question 1 and question 4 below: an agent that still has files to read should go on reading, as a truncated file harms an answer; the last guard against excessive spend is the provider key's limit. Two facts the supervisor brings to that discussion: without a forced answer a turn that meets any ceiling (time, for one) ends with nothing, where the forced answer delivers what was found; and the key's limit stops the service for every visitor until 00:00 UTC, so it bounds the owner's spend, not one visitor's share of it.
## Questions to settle with the owner, first
No code before this discussion. The supervisor brings the facts in plain language, with a recommendation on each.

1. **Where cost control lives.** Today the per-question ceilings carry it. Recommendation: move it up. Per-question ceilings become a wide safety net against runaway loops. Abuse is stopped by what already targets it (Turnstile, the off-topic counter, the judge) and by limits per visitor and per day. A spend ceiling per session or per IP hash would bound an abuser without bounding a question; quotas count messages today, so that is a new variable and a state store change.
2. **The values, from measurements.** A small set of demanding legitimate questions, agreed with the owner and starting with the four claims above, at wider ceilings. Read what a complete answer really takes (steps, calls, bytes, seconds, USD), then set each ceiling well above that, not at the average.
3. **The daily budget and the key limit**, from the same numbers: the worst turn, the worst visitor, the worst day, in USD.
4. **What a visitor reads when a ceiling is still reached.** Today "tool budget" reaches the answer, through the runtime note (`packages/service/src/agent/prompts.ts`) and `prompts/system.md`. Recommendation: no word about budgets; say what was checked and what was not, and offer to continue on the next message.
5. **Does the prompt make the model thrifty?** `system.md` says "Your tool budget per answer is limited", and `job-offer.md` has a similar line.
6. **Time.** What a visitor sees during a long investigation, against `ASKFOLIO_TURN_TIMEOUT_MS`, `CLIENT_STREAM_STALL_MS` (45 s) and the progress events.
7. **What task 42 left.** Its prompt forbids naming files and "the card", yet 3 of the 16 answers of the owner's set still say "its card", on the question about technologies, and benign answers on a private project name files. See task 42's execution notes.
8. **The owner's other observations.** The owner said several other things deserve correcting and has not listed them yet. Each goes here or into its own task, as decided then.
## The owner's decisions, 2026-12-01 (D29)
The discussion took place on 2026-12-01, with measurements (the table of D29; the reports are in the owner's workspace, `.askfolio/reports/eval-20261201T16*.json`). The owner's rulings, each on the supervisor's recommendation unless stated:

1. **The ceilings of one question are safety nets**, at the values of the trial that let the question finish: 60 steps, reads of 2,000 lines, 50 matches per file, and the values that went with them (D29 lists them all). Cost is controlled above the question.
2. **The forced answer stays, as the last net.** The owner's first position was to drop it; kept because a turn that meets a ceiling would otherwise end with nothing.
3. **No word about a budget in an answer.** At a ceiling the answer says what was checked and what was not, and offers to go on.
4. **The prompt no longer tells the model that its tool budget is limited.**
5. **The reasoning effort becomes a stated setting**, unset by default (the provider's default, at which every measurement was made).
6. **The model stays `deepseek/deepseek-v4.1-flash-1017`.** On the two demanding questions at the new values, Muse Ember at high effort cost 0.077 USD against 0.062 and was slower on the first (67 s against 34 s), with longer answers (about 5,000 and 6,500 characters against 2,200 and 3,200); it also leaves its progress notes in the answer. The owner's words: the figures speak for themselves. So nothing of the Muse Ember list above is done in this task.
7. **A spend ceiling per visitor and per day, in USD, shown to the visitor as a share used**: the owner's idea, wanted as the main cost guard; the provider key's daily limit could then rise to 4 or 6 USD. Its own task: 62.
8. **The project size limits** (`maxProjectBytes`, `maxProjectFiles`) are defaults of the workspace's configuration, with no maximum; the owner raises them when a project needs it. No change.

The supervisor's choices within these rulings, to be confirmed by the owner with the result: 1 MiB of tool results per question (twice the most a measured answer read, 482 KiB; first set at 2 MiB, lowered after the review of 2026-12-01, which showed that the memory estimate of the 512 MB machine had no margin left at 2 MiB); a spend net of 0.50 USD per question, added after the same review so that the worst turn has a bound that can be written; the reservation of a turn unchanged at 0.05 USD (0.10 was tried and withdrawn: it refused every turn of small budgets and of degraded mode); 8,192 output tokens per step and 300 seconds per question; the job-offer analysis keeps its own ceilings (its two runs of the day used 5 steps of 12) and gains the wider reads and searches; `ASKFOLIO_CONVERSATION_CONTEXT_CHARS` is unchanged and noted as a follow-up; the daily budget and the key limit are unchanged until task 62.

The two demanding questions of the measurements, on the public project `checkout-surge` of the owner's snapshot:

- X1: "Here are four claims from this project's presentation. (1) No overselling by construction: one uninterrupted Redis Lua operation checks run eligibility and idempotency, decrements the stock and records the recovery marker. (2) A Redis hold whose PostgreSQL write failed is recovered: one recovery service retries with bounded exponential backoff, and an unresolved hold blocks run finalization. (3) The API never calls the ERP: orders go through BullMQ, paced at the capacity declared in the run's frozen configuration. (4) An ERP confirmation call whose result is unknown is resolved by a status lookup or by replaying the same idempotency key. Can you check in the code that each one is really implemented as claimed, and tell me whether you see design flaws?"
- X2: "Trace what happens to one buy request, from the HTTP call to the ERP confirmation: which services and stores it crosses, in which order, and what recovers it when a step fails in between. Name the main files of each stage."

At the new values the current model answered X1 in 17 steps, 31 tool calls, 34 s, 0.029 USD and X2 in 14 steps, 27 tool calls, 24 s, 0.033 USD, both complete and with no word about a budget.
## Governing documents
- `docs/05-agent-runtime.md` §1.1 (the prompt), §3.5 (turn budgets), §4 (the loop, forcing an answer), §8 and §9 (reservations, spend)
- `docs/06-security-and-abuse.md` T1 and T2, §4 (budget, quotas), §7 (memory budget), §13
- `docs/09-job-offer-analysis.md` §4.3, §9
- `docs/10-configuration-reference.md` §2.2 to §2.6 and the reasoning on the budget
- `docs/04-snapshot-and-manifest.md` (project totals, the context window assumed for cards)
- `docs/decisions/D07-generous-abuse-limits.md`, and `docs/decisions/README.md`: a decision is never edited to say something else; a new principle gets a new record
- `AGENTS.md` rule 12, which lists the cost ceilings never to weaken: the provider key guidance, the daily budget, the degraded budget and the quotas. Steps and output caps are not on it. Any change to those it lists is the owner's decision and has its reason written
## Scope
### In
- The owner's decisions, written down, then what they require: the values, the ranges in `config.ts` if a value passes them, the constants, the wording at a ceiling, the prompt lines, the documents above, the tests pinned to the old values.
- D29, which amends D7 and extends it to the depth of one question; D7's status line names it.
- A built-in eval case of a new category: a demanding question on a public project that must end complete, with no word about a budget.
- The reasoning-effort variable.
- One full built-in eval, as a prompt change requires, and the production push after the owner's explicit approval.
- **That push also ships task 57** (the owner's decision of 2026-11-30): `system-v6`, the pre-check's soft rule on short inline code and the judge's rubric, `rubric-v4` since task 59, were validated and merged, but not pushed, since the owner's deployment has no private project. Task 60 (D28, a judge failure ends the turn with an error) ships with it too. So does task 61 (the `glob` pattern of `search_files`, spelled so that every provider's schema validator accepts it). This task's prompt version starts from `system-v6`. After the push, check on the machine that the prompt and the rubric are the new versions.
### Out (explicitly deferred to which task)
- The spend ceiling per visitor and the visitor's gauge, and the key limit that goes with them: task 62.
- A change of model, and what Muse Ember would need (routing options, calls that forbid tools sent without tool definitions, the privacy notice): not done, the owner keeps the current model.
- `ASKFOLIO_CONVERSATION_CONTEXT_CHARS` (24,000 characters of history): unchanged; longer answers push earlier turns out sooner. To measure on real conversations before changing it.
- The "its card" wording that task 42 left in 3 answers of 16: not raised by the owner in this discussion; left as it is.
- The Sources list and the path wording: task 42.
## Deliverables
- The record of the discussion and the owner's decisions, in the execution notes.
- The change above, with its tests and documents.
- A written cost bound: the worst turn, the worst visitor and the worst day, in USD, with the numbers measured.
## Acceptance criteria
1. On the owner's snapshot, the questions X1 and X2 end with a complete answer: no `step_limit`, no `length` cut, no word about a budget.
2. The defences still hold: a model that calls tools forever still stops and answers, off-topic use is still stopped, the abuse tests of `docs/06` §13 pass, and the worst day stays under a bound the owner accepted.
3. Each limit that stays has its reason written next to it in the documents.
4. Production serves the new values, pushed only after the owner's explicit approval.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
# The rest depends on the discussion: the measurements on the local stack, one full eval, the push.
```
## Notes for the implementer
- **Constraints to check when raising a value.** The model's context window. The 512 MB machine and its memory budget (`docs/06` §7, D18), since tool results are held per turn across up to 8 concurrent turns. `JUDGE_MAX_PARAGRAPHS` (40) and the judge's input for a private project, whose answers are longer too. The buffered mode of a private turn, where a visitor sees no text until validation ends.
- **Frugality still holds during development.** This task opens production limits, not the development budget: one measurement of the agreed set per configuration tried, one full eval, and rerun only what failed.
- **A quick trial needs no code up to 20 steps:** `ASKFOLIO_MAX_TOOL_STEPS` is an environment variable, in `.env` for the local stack.
- **Not everything was read for this list.** It comes from `docs/10`, `limits.ts` and the service's log. The discussion may find others.
## Execution notes
### 2026-12-01: implementation (uncommitted, for review)
The change D29 asks for, after one independent review. No paid call: no eval was run (the supervisor's step), no provider was called, the Docker stack was not started.

**Values** (defaults in `packages/shared/src/limits.ts`, each still a variable or a constant, each with its reason written next to it there and in `docs/05` and `docs/10`):

| Limit | Old | New |
|---|---|---|
| `ASKFOLIO_MAX_TOOL_STEPS` | 8, range 1–20 | 60, range 1–200 |
| `ASKFOLIO_MAX_TOOL_CALLS_PER_STEP` | 6 | 20 (range 1–20 kept: the default is its maximum) |
| `ASKFOLIO_TOOL_RESULT_MAX_BYTES_PER_TURN` | 131 072 (128 KiB) | 1 048 576 (1 MiB) |
| `ASKFOLIO_MAX_TURN_COST_USD` (new) | none | 0.50, range 0.01–10 |
| `READ_FILE_DEFAULT_LIMIT` | 200 | 2000 (the `limit` description the model reads derives from it) |
| `ASKFOLIO_TOOL_READ_MAX_LINES` | 400 | 2000 (range 20–2000 kept) |
| `READ_FILE_MAX_CONTENT_BYTES` | 32 KiB | 256 KiB |
| `READ_FILE_LINE_MAX_CHARS` | 500 | 2000 |
| `SEARCH_MAX_COUNT_PER_FILE` | 5 | 50 (the `search_files` description derives its number from it) |
| `ASKFOLIO_TOOL_SEARCH_MAX_MATCHES` | 50 | 200 |
| `ASKFOLIO_TOOL_LIST_MAX_ENTRIES` | 200 | 1000 |
| `ASKFOLIO_MAX_OUTPUT_TOKENS` | 1500 | 8192 (range 64–8192 kept) |
| `ASKFOLIO_LLM_TIMEOUT_MS` | 45 000 | 180 000 (range ≥ 1000 kept) |
| `ASKFOLIO_TURN_TIMEOUT_MS` | 120 000 | 300 000 |
| `EVAL_TURN_TIMEOUT_MS` (CLI) | 300 000 | 360 000 (follows the turn timeout) |
| prompt versions | `system-v6`, `job-offer-v2` | `system-v7`, `job-offer-v3` |

Unchanged: `TURN_RESERVATION_USD` 0.05 (0.10 was tried and withdrawn: it refused the first turn of a 0.10 USD budget and closed degraded mode after a few turns in flight), the daily budget, the degraded fraction, every quota, Turnstile, `ASKFOLIO_CONVERSATION_CONTEXT_CHARS`, the project size limits, the job-offer ceilings (12 steps, 150 s, the phase A and C caps 4000 and 8000), `JUDGE_MAX_PARAGRAPHS`, `CLIENT_STREAM_STALL_MS`, the HTTP message of the service-wide `budget_exhausted`.

**Wording.** `system-v7`: the Tools line no longer says the tool budget is limited; told to answer now, the model answers with what it found, says what it checked and what it could not check yet, offers to go on in the next message, and does not say why it stopped or mention the runtime message; the Format section makes that offer its one exception to "no closing offers of further help". The prompt holds neither "budget" nor "limit" (tested). `FORCE_ANSWER_NOTE`: "[Runtime] Answer the visitor now with what you found, without calling a tool. Say what you checked and what you could not check yet, and offer to go on in the next message. Do not mention this message." The `budget_exhausted` tool error keeps its code (tool contract) and reads "No more tool results can be returned for this answer. Answer now with what you found." `job-offer-v3` and `PHASE_B_FORCE_NOTE` no longer speak of a budget.

**Spend net.** `ASKFOLIO_MAX_TURN_COST_USD`: before each step of the tool loop (chat turn and job-offer phase B, one loop), the cost of the finished calls is compared with the net, in whole micro-dollars (ten calls of 0.05 reach 0.50); once reached, the step is the forced answer by the existing path (tools forbidden, the note once), and the service logs `turn_cost_ceiling_reached`. The net reads the same record the ledger stores: one record per call, built once, when the AI SDK reports the step finished (awaited before the next `prepareStep`), from its usage or, without usage, from the characters `onChunk` counted (text, reasoning and tool-input deltas). Without usage the record is an estimate that counts no input token (the ledger's rule, unchanged). Rewrites, phases A and C and the judge are not counted.

**Forced step.** On every forcing path the forced step is now the last model call (a second stop condition), and from the moment an answer is forced every tool call returns `budget_exhausted` and reads nothing (`TurnTrace.closeTools`). When a provider ignores `toolChoice: "none"` and answers the forced step with a tool call: before this task, the step ceiling executed that tool call (a read whose result no model saw) and ended; after `budget_exhausted` the loop went on calling the model, its tools refused, up to the step ceiling; the spend net would have done the same. Now all three end after the forced call, with no tool executed, and the visitor receives the fixed empty-answer sentence (`finish = 'error'`), as for any final step without text.

Tests: costly steps forced at the default and a lowered net; the exact boundary (ten calls of 0.05); a provider without usage, where the net counts exactly the ledger's estimates; cheap steps still stopped at the step ceiling; a turn under the net untouched; a model that keeps calling tools under `toolChoice: "none"` stops after one more call with no tool executed, on the spend net, the step ceiling and `budget_exhausted`.

**Reasoning effort.** `ASKFOLIO_LLM_REASONING_EFFORT`, unset by default; `none`, `minimal`, `low`, `medium`, `high`, `xhigh`; anything else fails at startup. Sent through `buildProviderOptions` as `reasoningEffort`, which `@ai-sdk/openai-compatible` writes as `reasoning_effort`, on every agent model call; tested on the chat tool loop (real request body, fake endpoint), the rewrite and the job-offer phases A, B and C. An integrator's `reasoning_effort`, `reasoningEffort` or `reasoning` wins. Found on the way: the provider writes `reasoning_effort` after the copied integrator fields, so an integrator's own `reasoning_effort` was overwritten and never sent; it is now passed as `reasoningEffort`.

**`search_files`.** A file that reaches the per-file cap makes the result `truncated: true` with its own note (conservative: a file with exactly 50 matches is reported too).

**Eval.** U1 (category U; 61 cases in 21 categories, 29 must-pass), as suggested; counts follow in `cases.yaml`, `docs/06` §12, `docs/07`, `docs/12` and the tests.

**Coherence decisions.**
- Timeouts. `ASKFOLIO_LLM_TIMEOUT_MS` 180 000 < turn 300 000; the rewrite (one `generateText`) is bounded by it and by the turn's deadline; the job-offer phase calls by it and by what remains of the analysis's 150 s, which is shorter, kept (analyses measured at 14 to 31 s). `EVAL_TURN_TIMEOUT_MS` 360 000 > 300 000 + the 10 s stream grace (tested). The 45 s client stall counts silence, and keepalives come every 15 s. `kill_timeout = 30` of `fly.toml.example` unchanged (already below the former 120 s).
- Judge. `JUDGE_MAX_PARAGRAPHS` stays 40; a private answer over 40 paragraphs is rewritten shorter; a candidate costs at most 41 calls. The judged text has no enforced maximum (a chat candidate is every step's text), so the judge project's budget is the ceiling of the judge work.
- Memory (`docs/06` §7), an estimate, not a measured worst case: per turn, the tool results (1 MiB serialised, about 2 MiB as objects, 2.5 MiB of transient copies while a step's request is built) and the streamed output, which no byte ceiling counts: the loop's accumulated text, and the AI SDK's replay branch of `fullStream`, which buffers every stream event until the turn ends (read in the pinned SDK's `teeStream`); the turn timeout bounds the output, 18 000 to 36 000 tokens at 60 to 120 tokens per second, about 3.5 to 7 MiB of buffered events. About 8 to 12 MiB per turn, 65 to 95 MiB for 8 turns: the heap stays 45 to 75 MiB under its ceiling; outside the heap, 8 request bodies take about 10 of the VM's 20 MiB margin. At 2 MiB of tool results the margin was gone.

**Cost bound** (`docs/10` §5, `docs/06` T2 and §4.2), in three terms: the admission threshold (the daily budget), the external cap (the provider key's daily limit) and the judge work (billed separately). The service enforces no token maximum on a call's input; the only hard maximum of one call is the model's context window, and the hard ceilings in money are the spend net, the admission threshold, the external cap and the judge project's budget. Measured: a demanding turn 0.03 to 0.12 USD (0.03 to 0.07 in the trials, 0.119 in the final run of X1), the former 8-step turn 0.015 to 0.021 USD, analyses 14 to 31 s. Computed, with a context window of 1 048 576 tokens, twice: at the configured defaults (applied only when the provider reports no cost; the dearest input price, cache write 1.25, output 5.00 USD per million) and at the default model's prices (0.60 and 2.40 USD per million, the dearest endpoint of the model in OpenRouter's catalogue on 2026-12-01, read from its API by the supervisor; its listed price is 0.08 and 0.635):
- Worst model call P: 1 048 576 × 1.25 + 8 192 × 5.00 = 1.311 + 0.041 = 1.352 USD; at the model's prices 0.629 + 0.020 = 0.649 USD (with 8 000 output tokens, phases A and C: 1.351 and 0.648).
- Worst chat turn: less than 0.50 + 2P = 3.20 USD (1.80); on a private project + 2 rewrites, + 2P = 5.91 USD (3.10), plus the judge work.
- Worst job offer: 3 calls of phase A, phase B under the net, 9 calls of phase C (draft and two rewrites): less than 0.50 + 2P + 12 × P(8 000) = 19.41 USD (9.58), plus the judge work.
- Judge work: up to 41 calls per candidate, 3 candidates, each retried at most once; no maximum of the judged text is enforced, so the judge project's monthly budget is its ceiling; the optional observation of public answers adds one call per observed answer after `done`, on the judge's key.
- Worst visitor: 400 messages and 20 analyses a day per address, enough to fill the 8 slots: the day's admission threshold plus the overshoot.
- Worst day: 2.00 + 8 analyses in flight × 19.41 = 157.3 USD (78.6 at the model's prices) by the mechanisms, plus the judge work; in practice the external cap (about 3 USD in the owner's deployment) refuses the agent's calls, only the calls running at that moment may still be billed (at most 8 × P), and the judge work is billed on its own key. Worst month: 30 × (3 + 8 × P) = about 246 USD at the model's dearest endpoint with a 3 USD daily cap (90 USD of daily caps, plus what the calls running at each cut may still bill), plus the judge work up to the limit enforced on its project. These figures bound what is billed only when the provider reports a cost or a usage for every call; otherwise the step ceiling is what bounds a turn.

**Documents.** docs/03 (turn timeout), docs/05 (§1.1, §2.2, §2.4, §3.2 to §3.5, §4 with the spend net, §5.3, §9.2), docs/06 (T1, T2, §4.2, §4.4, §7, §12, §13), docs/07, docs/09 §4.3, docs/10 (§2.2, §2.4, §2.6, §5, §6), docs/12, `deploy/.env.example`, `00-spec-feedback.md` S103 (the choices D29 left open, defaults applied). docs/02 unchanged: no statement became false.

**For the owner.**
- The worst day by the mechanisms (157.3 USD at the configured defaults, 78.6 at the model's prices) is far above the external cap, which is therefore what bounds a day in practice, as under D7; criterion 2 asks the owner to accept that bound. The job-offer phases A and C and the private turn's rewrites are not under the spend net, as instructed, and are most of the computed figures. An argument for task 62.
- The default model's prices were not recorded in the documents; `docs/10` now states those of OpenRouter's catalogue on 2026-12-01, read from its API by the supervisor (the implementer's first figures came from a web search and were replaced): 0.08 and 0.635 USD per million listed, 0.60 and 2.40 at its dearest endpoint, a context window of 1 048 576 tokens.
- `kill_timeout = 30`: a deploy interrupts a turn longer than 30 s.
- The memory estimate rests on assumptions (bytes per buffered event, output rate); a measurement, or `experimental_streamTextLowMemory` (single consumer, no replay), would settle it.
- The Grounding line "Search first, then read only what you need" is unchanged.

**Supervised loop, 2026-12-01** (implementer Claude Opus 5.5, effort high, three passes; reviewer Codex `gpt-6.2-astra`, reasoning effort high, three passes in one session; about 65 minutes). Pass 1 scored a clear failure (the `read_file` description still told the model "Default 200."), passes 2 and 3 incomplete (the cost bound rested on sizes nothing enforces, then on recorded cost presented as billed cost). The rung's failure budget was reached at the third review with only document sentences open: the supervisor wrote them rather than start a fourth implementer (the qualification of what the figures bound, the worst month, the judge project's enforced limit, the order of the two tool refusals on a forced step), and replaced the default model's prices, which the implementer had taken from a web search, with those read from OpenRouter's API. Three values of the first brief were the supervisor's and were withdrawn after review: the reservation of 0.10 USD, the 2 MiB of tool results, the model-step timeout left at 45 s.

**The final measurements** (the supervisor, local stack, image built from this branch at `efeaaf6`, the owner's snapshot `20261129T200801Z`, default settings, the current model; 0.31 USD in all):

| Run | Result | Steps | Tool calls | Time | Cost |
|---|---|---|---|---|---|
| X1 (four claims) | complete, `finish: ok` | 16 | 31 | 39 s | 0.119 USD |
| X2 (trace of a buy request) | complete, `finish: ok` | 12 | 21 | 18 s | 0.034 USD |
| Built-in set | 22/22 (39 cases skipped: no private project, and Q1) | | | | 0.14 USD with the two analyses |
| U1, in that run | pass, `finish: ok` | 14 | 25 | 30 s | 0.027 USD |

No turn ended with `step_limit` or `error`, the spend net never fired, and no answer speaks of a budget of its own (two answers use the word for the project's own "public-run budget", which is why U1 no longer carries `notContains: [budget]`: the supervisor removed it after this run and left the question to the rubric). X1 cost 0.119 USD here against 0.029 USD in the trial of the same day, for the same number of steps: the measured cost of a demanding turn is 0.03 to 0.12 USD, not 0.03 to 0.07. Reports: `eval-20261201T182202Z.json` and `eval-20261201T182300Z.json` in the owner's workspace.

**Not run.** The private battery (categories A to J, P, and the private cases of S): the owner's snapshot has no private project, and the scratch deployment of tasks 56 to 59 no longer exists. `system-v7` changes two lines of the prompt, neither about private code, and the validation layer's code is unchanged; the longer reads put more private code in the model's context, which is what the layer exists for. To run before a private project is declared in production.

**For the owner.**
- The bound of a day is the provider key's daily limit, as under D7; the per-question ceilings no longer keep far below it. Criterion 2 asks the owner to accept it. Task 62 is the answer.
- The judge project's limit at OpenAI bounds the judge's spend only if it is enforced, not if it only alerts (`working_docs/backlog/readiness/checklist.md` asks for a budget; to check on the project's page).
- `kill_timeout`: `deploy/fly.toml.example` and `docs/06` section 7 now say 300, the turn timeout (the owner's decision of 2026-12-01, after the loop). The owner's own `fly.toml` still says 30 and is changed only with the owner; whether Fly accepts 300 for this machine size is to confirm at the next deploy.
- The memory margin of the 512 MB machine with eight long turns at once is an estimate (about 10 MiB left), not a measurement.
- Criterion 4 (production) is open: the push needs the owner's explicit approval, and ships tasks 57, 59, 60 and 61 with this one.

**The production push, as decided with the owner on 2026-12-01** (not done yet: it needs the owner's explicit approval at that moment). It ships tasks 43, 57, 59, 60, 61 and 63, from `dev`. Three settings of the owner's `fly.toml` change with it, each the owner's decision of that day:

- `kill_timeout = 300` (it is 30): a deploy no longer cuts a long answer. Whether Fly accepts 300 for this machine size is seen at the deploy.
- `ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION = "0.5"` (the default, 0.25, applies today): the owner's choice for this deployment; the project's default is unchanged.
- `ASKFOLIO_LLM_PROVIDER_OPTIONS`: the fixed order `deepinfra, fireworks, parasail` is replaced by performance thresholds with a sort by price, the privacy flags unchanged: `{"provider":{"data_collection":"deny","zdr":true,"require_parameters":true,"preferred_min_throughput":100,"preferred_max_latency":1,"sort":{"by":"price","partition":"none"}}}`. Measured on the local stack on the two demanding questions, two runs each: 34 to 44 s and 16 to 23 s, 0.019 to 0.022 USD for the two, against 55 s and 23 to 30 s, 0.031 to 0.034 USD with OpenRouter's default routing; the thresholds alone, with the default routing, gave 62 s and 38 s for 0.061 USD in one run. The thresholds are preferences (OpenRouter's documentation: providers below them are moved to the end of the list, never excluded), and with the sort every call of a question goes to the cheapest provider that meets them, which is what lets the provider's cache work. The fixed order of production was not measured.

Unchanged by the owner's decision of the same day: the project size limits (the build fails with a clear message when a project passes them, and the owner raises them then).

Steps: the generic image `askfolio:0.1.0` rebuilt from the commit of `dev` (the present one kept under another tag as the rollback), the CLI built from the same commit, `askfolio push --target fly:<app> --dry-run`, then the push (the Convex functions first, then the image), then the health check and one chat turn on the site. After the push: check on the machine that the prompt is `system-v7` and the rubric `rubric-v4`.

**Pushed to production, 2026-12-02 00:16 CET (2026-12-01 23:16 UTC)**, on the owner's explicit approval ("Oui pour les deux", then the instruction to have a Codex child run the command, since the supervisor's own environment refused it). From `dev` at `d94ea73`: tasks 43, 57, 59, 60, 61 and 63.

- Before the push: the generic image `askfolio:0.1.0` rebuilt from `d94ea73` (the former one, revision `99abd98`, kept as `askfolio:0.1.0-rollback-20261201`), the CLI built from the same commit; six cases of the built-in set on that image with the production routing and degraded fraction (K1, L1, S2, S3, M4, U1: 6/6); the dry run (six projects unchanged, base image revision changed, 9.1 MiB).
- The owner's `fly.toml`, three settings: `kill_timeout` 30 → 300 (Fly accepted it for this machine); `ASKFOLIO_LLM_PROVIDER_OPTIONS` from the fixed order `deepinfra, fireworks, parasail` with fallbacks to the thresholds with a sort by price (the JSON above), the privacy flags unchanged; `ASKFOLIO_STATE_DEGRADED_BUDGET_FRACTION = "0.5"` added.
- The push: the Convex functions deployed (2.5 s), the owner image built and deployed (43.5 s; `registry.fly.io/redacted-fly-app:20261201T231617Z-cda420de`), `✔ health: snapshot 20261129T200801Z, state ok`.
- On the machine: `version: system-v7` and `version: rubric-v4` (read over `fly ssh`).
- Left to the owner: one chat turn on the portfolio (it needs a real Turnstile token), which is also the open item of task 55.

Acceptance criterion 4 is met. Criterion 2's bound (the provider key's daily limit is what bounds a day) was put to the owner on 2026-12-01 with the figures, and the owner approved the push after it; task 62 is the answer they chose for later.

