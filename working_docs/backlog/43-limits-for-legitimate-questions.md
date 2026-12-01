# 43 — Limits that let a legitimate question finish
**Status:** in-progress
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

The supervisor's choices within these rulings, to be confirmed by the owner with the result: 2 MiB of tool results per question (the model's context window bounds it: 2 MiB is about half a million tokens); 8,192 output tokens per step and 300 seconds per question; the job-offer analysis keeps its own ceilings (its two runs of the day used 5 steps of 12) and gains the wider reads and searches; `ASKFOLIO_CONVERSATION_CONTEXT_CHARS` is unchanged and noted as a follow-up; the daily budget and the key limit are unchanged until task 62.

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
