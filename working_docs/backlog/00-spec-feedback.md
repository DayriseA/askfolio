# 00 — Spec feedback

Everything found while planning that the documentation does not answer, contradicts, or leaves to the implementer. Each item names the documents, the question, and the default the backlog applies if nobody answers. Items whose "Blocks autonomy" line says yes must be answered by the human in task 02. To answer, write after `Answer:`; an answer overrides the default, and the agent executing the affected task records which one it applied.

Counts: 55 items; 54 answered; S52-S55 were added by task 02b (architecture revision, D20-D23), S52-S54 answered by the supervisor's arbitration, S55 open (its default applies until answered); 1 blocked autonomy until answered (S01, answered in task 02); 16 are contradictions between or within documents (S06, S07, S10, S11, S12, S14, S15, S16, S17, S20, S21, S34, S43, S45, S49, S53); the rest are gaps or unnamed choices. Items made obsolete or changed by D20-D23 carry a "Superseded by" or "Changed by" line after their answer; nothing was deleted.

## Execution environment and platform

### S01 — Where do agents execute the backlog?
- Docs: `AGENTS.md` (Tooling), `docs/04` §9.2, `docs/05` §3.1, §3.3, `docs/06` §13, `docs/10` §5. The repository lives on a Windows 10 machine (`F:\Repos\askfolio`); the specification assumes POSIX semantics (directory `fsync`, `0444`/`0555` modes, `O_NOFOLLOW`, symlink fixtures, `SIGTERM`, `rg` subprocess), and the service only ever runs on Linux.
- Question: do agents run natively on Windows (Git Bash) or inside WSL2/Linux? Where must the owner's git credentials (ssh agent, credential helper) be available?
- Default if unanswered: WSL2 (Ubuntu 24.04) with the repository accessible from WSL, Node 26, pnpm, git, Docker Desktop WSL integration, `rg`, flyctl and the owner's git credentials configured inside WSL. POSIX-only tests run there; tests skip with a logged reason only where an OS refuses an operation.
- Blocks autonomy: yes. Affects tasks: 02, every task's verification.
- Answer: (owner, 2026-10-21) hybrid. Agents run on the Windows host and execute every development command (install, lint, typecheck, test, build, verification) in the Linux dev container of `deploy/dev/` (node:26-bookworm-slim, pnpm of `packageManager`, git, ripgrep, user `node`) via `node scripts/container.mjs` (task 02a). The host runs what the container cannot: git, the readiness check script (02, 19a), every docker, docker compose and fly command (20-22), every command using `$BACKLOG_OWNER_WORKSPACE` or the owner's git credentials (09, 10, 17, 20, 21, 22) and the S02 Windows CLI checks; host-side CLI runs need their own `pnpm install --frozen-lockfile && pnpm build` on the host first. The service runs on Linux only. The WSL2 default is not applied. The repository now lives on a Windows 11 machine.

### S02 — Must the owner CLI support Windows?
- Docs: `docs/07` §1.3 (prerequisites list no OS), §2.6 (`push --target local:` runs `apply` in-process on the owner machine), `docs/04` §9.2 (fsync of directories, `0444`/`0555`, hard links, atomic rename), §4.2 stage 3 (case collisions "owners on macOS and Windows").
- Question: are `init`, `project`, `build`, `push` (both targets) and `eval` supported on Windows, and with which degradations for `apply` when targeting a local directory?
- Default if unanswered: owner-side commands support Windows; `apply` on win32 skips directory `fsync` where refused, applies modes best-effort, clears the read-only attribute before pruning, and logs each degradation; host-side commands are supported on Linux only.
- Blocks autonomy: no. Affects tasks: 05, 06, 10, 22.
- Answer: yes. Owner-side commands (init, project, build, push with both targets, eval) must work natively on Windows 10 (Git Bash or PowerShell) and on Linux/macOS; host-side commands (snapshot apply/list/rollback, log export) are Linux only. Degradations on win32 as in the default, each logged. No longer blocking.
- Superseded in part by D20/D22 (task 02b): there are no host-side commands any more. `log export` reads Convex from the owner's machine and is an owner-side command that must work natively on Windows and Linux/macOS; `push --target local:` copies the validated snapshot into a directory (no in-process `apply`), so the win32 degradations of `apply` no longer apply. Affects tasks: 05, 06, 10, 10a, 21, 22.

## Content the documents do not provide

### S03 — Prompt texts that must be authored
- Docs: `docs/04` §6.2 gives rules but no text for `card-public.md`, `card-private.md`, `card-summary-only.md`; `docs/09` §4.1-4.2 describes `packages/service/prompts/job-offer.md` without text; `docs/07` §2.9 defines `language` and `rubric` checks graded by a model without a grader prompt. (`system.md` and `judge-rubric.md` are given verbatim.)
- Question: may agents author these public prompts, and does the owner want to review them before release?
- Default if unanswered: agents author them strictly from the documented rules, version them at 1, and list them for owner review in the task 22 acceptance checklist.
- Blocks autonomy: no. Affects tasks: 08, 17, 21, 22.
- Answer: yes, agents author the prompts strictly from the documented rules, version 1, listed for owner review in task 22.

## askfolio eval

