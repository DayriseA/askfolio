# 43 — Limits that let a legitimate question finish
**Status:** todo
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
- A new decision record that amends D7, extending it to the depth of one question: limits protect against abuse and runaway loops, and do not ration legitimate questions. D7's status line then names it, as D4's does for D21.
- An eval case, or a targeted set, so that the demanding questions keep finishing.
- One full built-in eval, as a prompt change requires, and the production push after the owner's explicit approval.
- **That push also ships task 57** (the owner's decision of 2026-11-30): `system-v6`, the pre-check's soft rule on short inline code and the judge's rubric, `rubric-v4` since task 59, were validated and merged, but not pushed, since the owner's deployment has no private project. Task 60 (D28, a judge failure ends the turn with an error) ships with it too. So does task 61 (the `glob` pattern of `search_files`, spelled so that every provider's schema validator accepts it). This task's prompt version starts from `system-v6`. After the push, check on the machine that the prompt and the rubric are the new versions.
### Out (explicitly deferred to which task)
- Whatever the discussion moves out. To be written here then.
- The Sources list and the path wording: task 42.
## Deliverables
- The record of the discussion and the owner's decisions, in the execution notes.
- The change above, with its tests and documents.
- A written cost bound: the worst turn, the worst visitor and the worst day, in USD, with the numbers measured.
## Acceptance criteria
Provisional, until the discussion settles them.

1. On the owner's snapshot, the four-claims question and the agreed set end with a complete answer: no `step_limit`, no `length` cut, no word about a budget.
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
