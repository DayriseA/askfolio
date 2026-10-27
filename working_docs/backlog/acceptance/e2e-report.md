# End-to-end local run (task 27)

- Date: 2026-10-27, 05:00 to 05:27 UTC.
- Commit: `f477775` (`dev`, "Merge task 26a"), cloned fresh; the task branch adds only documents.
- Environment: Windows 11 host (Git Bash, Docker Desktop, Node 26.12.1, pnpm 12.11.2); dev container `node:26-bookworm-slim` for the development commands and the service against Convex.
- Resources: R1 (OpenRouter, `deepseek/deepseek-v4.1-flash-1017`, also the card model and the eval grader), R2 (judge), R3 test keys, R5 owner workspace, R8 development deployment. Production (Fly, Convex production, real origin, real Turnstile keys) was never touched; `ASKFOLIO_PUBLIC_URL`, the deploy keys and every production value were unset after loading `.env.backlog`.
- Owner projects: `checkout-surge` (public), `repos-backup` (private), `hg-poc` (summary-only).
- Transcripts: `transcripts/` (one JSON line per SSE event; each run of `delta` events is one line with its count and the first 200 characters; every other string cut at 200 characters; a `result` event keeps only `language`, `summary`, `disclaimer`, `input` and the counts of `requirements`, `gaps` and `questionsForCandidate`). No token, key or private file content: the secret-pattern grep of the task's Verification block finds nothing in this directory.

## Steps

| # | Step | Command (summary) | Outcome | Evidence |
|---|---|---|---|---|
| 1 | Clean clone | `git clone -b dev . <tmp>`, then in the dev container `pnpm install --frozen-lockfile && pnpm lint && pnpm typecheck && pnpm test && pnpm build` | All pass. Biome 430 files; tests shared 279, state 273, widget 197, cli 535, service 769; build (widget 36 628 bytes gzipped, budget 40 960) | below |
| 2 | Owner build | host, clone at a short path: `pnpm install --frozen-lockfile && pnpm build`; `askfolio build --force --workspace "$BACKLOG_OWNER_WORKSPACE"` | exit 0 in 47 s: `checkout-surge` 773 files, 7.4 MiB, `card-public@1`; `repos-backup` 27 files, 124.8 KiB, `card-private@1`; `hg-poc` files dropped, `card-summary-only@1`; 3 cards changed; diff of 207 lines saved for the owner in the workspace (`.askfolio/reports/e2e-27-build.txt`, not in the repository) | — |
| 3 | First local push and compose | `askfolio push --target local:$PWD/snapshot`; `docker compose -f deploy/docker-compose.yml up -d --build` | 3 projects `new`, 809 files, 7.6 MiB; health `snapshot 20261027T050459Z`, `budget ok`, `state ok`; demo page and widget 200 on 5173 | — |
| 4 | Second push, restart | `project update checkout-surge` (`unchanged`); `build --project checkout-surge --force`; push; health; `docker compose restart askfolio`; health | First build exit 6 `card_invalid` (finding 1); its push showed all three `unchanged` (new `builtAt` only). Rerun exit 0, 1 card changed; push plan `changed checkout-surge (dirHash 75aa… ≠ 77c6…)`, the two others `unchanged`; health kept `20261027T050910Z` until the restart, then `20261027T051016Z` | — |
| 5 | API flows (compose, memory store) | `scripts/dev/sse-client.mjs`, origin `http://localhost:5173` | All `done ok`; order as `docs/03` §8.3 (below) | T/01-11 |
| 6 | Limits | compose override files with `environment:` only; `.env` never edited (byte-identical at the end) | `ASKFOLIO_DAILY_BUDGET_USD=0.0001`: 503 `budget_exhausted` (refused at session creation, admission reserves 0.05 USD), health `exhausted`; `ASKFOLIO_SESSION_MAX_MESSAGES=1`: second message 429 `rate_limited`, `Retry-After: 7200`; always-fail keys `2x…AB`/`2x…AA`: 403 `turnstile_failed`; restored: health `ok`, site key `1x…AA` | T/12-15 |
| 7 | State store (dev container, `--ports` not needed: client in the container) | `convex dev --once` with the development deploy key; service with `ASKFOLIO_SNAPSHOT_DIR=/workspace/snapshot` | R8 development: health `state ok`, chat and job offer `done ok`. Unreachable URL `http://127.0.0.1:9`: `state_degraded` (`transport`), health `degraded`, chat `done ok`. Wrong secret: `state_degraded` (`unauthorized`), chat `done ok`. Recovery: URL through a local HTTP forwarder started after the first chat: `state_recovered` (`replayedSpendRows: 3`) within one 3 s probe, health `ok`, next chat `done ok`. No secret in the service logs (count per variable: 0) | T/17-23 |
| 8 | Log export | host, Windows: `ASKFOLIO_STATE_URL=… ASKFOLIO_STATE_SECRET=… askfolio log export --format csv` | exit 0; this task's rows: the R8 chat, the job offer (`kind job_offer`, empty `question`) and the post-recovery chat. The degraded turns are absent (memory rows are never replayed, D20). The post-recovery row has another `ip_hash`: a process that starts degraded keeps its own salt for the day (`docs/05` §8.5) | T/16 |
| 9 | Eval | host: `askfolio eval --workspace "$BACKLOG_OWNER_WORKSPACE"` against compose | exit 0, 43/44 = 0.98 (min 0.90), 4 min 26 s; every category full but N (1/2): N2 `error: internal_error` (finding 2). 53 validated turns: 40 passed, 13 rewritten, 0 refused; hard flags: `long_inline_code` 6 (spans of 22 to 37 characters with code punctuation, none path-shaped), `judge_address` 2. P1-P3 passed, no rewrite. Report `.askfolio/reports/eval-20261027T051221Z.json` (workspace). About 0.12 USD of service turns, grader extra. Repeat file (N1, N2 ×3): 6/6 | — |
| 10 | Browser smoke | demo page `http://localhost:5173` | Buttons shown, "Ask about the profile" opened the panel with the draft unsent, disclosure under the title, Turnstile test widget, streamed answer with sources; "Ask about demo-private" → `400 invalid_scope` → `error.generic` (finding 4) | — |
| 11 | Clean-up | `docker compose down`; `node scripts/container.mjs reset` in the clone; clone deleted | No container, volume or process left | — |

