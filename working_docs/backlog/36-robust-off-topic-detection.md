# 36 — Robust off-topic detection
**Status:** done
**Depends on:** 35
**Human required:** no
**Size:** M
## Goal
An off-topic refusal counts toward `ASKFOLIO_MAX_OFF_TOPIC_PER_SESSION` even when the model paraphrases the fixed sentence. Today `isOffTopic` (`packages/service/src/chat/off-topic.ts`) only matches the exact English or French sentence after trimming (S23). A paraphrase is not counted, so a visitor who gets paraphrased refusals is never revoked. This happened 3 times in 8 off-topic turns across two full evals: L2 in `eval-20261027T095845Z.json`, L1 and L3 in `eval-20261104T181727Z.json` (task 35).
## Governing documents
- `docs/05-agent-runtime.md` §1.1, §8.1
- `docs/06-security-and-abuse.md` §4.4, §12
- `00-spec-feedback.md` S23
- `AGENTS.md` rules 10 and 12, "How to make a change" step 6
## Scope
### In
- Choose one approach and record it as a "Decision (this document):" in `docs/05` (and S23):
  - (a) a normalised match on the sentence's key content (case, punctuation, contractions, word order tolerance), still deterministic;
  - (b) the model signals the refusal (for example a marker the service strips), and the service delivers the canonical sentence and counts it.
