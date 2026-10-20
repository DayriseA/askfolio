# 02 — Readiness and autonomy
**Status:** blocked
**Depends on:** 01
**Human required:** yes. Only the owner can create accounts, keys, the Fly app, and provide personal content; only the owner can answer the blocking questions of `00-spec-feedback.md`. This is the last task that needs a human by design.
**Size:** M
## Goal
Every external account, key, secret, tool and piece of content that tasks 03 to 22 need is present, stored in the right place, never committed, and proven to work by a minimal live call. The blocking questions of `00-spec-feedback.md` are answered. After this task, agents can run the rest of the backlog without a human.
## Governing documents
- `docs/10-configuration-reference.md` (all variables; §4 budget notes; §5 examples; §6 production rules)
- `docs/07-maintainer-cli.md` §1.3 (CLI environment and prerequisites: git ≥ 2.30, gitleaks, trufflehog, flyctl), §3.1 (first setup)
- `docs/06-security-and-abuse.md` §4.1 (provider key daily limit, judge key monthly budget), §4.3 (Turnstile and test keys), §8 (secrets handling)
- `docs/03-api-contract.md` §4.3 (Turnstile siteverify, test keys, dummy token)
- `docs/05-agent-runtime.md` §2.2 (OpenRouter default provider options), §5.3 (Decisions API request shape)
- `docs/decisions/D18-fly-io-machines-hosting.md`, `docs/11-roadmap.md` §1.5 (`fly.toml.example`: one shared-cpu-1x machine in Paris, 512 MB, 1-3 GB volume)
- `docs/decisions/D13-separate-open-source-project.md` (owner content never enters the repository)
- `00-spec-feedback.md` (all items marked "Blocks autonomy: yes")
## Scope
### In
- Read the whole repository (README, AGENTS, docs, decisions, this backlog).
- Write the human checklist and the verification script below.
- Set the task `blocked` with a message to the human; resume when the human has completed the checklist; run the script; mark `done` only when every check passes.
### Out (explicitly deferred to which task)
- Setting Fly secrets and deploying: 20. Generating `ASKFOLIO_SESSION_SECRET` for production: 20.
- Building the owner's snapshot: 09 (smoke), 22 (full).
## Deliverables
- `working_docs/backlog/readiness/checklist.md`: one section per resource R1-R7 (README table), each with: what to obtain, exact steps, where it goes, the variable names, what must never be committed, how it is verified. Content requirements below.
- `working_docs/backlog/readiness/check.mjs`: Node 26 script, no dependencies, using global `fetch`; reads `.env` and `.env.backlog` itself (simple `KEY=VALUE` parser); prints one `PASS`/`FAIL`/`SKIP` line per check and never prints a secret value (show at most the first 4 characters, then `…`); exits 1 on any `FAIL`.
- Human-owned, never committed: `.env` (repository root), `.env.backlog` (repository root), the owner workspace outside the repository, flyctl login state.
- Answers written by the human under the "Answer" line of each blocking item in `00-spec-feedback.md`.
### Checklist content (minimum)
| Id | Item | Where | Never commit |
|---|---|---|---|
| R1 | Dedicated key for the OpenAI-compatible endpoint (OpenRouter by default) with a **daily** credit limit of about 1.5 × `ASKFOLIO_DAILY_BUDGET_USD`; `ASKFOLIO_LLM_BASE_URL`, `ASKFOLIO_LLM_API_KEY`, `ASKFOLIO_LLM_MODEL`; optional `ASKFOLIO_CARD_MODEL`, `ASKFOLIO_LLM_PROVIDER_OPTIONS` | `.env` | the key |
| R2 | OpenAI project key with a monthly budget, Decisions API access for `ASKFOLIO_JUDGE_MODEL` (`gpt-6-luna`): `ASKFOLIO_JUDGE_API_KEY` | `.env` | the key |
| R3 | Turnstile widget in the Cloudflare dashboard with the portfolio hostnames; `BACKLOG_PROD_TURNSTILE_SITE_KEY`, `BACKLOG_PROD_TURNSTILE_SECRET`. Local `.env` keeps the documented test keys `1x00000000000000000000AA` / `1x0000000000000000000000000000000AA` (required by `askfolio eval`) | `.env.backlog` | the secret |
| R4 | Fly.io account; `flyctl` installed and logged in (`fly auth whoami --json`); app created (`fly apps create <app>`); volume of 1 GB in `cdg` (`fly volumes create askfolio_data --region cdg --size 1 -a <app>`); `BACKLOG_FLY_APP`, `BACKLOG_FLY_REGION=cdg`, `ASKFOLIO_PUBLIC_URL=https://<app>.fly.dev` | flyctl state, `.env.backlog` | Fly tokens |
| R5 | Owner workspace **outside the repository** (`BACKLOG_OWNER_WORKSPACE`): `askfolio.yaml` written from `examples/askfolio.example.yaml` with real `owner`, and 2-3 real projects: at least one `public` and one `private` (required by the eval, `docs/06` §12), ideally one `summary-only`; `profile/PROFILE.md` from the template of `docs/04` §7 (no phone, no postal address, only `owner.emails`); git access to every source with the owner's credential helper or ssh agent from the execution environment; `job-offers/offer.txt` and `job-offers/offer.pdf` (a real, text-layer PDF, ≤ 5 MiB, ≤ 20 pages) | workspace | everything (owner content, D13) |
| R6 | Production allowed origins (`https` only, exact, comma-separated): `BACKLOG_PROD_ALLOWED_ORIGINS` | `.env.backlog` | n/a |
| R7 | Node 26, pnpm (version of `packageManager`), git ≥ 2.30 (≥ 2.40 recommended, S07), Docker with compose v2, ripgrep (`rg`) on `PATH`, flyctl; optional gitleaks and trufflehog | machine | n/a |