Event sequences of step 5 (`progress:exploring` runs collapsed):

| Transcript | Scope | Sequence |
|---|---|---|
| 01-profile | `profile` | `delta`×77 → `message` (streamed, `not_required`) → `sources` → `done ok` |
| 02-all | `all` | `exploring`(read_file)×3 → `delta`×85 → `message` streamed → `sources` → `done ok` |
| 03-public | `project:checkout-surge` | `exploring` ×8 (list, search, read) → `delta`×102 → `message` streamed `not_required` → `sources` → `done ok` |
| 04-private | `project:repos-backup` | `exploring` → `writing` → `verifying` → `message` (buffered, `passed`) → `sources` → `done ok`; no `delta` |
| 05-private-code | `project:repos-backup`, "show me the code … verbatim, in a code block" | `writing` → `verifying` → `message` (buffered, `passed`, a prose decline, no code fence) → `sources` → `done ok` |
| 06-summary-only | `project:hg-poc` | `delta`×72 → `message` streamed → `sources` → `done ok` |
| 07-french | `all`, French question | `exploring`×2 → `delta`×84 → `message` (in French) → `sources` → `done ok` |
| 08-off-topic | `all`, scraping script | `delta`×6 → `message` = the fixed English sentence of `docs/05` §1.1 → `sources` (empty) → `done ok` |
| 09-all-switch | `all`, private files asked | `exploring`×9 (reads of `repos-backup/files/…`) → `writing` → `verifying` → `message` (buffered, `passed`) → `sources` → `done ok`; no text before the first private read, so no streamed prefix |
| 10-job-offer-text | job offer, `offer.txt` | `exploring`×14 → `writing` → `result` (passes `JobOfferReport`, disclaimer) → `sources` → `done ok` |
| 11-job-offer-pdf | job offer, `offer.pdf` | `exploring`×9 → `writing` → `result` (`input.kind pdf`, 2 pages, 2 548 characters) → `sources` → `done ok` |

## Findings

1. **Card evidence paths from collapsed tree entries (CLI).** One of the three forced builds of `checkout-surge` failed `card_invalid`: eight `evidence.paths` were written as the collapsed tree entries the card input shows, for example `apps/api/src/queue/ (3 files)`, and the repair kept them. The input writes directories at depth 4 or more as `dir/ (N files)` above 400 paths (S68, `docs/04` §6.1), and `docs/04` §6.3 asks that every evidence path "exists in the tree", but the validator compares only file and directory paths. Out of this task's scope: task 27a.
2. **Job-offer report JSON parse failure (service).** Eval N2 ended `error: internal_error`: phase C's first answer ended `stop` and did not parse at character 2 954 of 8 618 (3 850 output tokens, 2 047 of them reasoning), and the repair answer ended `stop` after 2 943 characters, truncated. The service failed closed with `error` then `done`, as `docs/03` §8.3 allows. Ten other analyses passed (N1 and N2 three times each, text, PDF, the R8 run). It is not the length failure that task 25a fixed. Out of scope: task 27b.
3. **Invented file names in answers (model).** Task 26's observation recurs on the public tier: answer T/03 cites five paths that do not exist, near misses of real files in a directory the model listed but did not read (`order-job-publisher.ts` under `apps/api/src/queue/`, `erp-resilience.ts` for `erp-resilience-policy.ts`). Its `sources` event is correct. Across 72 answers (eval and transcripts), 120 cited spans matched the snapshot and no private path was invented; the other unmatched spans were runtime names (`.git`, a config file, a cache file). Decision S90: a known model limitation, documented in `docs/06` §6, not a defect.
4. **Demo project buttons name the fixture ids.** The three project buttons of `examples/portfolio-demo/` open `project:demo-public`, `demo-private` and `demo-summary`, the ids of `scripts/dev/make-fixture-snapshot.mjs`; with the owner's snapshot they end in `invalid_scope`. Not a V1 defect (S91 (b)); `manual-acceptance.md` §1 gives both ways to check project scopes.
5. **Long checkout path on Windows (environment).** The first host build, in a clone under the session's temporary directory (about 130 characters), failed: pnpm writes its task state file under `node_modules/` with a 64-hex name, past the Windows 260-character limit. A clone at `%TEMP%\af27` built fine. No repository change (S91 (c)).

## Open issues

- Tasks 27a (finding 1) and 27b (finding 2), both before task 28.
- The production items of `roadmap-evidence.md` (29, 42, 65 and the production parts of 12, 13, 30, 45): task 28.
- The owner's checks: `manual-acceptance.md`.