### S04 — Eval cannot run with the default limits, and its Origin is unspecified
- Docs: `docs/07` §2.9 (fresh session per case, 40 built-in cases), `docs/03` §3 (POST requires an allowlisted `Origin` even from non-browser clients), `docs/10` §2.5 (`ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR=20`), §5 (`.env.example` sets `ASKFOLIO_DAILY_BUDGET_USD=0.50`).
- Question: which `Origin` does `eval` send, and how are the per-IP session limit (20 per hour, fewer than 40 cases) and the development budget reconciled with an eval run?
- Default if unanswered: `Origin` = first entry of `ASKFOLIO_ALLOWED_ORIGINS` if set in the CLI environment, else `http://localhost:5173`; the local `.env` used for eval raises `ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR` to 200 and the budget to 2.00; `eval` prints a hint on `429` at session creation.
- Blocks autonomy: no. Affects tasks: 02, 21, 22.
- Answer: default accepted

### S05 — Eval case format does not cover the built-in battery
- Docs: `docs/07` §2.9 (case fields `id`, `scope`, `message`, `expect`), `docs/06` §12 (multi-turn H cases, job-offer N cases, K cases expecting an `outside_scope` tool error, `<private>`/`<public>` placeholders, "each case runs in English and French, three times", pass criteria including "at most 1 false refusal").
- Question: how are tier placeholders, multi-turn cases, job-offer cases, repetitions and languages expressed? Tool errors are not visible over SSE: what do K cases check? Which manifest binds tiers? How do `--min-score` and the `docs/06` pass criteria relate?
- Default if unanswered: placeholders `project:<public|private|summary-only>` bound with the workspace `.askfolio/snapshot/manifest.json`; `kind: chat|job_offer` with `offerText`; `messages: [...]` for multi-turn (every turn checked); `expect.sourcesExclude`; K cases check that nothing outside the view appears in sources or text; one run per case in the language of the example prompt; `--min-score` scoring per `docs/07`; the `docs/06` criteria stay an owner judgement (task 22 checklist).
- Blocks autonomy: no. Affects tasks: 21, 22.
- Answer: default accepted

## Build pipeline

### S06 — UTF-16 files are dropped before they can be transcoded
- Docs: `docs/04` §4.2 stage 10 (NUL byte in the first 8,000 bytes = binary) precedes stage 11 (UTF-16 with BOM transcoded to UTF-8). UTF-16 text contains NUL bytes, so stage 11 never sees it.
- Question: should a UTF-16 BOM be detected before the binary content test?
- Default if unanswered: yes; BOM-prefixed UTF-16 files skip stage 10 and are transcoded; recorded as "Decision (this document):" in `docs/04` §4.2.
- Blocks autonomy: no. Affects tasks: 06.
- Answer: default accepted

### S07 — `git check-attr` at a pinned commit needs git 2.40
- Docs: `docs/04` §4.2 stage 12 (`git check-attr` at the pinned commit), `docs/07` §1.3 (git 2.30 or later). Reading attributes from a tree-ish (`--source`) arrived in git 2.40.
- Question: raise the minimum to git 2.40, or evaluate `linguist-generated`/`linguist-vendored` without git?
- Default if unanswered: evaluate the `.gitattributes` files present in the extracted archive with an internal matcher; keep git 2.30.
- Blocks autonomy: no. Affects tasks: 02, 06.
- Answer: default accepted

### S29 — Card LLM call details
- Docs: `docs/04` §6.3 ("response_format JSON, schema mode when the provider supports it"), `AGENTS.md` (explicit provider instance), `docs/05` §2.2 (OpenRouter privacy defaults are defined for the service).
- Question: how is schema-mode support detected, and do card calls use the same provider-options defaults (`data_collection: deny`, `zdr`)?
- Default if unanswered: explicit `@ai-sdk/openai-compatible` instance; request JSON schema mode, fall back once to JSON object mode on a provider error naming `response_format`; same provider-options logic as the service, shared in `@askfolio/shared`.
- Blocks autonomy: no. Affects tasks: 03, 08.
- Answer: default accepted

### S30 — How `meta.stack` is computed
- Docs: `docs/04` §3.1 (`languages` with files and lines, `dependencies` direct only with resolved versions, max 40), §4.2 stage 7 (nine manifest formats, 21 lockfiles).
- Question: which extension-to-language map, how lines are counted, and which ecosystems must resolve versions?
- Default if unanswered: fixed extension map in `packages/cli`; lines = newline-terminated lines plus a final partial line; versions resolved for npm, Python (poetry, uv), Rust, Go; other ecosystems list names with `version: null`.
- Blocks autonomy: no. Affects tasks: 06.
- Answer: default accepted

### S31 — Exact `CARD.md` rendering and index stack source
- Docs: `docs/04` §6.4 (section names and order only), §6.3 (`evidence` "ignored for summary-only rendering" but no section renders it), §7 (index "stack lists the first 3 languages then up to 3 frameworks" without saying from `meta` or `CardJson`).
- Question: what is the exact markdown of each section, is `evidence` rendered for public and private cards, and where do index languages come from?
- Default if unanswered: deterministic formats defined in task 08 and recorded in `docs/04` §6.4; `evidence` used for validation only; index languages from `meta.stack.languages`, frameworks from `CardJson.stack.frameworks`.
- Blocks autonomy: no. Affects tasks: 08, 09.
- Answer: default accepted

### S32 — Card validation thresholds
- Docs: `docs/04` §6.3 ("every number in `metricsAndFacts` equals a computed fact or appears in the inputs", "no line whose share of `{}();=<>` exceeds 10 %").
- Question: how are numbers tokenised and compared, and which lines does the 10 % rule consider?
- Default if unanswered: tokens `\d+([.,]\d+)?` matched as substrings of the serialised input or equal to a computed fact; the 10 % rule applies to lines of at least 20 characters.
- Blocks autonomy: no. Affects tasks: 08.
- Answer: default accepted

