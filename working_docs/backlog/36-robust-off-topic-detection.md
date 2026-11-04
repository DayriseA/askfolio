# 36 — Robust off-topic detection
**Status:** in-progress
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