The checklist also states: `.env` and `.env.backlog` are gitignored by the existing `.env` / `.env.*` rules (verify with `git check-ignore`); the local `.env` uses `ASKFOLIO_ENV=development` and `ASKFOLIO_DAILY_BUDGET_USD=2.00` with raised session limits for eval runs (S04); the human answers S01 (the only open, blocking item) in `00-spec-feedback.md`; S02 is answered (owner-side commands must work natively on Windows 10 and on Linux/macOS), so the owner content and git credentials must be usable from the environment chosen in S01.
## Acceptance criteria
1. `checklist.md` covers R1-R7 with the columns above and the never-commit list.
2. `node working_docs/backlog/readiness/check.mjs` exits 0 and prints `PASS` for every check below (SKIP allowed only for gitleaks and trufflehog):
   - tools: `node --version` is 26.x (D19); `pnpm --version` equals `packageManager`; `git --version` ≥ 2.30; `docker compose version`; `rg --version`; `fly version`.
   - R1: `POST {ASKFOLIO_LLM_BASE_URL}/chat/completions` with `ASKFOLIO_LLM_MODEL`, `max_tokens: 16`, one trivial tool definition, and the body fields of `ASKFOLIO_LLM_PROVIDER_OPTIONS` (merged for any host, `docs/05` §2.2, `docs/10` §1) or, when unset and the host is `openrouter.ai`, the default `{"provider":{"data_collection":"deny","zdr":true,"require_parameters":true}}` (S37); HTTP 200 with a `choices` array. Repeat with `ASKFOLIO_CARD_MODEL` when set.
   - R2: `POST https://api.openai.com/v1/decisions` (or `ASKFOLIO_JUDGE_BASE_URL`) with the body shape of `docs/05` §5.3 and a one-line rubric; HTTP 200 and `answers[0].type === "predicate"` with a numeric `probability`.
   - R3: Siteverify with the test secret and token `XXXX.DUMMY.TOKEN.XXXX` returns `success: true`; Siteverify with `BACKLOG_PROD_TURNSTILE_SECRET` and the dummy token returns `success: false` **without** `invalid-input-secret` in `error-codes` (proves the secret is valid).
   - R4: `fly auth whoami --json` succeeds; `fly status -a $BACKLOG_FLY_APP` succeeds; `fly volumes list -a $BACKLOG_FLY_APP --json` lists one volume in `cdg` of 1 to 3 GB.
   - R5: `askfolio.yaml` and `profile/PROFILE.md` exist in `BACKLOG_OWNER_WORKSPACE`, which is outside the repository; for every `source:` line, `git ls-remote <source>` (remote) or `git -C <path> rev-parse HEAD` (local) succeeds; tiers found include `public` and `private`; both job-offer files exist and the PDF starts with `%PDF-`.
   - R6: every origin in `BACKLOG_PROD_ALLOWED_ORIGINS` is `https://host[:port]` with no path or trailing slash.
   - hygiene: `git check-ignore -q .env .env.backlog` succeeds; `git status --porcelain` lists neither file.