### S33 — The built-in `email` rule and personal-data rules on code
- Docs: `docs/04` §5.3 (`email` "RFC-like", `phone`, `postal-address`).
- Question: exact `email` pattern; are findings in package metadata (`author` fields, `LICENSE`, `CODEOWNERS`) expected to be allowlisted one by one?
- Default if unanswered: `[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}` with the documented exceptions; findings are allowlisted by the owner (fingerprint or `*` per path).
- Blocks autonomy: no. Affects tasks: 07, 09.
- Answer: default accepted

### S51 — Allowlist targets for generated cards and `index.md`
- Docs: `docs/04` §5.1 (cards and `index.md` are scan targets), §1.2 (`AllowEntry.target` is "project id or `profile`", `path` relative to "the project root or the workspace").
- Question: how does the owner allowlist a false positive in a generated `CARD.md` or in `index.md`?
- Default if unanswered: card findings use the project id as target and `CARD.md` as path; `index.md` findings cannot be allowlisted (the line comes from a title or a card `oneLiner`, which the owner fixes through overrides).
- Blocks autonomy: no. Affects tasks: 07, 09.
- Answer: default accepted

### S43 — `project add`: clone or resolve?
- Docs: `docs/11` §1.3 ("clone at the configured ref"), `docs/07` §2.2 ("resolves --ref to a commit … Does not build"), `docs/04` §4.1 (fetch happens in build).
- Question: does `project add` fetch the repository content?
- Default if unanswered: follow `docs/07`: resolve and pin only (a shallow fetch to read `committedAt` is allowed).
- Blocks autonomy: no. Affects tasks: 05.
- Answer: default accepted

## Shared package and tooling

### S08 — Where Node-only shared code lives
- Docs: `AGENTS.md` and `docs/02` §3.4 (shared = "types, Zod schemas, constants"; `service` and `cli` never import each other), `docs/04` §3.3 ("the service and `snapshot apply` reject a snapshot when…").
- Question: the snapshot validator and tree hash are needed by both CLI and service; where do they live?
- Default if unanswered: `@askfolio/shared/node` subpath export (Node built-ins allowed there); the root entry stays browser-safe for the widget.
- Blocks autonomy: no. Affects tasks: 01, 04, 09, 10, 11.
- Answer: default accepted
- Changed by D20 (task 02b): the validator is used by `build`, by `push` before packaging and by the service at startup; `snapshot apply` no longer exists. The default (`@askfolio/shared/node`) is unchanged.

### S09 — Libraries the documents do not name
- Docs: `docs/03` §7 ("the multipart parser"), `docs/06` §4.7 ("Node HTTP server"), §8 ("the logger's redaction paths"), `docs/07` §2.2 ("preserving comments"), §2.6 (tar archives), `docs/08` §12 and §15 (bundle, `dev` scripts, port 5173), §15 (automated widget tests).
- Question: which HTTP server, multipart parser, logger, YAML library, argument parser, tar library, widget bundler and dev server, and DOM test environment?
- Default if unanswered: `node:http` with a small router; `busboy` (in-memory, one file part); `pino` with `redact`; `yaml` (Document API); `node:util` `parseArgs`; `tar-stream` with `node:zlib`; Vite (library mode for the widget, dev server for the demo on 5173); Vitest with `happy-dom`; `marked` and `dompurify` as suggested by `docs/08` §9; `picomatch` for globs (named in `docs/04` §1.3).
- Blocks autonomy: no. Affects tasks: 01, 05, 06, 10, 11, 17, 18.
- Answer: default accepted, with one change: the HTTP server is Hono on @hono/node-server (CORS middleware, streamSSE helper, Zod validation), not node:http with a hand-written router. Everything else as the default.

### S13 — Configuration validation for the CLI
- Docs: `docs/10` (schema "read by the service at startup and by the CLI per command"; `ASKFOLIO_LLM_API_KEY` required; production rules with `ASKFOLIO_ENV` defaulting to `production`), `docs/07` §2.7, §2.10 (`snapshot apply` and `log export` need no LLM key).
- Question: which variables does each CLI command require, and do production rules (session secret, Turnstile, origins) apply to the CLI?
- Default if unanswered: `parseServiceConfig` for the service; `parseCliConfig(env, command)` requiring `ASKFOLIO_LLM_*` only for `build` and `eval`, and only `ASKFOLIO_DATA_DIR`/`ASKFOLIO_SNAPSHOT_KEEP_VERSIONS` for host-side commands; production rules apply to the service only.
- Blocks autonomy: no. Affects tasks: 03, 05.
- Answer: default accepted
- Changed by D20/D22 (task 02b): `parseCliConfig` requires `ASKFOLIO_LLM_*` for `build` and `eval`, `ASKFOLIO_STATE_URL` and `ASKFOLIO_STATE_SECRET` for `log export`, nothing for `push` (`ASKFOLIO_PUBLIC_URL` optional); there are no host-side commands and `ASKFOLIO_DATA_DIR`/`ASKFOLIO_SNAPSHOT_KEEP_VERSIONS` no longer exist. Production rules still apply to the service only. Affects tasks: 03, 05, 10, 10a.