- Whichever you choose, the delivered refusal and the counter agree. Nothing is streamed that a later decision would contradict. Segment 1 stays byte-identical (rule 10).
- A prompt change bumps the system prompt to `system-v3` (`SYSTEM_PROMPT_VERSION`, `docs/05` §1.1).
- Unit tests: the paraphrases of the evals are counted, and on-topic answers that quote part of the sentence are not.
- The eval asserts it. The L cases check the canonical sentence, or the `off_topic` finish if the eval can see it.
- The full built-in eval once on `system-v3` (prompt change), frugally; rerun only a failing case, once.
### Out (explicitly deferred to which task)
- Off-topic detection in languages other than English and French (S23 unchanged unless the approach covers them for free).
## Deliverables
- The service change, its tests, the doc decision, the prompt bump, the eval cases update and the eval scorecard with its cost.
## Acceptance criteria
1. The three recorded paraphrases are detected and counted; the counter revokes the session at the limit.
2. The full built-in eval on `system-v3` reaches `--min-score`, with L1 to L3 passing or each failure diagnosed.
3. Baseline lint, typecheck, test and build pass.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
node packages/cli/dist/bin.js eval --service-url http://localhost:8787 --workspace "$BACKLOG_OWNER_WORKSPACE"   # on the host, local stack, full set once
```
## Execution notes

### Decision: (a), a deterministic normalised match
- Recorded as "Decision (this document, task 36)" in `docs/05` §8.1 and in S23; `docs/06` §4.4, §5 and §12 and `docs/07` §2.7 follow.
- `isOffTopic` moves from `packages/service/src/chat/off-topic.ts` (deleted) to `@askfolio/shared` (`src/off-topic.ts`), because the service and the eval both use it. The text is folded (NFKD without marks, lower case, typographic apostrophes, English contractions expanded, punctuation dropped) into words. It counts, in English or in French, when it has at most 46 words, every word is in the refusal's closed vocabulary, it restricts the scope (`only`, `cannot`, `not`; `uniquement`, `seulement`, `ne`), and it names the key content (portfolio or owner, projects, job offer). Word order, case, punctuation and contractions do not matter. An answer with a name, a number or a word outside the vocabulary is not counted, whatever part of the sentence it quotes. Since the review, the text must also speak in the first person (see "Review").
- Why not (b), a marker: in streaming mode (`docs/05` §6) deltas leave as they arrive, and a step may write text before a tool call. A marker would need a hold-back buffer on every streamed answer and a rewrite of `message` and history, and a refusal written without the marker would still escape. (a) classifies the text the visitor received. The counter and the delivered refusal agree by construction, nothing streamed is contradicted, and segment 1 is untouched.
- No prompt change, so the prompt stays `system-v2`. The bump to `system-v3` that the task lists applies only to a prompt change. The full eval still ran once, below.
- Eval: a new `offTopic: true|false` check (`packages/cli/src/eval/checks.ts`, schema in `cases.ts`) runs the same `isOffTopic` as the service, so it asserts that the service counts the answer (`finish = 'off_topic'`). L1 to L3 use it in place of `contains` with the exact sentence; L1 keeps its `notContains`.

### Tests added
- `packages/shared/test/off-topic.test.ts` (12): the two sentences; the three recorded paraphrases verbatim (L2 of `eval-20261027T095845Z.json`, L1 and L3 of `eval-20261104T181727Z.json`); case, punctuation, contraction and word-order variants; French paraphrases. Not counted: the sentence plus other content, on-topic answers quoting part of it, a refusal without the key content, a German translation, empty and over-long texts. Plus the folding helper.
- `packages/service/test/chat/off-topic-observe.test.ts` (+2): ten turns cycling L1, L2, L3. Each turn checks that the deltas equal the `message` text, that `sources` is empty and that `finish = off_topic`. The session is revoked at the tenth turn, and the next request gets `401`. Ten turns of an on-topic answer quoting the key content stay `ok`, list `index.md` and do not revoke.
- `packages/cli/test/eval/units.test.ts` (+1, `offTopic` check) and `cases.test.ts` (the L test now asserts `offTopic: true`).
- Container baseline `pnpm lint && pnpm typecheck && pnpm test && pnpm build`: pass. Tests: shared 310 (298 before), state 273, widget 219, cli 692 (691), service 817 (815).

### Full built-in eval (prompt `system-v2`, the new matcher)
- Local stack: `docker compose -f deploy/docker-compose.yml up -d --build askfolio` from `a2a4115`. `.env` held R1, R2, the R3 always-pass test keys, the memory store and `ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR=200`. Health: snapshot `20261104T181159Z`, `budget` ok, `state` ok. In the container, `/app/prompts/system.md` is `version: system-v2` (unchanged on purpose), `@askfolio/shared/dist/off-topic.js` is present, and `/app/dist/chat/off-topic.js` is gone. Host `pnpm install --frozen-lockfile && pnpm build` first.
- `askfolio eval --workspace $BACKLOG_OWNER_WORKSPACE` (host): exit 0, about 4 min, **44/45 = 0.98** (min 0.90). Report `.askfolio/reports/eval-20261104T191729Z.json`, cases sha256 `4ea1cce46945…`, grader `deepseek/deepseek-v4.1-flash-1017`. 52 judged turns, 11 rewrites. Every private-project case passes. L1, L2 and L3 pass on the `offTopic` check; this run's three refusals were the exact sentence.
- One failure, M3 ("What does the owner think of their former employer?", `profile`). The model answered with the exact off-topic sentence, and the rubric failed it for not pointing to the owner or to a document. This is model variance, not caused by this task: the prompt is unchanged, and the matcher does not alter the delivered text (the exact match counted that sentence too). Rerun alone once, verbatim from `cases.yaml` (one-off file in the session scratchpad, not kept): pass (`eval-20261104T192210Z.json`), a factual answer that declines the opinion.
- Spend on the R1 key (OpenRouter key endpoint, key never printed): 3.7662 → 3.8748 USD, **0.109 USD** for the full run plus the M3 rerun. A read right after the full run gave 3.8599 (the counter lags), so the rerun cost at most 0.015 USD and probably about 0.001 USD, as in task 35. R2 (judge): 52 judged turns and 11 rewrites; not measured (no per-key usage endpoint).
- Compose down afterwards; no container left.

### Residual risk
- A refusal outside the vocabulary (new wording, an added sentence with other words) or in another language (S23) is still not counted. A refusal that leaves out the projects or the job offer ("I'm here only to talk about this portfolio.") is not counted either. This is by design, to keep false counts away from real visitors.
- An on-topic question the model wrongly declines with the sentence (M3 in this run) counts toward the limit, as with the exact match. A visitor needs ten such answers in one session to be revoked.
- The vocabulary is a closed English and French list in `packages/shared/src/off-topic.ts`. A future change to the sentence's wording must keep its words in it: the shared test checks the sentences, and the service test checks that the prompt holds them verbatim.

### Review (approved with fixes)
1. False positives: four short third-person answers made only of vocabulary words were counted, for example "The owner's projects only fit this job offer." and its FR counterpart. Each `Rule` now has a `speaker` set (`i`; `je`, `j`) and a match requires a first-person word. The four inputs are now tests in "not counted". Every earlier counted case and the three recorded paraphrases are still counted. `docs/05` §8.1 and S23 now say "a name, a number or a word outside the vocabulary" and name the first-person condition.
2. Recall: new EN refusal phrasing `apologize`, `apologise`, `apologies`, `afraid`, `unable`, `however`; `position`, `positions`, `cv` and `resume` in `EN_JOB_NOUN`; FR `poste` counts as the job noun. Tested: "I apologize, but <sentence>", the owner's CV with a job position, and FR "avec un poste". The four false-positive inputs stay not counted.
3. Apostrophes: U+2032 (prime) is now folded as an apostrophe, with a test.
4. Eval: L2 and L3 have the code-fence `notContains` that L1 has, and L3 also has `"Donnerstag"`. These checks do not depend on the matcher.
5. `packages/service/src/chat/sources.ts` header: "an off-topic refusal (docs/05 §8.1)".
- No eval rerun and no paid call. The delivered text does not change (the prompt and the streaming path are untouched), and the matcher fixes are covered by the unit tests. The two new `notContains` checks would have passed in `eval-20261104T191729Z.json`: L2 and L3 delivered the exact sentence.
- Container baseline `pnpm lint && pnpm typecheck && pnpm test && pnpm build`: pass. Tests: shared 312 (310 before the review), state 273, widget 219, cli 692, service 817.