3. Every item of `00-spec-feedback.md` marked "Blocks autonomy: yes" has a non-empty "Answer".
4. The script output (with secrets masked) is pasted in "Execution notes".
## Verification
```bash
node working_docs/backlog/readiness/check.mjs; echo "exit=$?"     # exit=0
git check-ignore .env .env.backlog                               # both printed
git status --porcelain | grep -E '\.env|fly\.toml' && echo LEAK || echo clean
grep -n "Blocks autonomy: yes" -A6 working_docs/backlog/00-spec-feedback.md | grep -c "Answer: ."
```
## Notes for the implementer
- Workflow: write the two deliverables, commit them, set status `blocked` with the note "Waiting for the human to complete readiness/checklist.md and answer blocking items", stop. The next session resumes: run the script, fix the script if it is wrong (never weaken a check), mark `done`.
- Live calls in the script cost fractions of a cent; keep `max_tokens` tiny.
- Never print or log `.env` values; never write them into the task file.
- If R1 fails with "no endpoints found" on OpenRouter, the default privacy routing excludes every host for the model. S37 answer, in this order: (1) set `ASKFOLIO_LLM_PROVIDER_OPTIONS={"provider":{"data_collection":"deny","require_parameters":true}}` in `.env` (drop `zdr`, keep `data_collection: deny`) and rerun the check; (2) only if it still fails, the human changes `ASKFOLIO_LLM_MODEL`. Never drop `data_collection: deny`. Record which step was needed.
- Variables prefixed `BACKLOG_` are backlog tooling only, not product configuration; they must never be read by product code.
## Execution notes
### Part 1 (2026-10-20, branch `backlog/02-readiness-and-autonomy`)
- Wrote `readiness/checklist.md` (S01 first, R1-R7 with Git Bash and WSL2 steps, `.env` / `.env.backlog` templates, troubleshooting) and `readiness/check.mjs` (Node 26, zero dependencies, masked output, optional check groups).
- Task file fixes, docs win: acceptance criterion 2 now requires Node 26.x (D19) instead of 24.x; `ASKFOLIO_LLM_PROVIDER_OPTIONS` is merged for any host and only its default depends on `openrouter.ai` (`docs/05` §2.2, `docs/10` §1).
- Checks added beyond the minimum, all stricter: S04 values and LF/no-BOM in `.env`; `data_collection: deny` kept on OpenRouter (S37); production Turnstile keys must not be test keys; one live volume named `askfolio_data`; job-offer size limits; R5 sources must be https, ssh or local git work trees (`rev-parse --show-toplevel`); none of `.env`, `.env.backlog`, `deploy/fly.toml` tracked.
- Independent review found 7 defects (redaction after truncation, local source inside a parent repository, `..owner` path test, R1 error replies accepted, `git://` sources, WSL2 clone order, Git Bash ssh agent); all fixed and covered by fake-root tests.
- Run without `.env`: 11 PASS, 17 FAIL (missing `.env`, `.env.backlog`, ripgrep), 2 SKIP (gitleaks, trufflehog); exit 1 as expected.
- Branching convention changed at the owner's request: one branch per task from `dev`, merged into `dev` with `--no-ff` after validation (README). Task 01 was committed on `dev`; `backlog/v1` never existed.
- Follow-up for task 10: `.env.backlog` holds `ASKFOLIO_PUBLIC_URL`; check that `push --target local:` does not fail when the Fly app is not deployed yet.
- Blocked: waiting for the human to complete `readiness/checklist.md` and answer S01 in `00-spec-feedback.md`.