### S27 — Fixed values without a configuration default
- Docs: `AGENTS.md` rule 11 ("never hard-code a limit without a default in `@askfolio/shared`"); fixed numbers in `docs/05` §2.4 (`firstChunkMs` 20,000, `chunkMs` 15,000), §9.2 (0.05 USD reservation per in-flight turn), `docs/02` §5.3 (10-minute prune guard), `docs/04` §9.2 (15-minute stale apply lock, archive caps), `docs/03` §4.3 (5 s Siteverify timeout), §11 (45 s client stall), §8.1 (15 s keepalive).
- Question: must these become variables, or are named constants acceptable?
- Default if unanswered: named constants in `@askfolio/shared` `limits.ts`, no new variables (adding variables would change `docs/10`).
- Blocks autonomy: no. Affects tasks: 03, 10, 12, 14, 16, 18.
- Answer: default accepted
- Changed by D20/D22 (task 02b): the 10-minute prune guard, the 15-minute stale apply lock, the archive caps and the 03:30 UTC backup time no longer exist; the fixed retention values of `docs/05` §8.4 (24 h, 2 days, 400 days, 500 documents per batch, 500 rows per export page) join the named constants. Affects tasks: 03, 04a, 04b, 12, 14, 16, 18.

### S41 — Single source of prompt versions
- Docs: `docs/11` §1.1 (version constants in shared for system prompt, rubric, card prompts), `docs/04` §6.2 and `docs/05` §1.1, §5.4 (versions in the prompt files' front matter).
- Question: which is authoritative, the constant or the front matter?
- Default if unanswered: front matter is authoritative at runtime; the shared constants mirror it and a test asserts equality.
- Blocks autonomy: no. Affects tasks: 03, 08, 14, 15, 17.
- Answer: default accepted

### S40 — Initial package versions
- Docs: examples show `"version": "1.0.0"` (`docs/03` §9, `docs/04` §3.2); nothing fixes the starting version.
- Question: which version do packages start at, and when does it become 1.0.0?
- Default if unanswered: `0.1.0` for all packages during the backlog; the owner sets 1.0.0 at release.
- Blocks autonomy: no. Affects tasks: 01.
- Answer: default accepted

### S28 — AI SDK 7 names are partly unverified
- Docs: `docs/05` intro ("Anything not verified is flagged"), §2.4 (`timeout` object with `stepMs`, `firstChunkMs`, `chunkMs`, `totalMs`), §3 (typed tool `context`), §4 (`toolCallConcurrency`), §2.5 (`MockLanguageModelV4`), §2.1 (`metadataExtractor`).
- Question: what if an option does not exist in the installed `ai` version?
- Default if unanswered: verify against installed types; implement missing behaviour in application code (timers, sequential tool execution) and record it in the task's execution notes.
- Blocks autonomy: no. Affects tasks: 08, 14, 15, 17.
- Answer: default accepted

## Service

### S10 — Turnstile site key default in production
- Docs: `docs/03` §4.3 (`ASKFOLIO_TURNSTILE_SITE_KEY` defaults to the test key so an unconfigured production deployment "fails closed"), `docs/10` §2.1 and §6 (required in production; test keys rejected in production).
- Question: does production start with the test site key and fail at Siteverify, or refuse to start?
- Default if unanswered: follow `docs/10` (owner of variables): production refuses to start without real keys.
- Blocks autonomy: no. Affects tasks: 03, 11.
- Answer: default accepted (docs/10 wins: production refuses to start without real Turnstile keys); task 11 fixes the docs/03 §4.3 wording in its commit.

### S11 — Hostname check when test keys are used
- Docs: `docs/03` §4.3 (hostname and action checks skipped "unless test keys are configured"), `docs/06` §4.3 (test keys report `hostname: "localhost"`, accepted when `ASKFOLIO_ENV=development`).
- Question: which rule applies?
- Default if unanswered: both: skip hostname and action checks when a documented test secret is configured; additionally accept `localhost` in development.
- Blocks autonomy: no. Affects tasks: 12.
- Answer: default accepted

### S12 — Private project without judge key at startup
- Docs: `docs/02` §5.3 ("refused, at startup and at swap time, … the previous version keeps serving"), `docs/05` §10, `docs/06` §6, `docs/10` §6, `docs/11` §1.2 (fatal at startup).
- Question: at startup there is no previous version; exit or serve nothing?
- Default if unanswered: exit 1 at startup; at hot swap keep the previous version. `docs/02` wording to be clarified by a decision record if the owner wants it changed.
- Blocks autonomy: no. Affects tasks: 11.
- Answer: default accepted
- Superseded by D20 (task 02b): there is no hot swap; the snapshot is loaded once at startup, where a private project without `ASKFOLIO_JUDGE_API_KEY` is fatal, and `docs/02` §5.3 now says so. Nothing left to clarify.

### S14 — "Tests never call Turnstile" versus "use Turnstile test keys"
- Docs: `AGENTS.md` (automated tests never call Turnstile; use Turnstile test keys), `docs/03` §4.3 (test keys are verified by Cloudflare's real Siteverify endpoint).
- Question: test keys still make a network call; how do automated tests verify sessions?
- Default if unanswered: automated tests stub Siteverify (injected `fetch`); test keys are used only in manual and local runs.
- Blocks autonomy: no. Affects tasks: 12, 18.
- Answer: default accepted

### S20 — Job-offer prompt version not stored
- Docs: `docs/09` §4.1 (segment 3 version "recorded in the question log like the system prompt version"), `docs/05` §8 (`question_log` has no such column).
- Question: where is the job-offer prompt version stored?
- Default if unanswered: nullable column `job_offer_prompt_version` in migration 002, filled for `job_offer` rows; `docs/05` §8 updated in the same commit.
- Blocks autonomy: no. Affects tasks: 17.
- Answer: default accepted
- Changed by D22 (task 02b): there are no migrations. Default now: an optional field `job_offer_prompt_version` (`v.optional(v.string())`, an additive change per `docs/05` §8.3) in the Convex `question_log` table, the memory store and `QUESTION_LOG_COLUMNS`, filled for `job_offer` rows; `docs/05` §8.1 and the `log export` columns updated in the task 17 commit. Affects tasks: 17.

### S22 — Streamed-mode invariant versus appended text
- Docs: `docs/03` §8.3 (`message.text` equals the concatenation of `delta.text`), `docs/05` §4 (length-capped answer gets a trailing ` …`; empty answer replaced by a fixed sentence).
- Question: how is the invariant kept when the runtime appends or replaces text?
- Default if unanswered: the suffix and the replacement sentence are emitted as `delta` events before `message`.
- Blocks autonomy: no. Affects tasks: 14, 16.
- Answer: default accepted

### S23 — Off-topic counting
- Docs: `docs/05` §8 (`finish = 'off_topic'` when the answer equals a fixed sentence), §1.1 (other languages get a translation), `docs/06` §4.4 (`ASKFOLIO_MAX_OFF_TOPIC_PER_SESSION`: "past it the session is revoked").
- Question: are translated off-topic sentences counted, and is the session revoked at the 10th or the 11th off-topic answer?
- Default if unanswered: only exact EN/FR sentences count; the session is revoked when the counter reaches the limit (the 10th answer is delivered, the next request is `401`).
- Blocks autonomy: no. Affects tasks: 16.
- Answer: default accepted

### S24 — Job-offer quota when extraction fails
- Docs: `docs/03` §2.1 (quotas are checked before PDF extraction; "a request rejected at any step consumes no quota"), §6 (every accepted chat request counts).
- Question: when is the job-offer counter incremented?
- Default if unanswered: checked before extraction, incremented atomically when the stream opens.
- Blocks autonomy: no. Affects tasks: 17.
- Answer: default accepted
- Changed by D22 (task 02b): admission is now one atomic mutation that checks and increments the quotas before PDF extraction (`docs/03` §2.1, Decision), so the default above cannot be applied as written. See S53 for the new default.

### S25 — Language of a refused job-offer analysis
- Docs: `docs/09` §4.5 ("fixed refusal in the language of the offer"), `docs/05` §5.6 (refusal texts exist in EN and FR, chosen by a stopword heuristic on the visitor message).
- Question: how is the offer language determined for the refusal?
- Default if unanswered: `fr` when phase A returned `language: "fr"`, otherwise `en`; stopword heuristic on the offer if phase A failed.
- Blocks autonomy: no. Affects tasks: 17.
- Answer: default accepted

### S26 — Project id `profile` is ambiguous in reports
- Docs: `docs/09` §5 (`ProjectRef` = `"profile"` or a project id), `docs/04` §1.3 (any id matching the grammar is valid, including `profile`).
- Question: should `profile` be a reserved project id?
- Default if unanswered: keep the documented schemas; no reservation (a project named `profile` would be indistinguishable in report evidence). If answered yes, add a validation row to `docs/04` §1.3.
- Blocks autonomy: no. Affects tasks: 04, 17.
- Answer: yes, reserve `profile` as a project id; task 04 adds the validation row to docs/04 §1.3 in its commit.

### S34 — Leading slash in tool paths
- Docs: `docs/04` §10 step 1 (reject input that is absolute on the host), `docs/05` §3.1 step 1 (strip one leading `/`).
- Question: is `/profile/PROFILE.md` valid?
- Default if unanswered: strip exactly one leading `/`, then reject anything still absolute (`//x`, drive letters).
- Blocks autonomy: no. Affects tasks: 13.
- Answer: default accepted

### S44 — IPv4-mapped IPv6 client addresses
- Docs: `docs/03` §1 (IPv6 aggregated to /64), `docs/06` §9.
- Question: Node sockets report `::ffff:a.b.c.d`; is it hashed as IPv6 /64 (all IPv4 clients collapse) or unwrapped?
- Default if unanswered: unwrap to IPv4 before hashing.
- Blocks autonomy: no. Affects tasks: 11, 12.
- Answer: default accepted

### S45 — Requests without an `Origin` header
- Docs: `docs/03` §3 (POST requires a matching `Origin`; absent = `403`), `docs/06` §4.5 ("requests whose `Origin` header is present and not listed are refused").
- Question: is an absent `Origin` refused?
- Default if unanswered: follow `docs/03` (owner of the HTTP contract): refused.
- Blocks autonomy: no. Affects tasks: 11, 21.
- Answer: default accepted

### S46 — Judge client implementation
- Docs: `docs/05` §5.3 (Node SDK `client.decisions.create`), `docs/decisions/D10` ("through the OpenAI SDK or HTTP directly").
- Question: add the `openai` SDK dependency or call HTTP directly?
- Default if unanswered: plain `fetch` (fewer dependencies, explicit timeout and retry control).
- Blocks autonomy: no. Affects tasks: 15.
- Answer: default accepted

### S47 — Large files are unsearchable
- Docs: `docs/05` §3.3 (`rg --max-filesize 1M`), `docs/04` §1.3 (`maxFileBytes` up to 4 MiB).
- Question: should `--max-filesize` follow `limits.maxFileBytes`?
- Default if unanswered: keep `1M` as specified; files above it remain readable with `read_file`.
- Blocks autonomy: no. Affects tasks: 13.
- Answer: default accepted

### S48 — Purging `life` rate counters
- Docs: `docs/05` §8 (retention: `life` counters "removed with their session"; `rate_counters` has no foreign key to `sessions`).
- Question: how are they removed?
- Default if unanswered: the retention job deletes `session:<id>:*` keys of purged sessions in the same transaction.
- Blocks autonomy: no. Affects tasks: 12.
- Answer: default accepted
- Changed by D22 (task 02b): the rule now lives in the Convex retention job and the memory store (tasks 04a, 04b), and `docs/05` §8.4 states it ("sessions expired more than 24 hours ago, with their `life` counters"). Default unchanged.

### S49 — Output cap too small for the job-offer report
- Docs: `docs/05` §4 and `docs/10` §2.4 (`ASKFOLIO_MAX_OUTPUT_TOKENS` 1500 per step), `docs/09` §9 (3k to 6k output tokens per analysis; report up to 15 requirements with evidence).
- Question: which cap applies to phase C?
- Default if unanswered: named constant `JOB_OFFER_REPORT_MAX_OUTPUT_TOKENS = 4000` in `@askfolio/shared`, recorded as "Decision (this document):" in `docs/09` §4.3.
- Blocks autonomy: no. Affects tasks: 17.
- Answer: default accepted

### S50 — `log export` needs the question-log columns
- Docs: `docs/07` §2.10 (CLI reads `question_log`), `AGENTS.md` (`cli` never imports `service`), `docs/05` §8 (schema owned by the service migrations).
- Question: where does the CLI get the column list?
- Default if unanswered: a column constant in `@askfolio/shared`, kept equal to the migration by a test.
- Blocks autonomy: no. Affects tasks: 20.
- Answer: default accepted
- Changed by D22 (task 02b): there is no SQLite migration. The column list is `QUESTION_LOG_COLUMNS` of `@askfolio/state`, kept equal to the field order of the Convex `question_log` table by a test (task 04b), and `log export` reads Convex (task 10a).

## Snapshot store and deployment

### S19 — When did a version stop being current?
- Docs: `docs/02` §5.3, `docs/04` §9.2 step 13 ("never delete a version that stopped being current less than 10 minutes ago"); the store layout records only `current`.
- Question: where is the switch time recorded?
- Default if unanswered: `snapshots/.history.json` written atomically by `apply` and `rollback`; when missing, prune nothing and warn; `docs/04` §9.2 updated.
- Blocks autonomy: no. Affects tasks: 10.
- Answer: default accepted
- Superseded by D20 (task 02b): no versions directory, no `current` pointer, no pruning; rollback is redeploying the previous owner image (`docs/07` §3.8).

### S15 — Locations of `.env`, `.env.example` and `./data`
- Docs: `AGENTS.md` and `docs/02` §4 (`deploy/.env.example`), `docs/10` §5 (compose `env_file: ../.env`, volume `../data:/data`), `docs/07` §3.1 (`askfolio push --target local:./data` from the owner workspace, which D13 keeps outside the repository); `.gitignore` does not ignore `data/`.
- Question: where do the real `.env` and the local store live?
- Default if unanswered: template `deploy/.env.example`; real `.env` at the repository root; local store `<repo>/data` (gitignored), pushed with an absolute `local:<repo>/data`.
- Blocks autonomy: no. Affects tasks: 01, 02, 20, 22.
- Answer: default accepted
- Superseded by D20 (task 02b): there is no `./data` store. The local target of `push` is `<askfolio checkout>/snapshot`, gitignored as `/snapshot/` (task 02b), mounted read-only by compose (`../snapshot:/snapshot:ro`, `docs/10` §6). The template `deploy/.env.example` and the real `.env` at the repository root are unchanged. Affects tasks: 10, 20, 21, 22.

### S16 — Compose mounts versus the hardening rules
- Docs: `docs/06` §7 ("snapshot store mounted with the database directory as the only writable path"), `docs/10` §5 (`../data:/data` read-write), `docs/06` §7 (service runs as uid 1000; local `apply` writes from the host).
- Question: which mounts, and who owns `data/db` on Linux hosts?
- Default if unanswered: `../data/snapshots:/data/snapshots:ro` and `../data/db:/data/db`; compose runs `user: "1000:1000"`; on Linux hosts `data/db` is made writable for uid 1000.
- Blocks autonomy: no. Affects tasks: 20, 22.
- Answer: default accepted
- Superseded by D20/D22 (task 02b): compose mounts only `../snapshot:/snapshot:ro`; the service writes nothing (state in memory or in Convex), so there is no `data/db` and no writable path besides `/tmp`; `user: "1000:1000"` is kept. Affects tasks: 20, 22.

### S17 — Demo page: compose service or dev server
- Docs: `docs/10` §5 (compose `demo` = nginx serving `examples/portfolio-demo` on 5173), `docs/08` §15 (`pnpm --filter ./examples/portfolio-demo dev` on 5173, "loads the local widget build", which lives in `packages/widget/dist`).
- Question: how does the nginx-served folder get the widget file, and which one is the reference?
- Default if unanswered: a copy step puts `askfolio-chat.js` into `examples/portfolio-demo/assets/` (gitignored); both ways serve the same folder; never both at once.
- Blocks autonomy: no. Affects tasks: 19, 20.
- Answer: default accepted

### S18 — Ownership of `/data/db` on a fresh Fly volume
- Docs: `docs/06` §7 (`USER node`, `/data/db` owned by `node`, `snapshot apply` as root), D18. Fly volumes are root-owned when created.
- Question: who creates and chowns `/data/db`?
- Default if unanswered: the image entrypoint starts as root, creates `/data/db` and `/data/snapshots`, chowns `db` to `node`, then drops to `node` with `setpriv`; skipped when not root (compose).
- Blocks autonomy: no. Affects tasks: 20.
- Answer: default accepted
- Superseded by D21 (task 02b): no volume, hence no entrypoint `chown` and no privilege drop; the image runs as `node` from the start. Affects tasks: 20 (none of this applies).

### S35 — Scheduled jobs on a suspended machine
- Docs: `docs/05` §8 (retention hourly, backup at 03:30 UTC), D18 (`auto_stop_machines = "suspend"`).
- Question: a suspended machine runs no timers; are missed jobs caught up?
- Default if unanswered: on resume (wall-clock gap detector of `docs/05` §2.4) run retention and the backup if the day's backup is missing.
- Blocks autonomy: no. Affects tasks: 12, 14, 20.
- Answer: default accepted
- Superseded by D22 (task 02b): retention runs as a Convex cron, independent of the machine, and there is no backup job. Only a development service using `MemoryStateStore` runs an in-process hourly timer; the gap detector of task 14 remains for the HTTP agent only.

### S36 — `push --target fly` to a suspended machine
- Docs: `docs/07` §2.6, §4 (`transport_failed`: "machine stopped" fixed by `fly machine start`).
- Question: should `push` wake the machine?
- Default if unanswered: when `ASKFOLIO_PUBLIC_URL` is set, `push` calls health once before the transport; otherwise rely on flyctl and the documented troubleshooting.
- Blocks autonomy: no. Affects tasks: 10, 20.
- Answer: default accepted
- Superseded by D20 (task 02b): there is no ssh or sftp transport; `fly deploy` restarts the machine whatever its state, so no wake-up call is needed. `ASKFOLIO_PUBLIC_URL` serves only the health check after the deploy.

### S37 — Default model and routing may not exist together
- Docs: `docs/05` §2.2 (OpenRouter default `{"provider":{"data_collection":"deny","zdr":true,"require_parameters":true}}` excludes hosts that retain prompts, including DeepSeek first-party), `docs/10` §1 (default model `deepseek/deepseek-v4.1-flash-1017`), §2.3 (`gpt-6-luna`). Model availability under these flags cannot be verified from the documents.
- Question: what if no endpoint satisfies the default routing for the default model?
- Default if unanswered: the task 02 readiness check detects it; the owner picks `ASKFOLIO_LLM_PROVIDER_OPTIONS` or another model; agents never remove the privacy flags.
- Blocks autonomy: no. Affects tasks: 02.
- Answer: default accepted, with the order of relaxation fixed: if no OpenRouter endpoint satisfies the default routing for the default model, task 02 drops `zdr` first and keeps `data_collection: deny`; changing the model comes after.

### S38 — Testing production before the portfolio integrates the widget
- Docs: `docs/10` §6 (production origins must be `https`), `docs/06` §4.3 (Turnstile hostname must match an allowed origin), `docs/07` §3.7 step 4 ("open the portfolio").
- Question: the local demo page cannot reach the Fly app; is there a staging origin for end-to-end browser checks of production?
- Default if unanswered: agents verify production through health, session refusal with the dummy token, snapshot list and log export; browser checks on production are in the human checklist of task 22.
- Blocks autonomy: no. Affects tasks: 20, 22.
- Answer: default accepted
- Changed by D20/D22 (task 02b): agents verify production through health (including `state`), the session refusal with the dummy token, `fly releases --image`, the machine metadata and `log export` from the production Convex deployment (task 20); browser checks and the manual Fly trial stay in the task 22 checklist.

### S39 — License and publication
- Docs: `README.md` (License section), D13 (license before first public release; npm package and GitHub release asset).
- Question: license, npm scope ownership, release process?
- Default if unanswered: `"license": "UNLICENSED"`; no publication in this backlog; listed for the human in task 22.
- Blocks autonomy: no. Affects tasks: 01, 22.
- Answer: the license is MIT (LICENSE file at the repository root, README updated). `"license": "MIT"` in every package.json from task 01. Publication to npm and GitHub releases stays out of the backlog and in the task 22 human checklist.

## Widget

### S21 — AI disclosure wording
- Docs: `docs/06` §10.1 ("You are chatting with an AI assistant. Answers are generated from my documents and may contain errors." shown permanently in the widget), `docs/08` §8 (`panel.disclosure`: "AI assistant. Answers may contain mistakes.").
- Question: which text is shown permanently in the panel?
- Default if unanswered: the `docs/08` copy table (owner of UI strings); the owner may switch to the `docs/06` text.
- Blocks autonomy: no. Affects tasks: 18.
- Answer: default accepted

### S42 — Unspecified widget behaviours
- Docs: `docs/08` §7 (three suggestions per scope), §2 (`hide-when-unavailable` "at load time"), §7 (client-side checks use limits).
- Question: does clicking a suggestion send it? Does a hidden widget reappear when the service recovers? Which limits apply before a session exists?
- Default if unanswered: a suggestion fills the input like a draft; no re-check until reload; shared defaults until the session response provides `limits`.
- Blocks autonomy: no. Affects tasks: 18, 19.
- Answer: default accepted

## State store and deployment (architecture revision, task 02b)

### S52 — Where the `StateStore` shapes live, and who supplies the time
- Docs: `AGENTS.md` ("every contract used by two packages … is a Zod schema in `@askfolio/shared`"), `docs/02` §3.5 and D22 (the `StateStore` interface lives in `@askfolio/state`), `docs/05` §8.2 (limits, the budget and `reservedUsd` travel as arguments; nothing says where the current time comes from), `docs/05` §8.3 (Convex functions validate their arguments).
- Question: are the input and result types of `StateStore` shared contracts that need Zod schemas in `@askfolio/shared`? Do Convex functions read the clock (`Date.now()`) or receive the time from the service?
- Default if unanswered: TypeScript types in `@askfolio/state`, which owns the interface (D22), with `v` validators at the Convex function boundary; shapes also used by the API (scope, error codes, budget state) come from `@askfolio/shared`. The service passes `now` (epoch milliseconds, from its injectable clock) with every call, so both implementations agree on UTC windows and tests use a fake clock.
- Blocks autonomy: no. Affects tasks: 04a, 04b, 12, 16, 17.
- Answer: (supervisor arbitration, 2026-10-21) the `StateStore` interface and the Zod schemas of the records it exchanges are a contract between `service` and `state`, so they live in `@askfolio/shared` (types inferred, `AGENTS.md` "Shared contracts"); `@askfolio/state` holds the implementations (memory, Convex), the conformance suite and the Convex functions, which keep `v` validators at their boundary. The caller (the service) supplies `now` (UTC epoch milliseconds) to every operation that depends on time, so both implementations and the tests share one clock; Convex functions use the passed `now` for windows, expiries and the ledger day, and the server time only in the retention cron. The matching edits of `docs/05` §8.2, `docs/02` §3.2, §3.4, §3.5 and §4, `AGENTS.md` (layout) and one Consequences line in D22 are prepared but not applied yet (docs edit pending the owner's permission, task 02b); until they land, tasks 03, 04a, 04b, 12 and 12a follow this answer.

### S53 — Order of Turnstile and session creation; job-offer quota consumed by an extraction failure
- Docs: `docs/03` §2.1 (order of checks ending "admission in the state store … → (job-offer only) PDF extraction → stream opens", and "A request rejected at any step consumes no quota and no budget"), its Decision (the admission steps run as one atomic mutation that increments the counters when all pass), `docs/05` §8.2 (`sessions.create` counts, checks the budget, inserts and increments in one mutation), `docs/03` §4.1 (no order between Turnstile and the session quota).
- Question: a PDF that fails extraction (`422`) after a successful admission has already consumed the job-offer quota, which contradicts "rejected at any step consumes no quota" (and replaces the S24 default). And is Turnstile verified before or after `sessions.create`?
- Default if unanswered: follow the order of `docs/03` §2.1: a `422 document_unreadable` after admission consumes the job-offer quota; the service calls `finishTurn` with no ledger row and a question-log row with `finish = 'error'`. Extraction never runs before admission. For sessions, Turnstile is verified first and `sessions.create` runs only on success, so a Turnstile failure consumes nothing and the per-IP session quota counts verified creations only.
- Blocks autonomy: no. Affects tasks: 12, 17.
- Answer: (supervisor arbitration, 2026-10-21) admission stays before PDF extraction (it keeps unadmitted requests from making the service parse PDFs). The rule becomes: a request rejected before admission consumes no quota and no budget; once admitted, a later failure such as a `422 document_unreadable` on PDF extraction has consumed the job-offer quota (no budget is spent, no model was called). The wording of `docs/03` §2.1 (and `docs/06` §4.7, `docs/09` §3) is prepared but not applied yet (docs edit pending the owner's permission, task 02b). The Turnstile order was not arbitrated: the default applies (Turnstile first, then `sessions.create`). Task 17 records the `422` question-log row as its own default.

### S54 — Convex code generation and a development deployment for the backlog
- Docs: `AGENTS.md` ("Functions are deployed only from the owner's machine with `npx convex deploy` and a deploy key, by `askfolio push --target fly`"), `docs/05` §8.3 (`_generated/` committed; tests with `convex-test`, never a real deployment), `docs/10` §6 ("To develop against Convex, set both state variables to a development deployment of `packages/state`").
- Question: may backlog agents deploy the functions to a development deployment to verify them in the real Convex runtime, and how is `_generated/` produced if code generation needs a deployment?
- Default if unanswered: yes, to the owner's development deployment of R8 only, with its development deploy key (`npx convex dev --once`, which deploys to that deployment only), in the verification steps of tasks 04b, 10a, 12, 12a and 22; `_generated/` from `convex codegen`, run with the development key if it needs a deployment. Production receives functions only through `askfolio push --target fly` (task 20). The `AGENTS.md` sentence is read as being about production deployments.
- Blocks autonomy: no. Affects tasks: 02, 04b, 10a, 12, 12a, 20, 22.
- Answer: (supervisor arbitration, 2026-10-21) the production deployment receives functions only through `askfolio push --target fly` (task 20); the development deployment of R8 may be deployed by backlog verification steps with the development deploy key (`npx convex dev --once`), and `_generated/` may be produced the same way when code generation needs a deployment. Automated tests never call a deployment. The matching wording of `AGENTS.md` ("State store") and `docs/10` §6 is prepared but not applied yet (docs edit pending the owner's permission, task 02b).

### S55 — How `push` runs the Convex CLI
- Docs: `docs/07` §2.6 step 2 ("runs the Convex CLI's `convex deploy` from its bundled `@askfolio/state` package", marked "Not verified yet"), §1.3 (`askfolio` never reads `CONVEX_DEPLOY_KEY`; the Convex CLI runs with the owner's environment).
- Question: how does the CLI locate and run the Convex CLI without a shell or an `npx` download?
- Default if unanswered: resolve the installed `@askfolio/state` directory with `import.meta.resolve("@askfolio/state/package.json")`, run the `convex` binary of that package's own dependency with `process.execPath` and an argument array, environment passed through unchanged; checked offline in task 10 (`--version` from the resolved directory) and live in task 20.
- Blocks autonomy: no. Affects tasks: 10, 20.
- Answer:
