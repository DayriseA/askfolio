# 34 — Operator guide, `AGENTS.md` pointer and `askfolio guide`
**Status:** done
**Depends on:** 32, 33
**Human required:** no
**Size:** M
## Goal
An agent opened in the Askfolio repository and asked to operate it for an owner ("here are the GitHub links of these projects, with their tiers; prepare the cards, validate them, build the snapshot, then deploy to production") knows what to do, which commands to run, and where to stop and ask. `docs/12-operator-guide.md` gives the whole path; the top of `AGENTS.md` points to it; `askfolio guide` prints it for those without a clone.
## Governing documents
- `docs/07-maintainer-cli.md` (every command; §2.1, §2.9 to §2.11, §3), `docs/04-snapshot-and-manifest.md` §6.7 (the agent's contract, privacy), `docs/06-security-and-abuse.md` §10 and §12, `docs/10-configuration-reference.md`
- `docs/02-architecture.md` §13 (a new row, covered by D21)
- `docs/decisions/D21-card-writers-api-or-local-agent.md`
- `AGENTS.md`, `CLAUDE.md`
- `00-spec-feedback.md` S97 (all), S95 (m)
## Scope
### In
- `docs/12-operator-guide.md`, for an agent or an owner operating Askfolio, neutral and current:
  - the owner workspace, separate from the repository and named by `--workspace`; what lives where; what is never committed;
  - adding projects and choosing tiers (the tier is the owner's call);
  - cards on either writer: `card prepare`, writing `card.json` (one sub-agent per card as an option, each confined to its prepared directory), `card check --json` and the iteration loop, the owner's review of `CARD.preview.md`, `build --cards local`; the API writer and its variables;
  - build, local push, the local stack, eval (targeted cases, the full built-in set), deployment (`push --target fly:<app>`);
  - every command with its `--json` document and exit codes, by reference to `docs/07` sections, plus the table of exit codes and what to do for each;
  - the stop points of S97 (d), and what stays human at the first production setup: accounts, browser logins, the Turnstile widget;
  - the privacy note of `docs/04` §6.7, stated neutrally: with a local agent, private and `summary-only` code goes to that agent's provider, as it goes to the API provider on the default path; the terms of the owner's subscription are the owner's business;
  - frugality with paid calls: targeted runs, and rerun only the failing case.
- `AGENTS.md`: one line at the top: "If the task is to operate Askfolio for an owner (cards, snapshot, deployment) rather than to change its code, read `docs/12-operator-guide.md`." Its layout block and document list name `docs/12`.
- `docs/02` §13: the row of `12-operator-guide.md`; `docs/11` §1.7 unchanged (V1), the V1.1 item of §2 checked when done.
- `askfolio guide` (`docs/07` §2.11): the guide embedded in the npm package at build time, printed byte for byte, no workspace, no variable, no file written; a test that the embedded copy equals `docs/12`; `guide` in `CLI_COMMANDS`.
- A cold read: a fresh agent given only `docs/12` answers a fixed checklist (the commands of each step, the stop points, what to do on exits 5, 6 and 10, how to run one sub-agent per card); gaps are fixed in the guide and the result is recorded.
### Out (explicitly deferred to which task)
- Operating the owner's real workspace with the guide: 35.
## Deliverables
- `docs/12-operator-guide.md`, `AGENTS.md`, `docs/02` §13 row, the `guide` command and its test, execution notes with the cold-read result.
## Acceptance criteria
1. `askfolio guide` prints `docs/12-operator-guide.md` byte for byte, in the container and on the Windows host; it needs no workspace and writes nothing.
2. The cold-read checklist is answered fully from `docs/12` alone.
3. Lint, typecheck, test and build pass; no raw control byte in the edited files.
## Verification
```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build                                  # container
node packages/cli/dist/bin.js guide | cmp - docs/12-operator-guide.md && echo same      # container
pnpm install --frozen-lockfile && pnpm build && node packages/cli/dist/bin.js guide | cmp - docs/12-operator-guide.md && echo same   # on the host
```
## Notes for the implementer
- Frugality: no paid model call. The cold read is an agent session, not an `ASKFOLIO_LLM_*` call.
## Execution notes

### What was done
- `docs/12-operator-guide.md` (new): the short path for the typical request (section 1); ground rules: the repository and the owner workspace, secrets, `--json` and every command's document, the agent's own tool permissions (2); setup: tools and logins, workspace and profile, projects and tiers (3); cards: prepare, write, one sub-agent per card with a brief, the check loop with a fix per `step`, the owner's review, the API writer (4); build and review (5); local push and the local stack (6); evaluation, targeted and full, with a minimal cases file (7); production deployment (8); exit codes 0 to 12 and what to do (9); privacy (10); lessons from real runs (11); what stays human at the first production setup (12); maintenance (13). Neutral, placeholders only, no owner names or private paths.
- Stop points (S97 (d)), each marked `**Stop point…**`: each project's tier (with the `summary-only` confidentiality confirmation), a scan finding that is not an evident false positive, publishing a personal data item, the profile's content, a card still failing after five rounds, the owner's review of the previews, and the explicit approval of every production deployment.
- Lessons, from tasks 24 to 33: flyctl logins expire after 30 days (`fly auth whoami` first; `push` checks it, task 28); no `[build]` in `fly.toml` (task 28); `fly secrets set` refused by the agent's permission classifier, the owner runs it, `--stage` before the first machine (task 28); writing `card.json` in the workspace may need the owner's permission, granted neutrally, never worked around (tasks 31, 32); `project update` can bring new scan findings, which go to the owner (task 32 review); the full eval before a production push after a prompt change and before the first one (`AGENTS.md` step 6, task 35); a dry run runs no tool; the raised session limit for eval (task 26); frugality, with the measured costs (0.03 USD per API card, about 0.10 USD per full eval, tasks 26 and 33); the Windows path limit (task 27); the Convex `ExperimentalWarning` (task 28); a production chat turn needs a real Turnstile token (task 28).
- `askfolio guide`: `packages/cli/scripts/embed-guide.mjs` copies `docs/12` byte for byte to `packages/cli/guide/12-operator-guide.md` (git-ignored), run by the package `build` before `tsc` and by the test suite's global setup (`test/global-setup.ts`); `guide` in the package `files`; `src/commands/guide.ts` writes the file to stdout unchanged (no redaction, `EPIPE` ignored), `ignoresJson`, no workspace; `"guide"` in `CLI_COMMANDS` (reads only `ASKFOLIO_ENV` and `ASKFOLIO_LOG_LEVEL`).
- Docs: `AGENTS.md` (the pointer line at the top, item 6 of the reading list, `12-operator-guide.md` and `packages/cli/guide/` in the layout); `docs/02` §13 row (covered by D21); `docs/07` §2.11 one "Decision (this document):" sentence on the embedding; `docs/11` §2 guide item checked (§1.7 unchanged).
- Tests: `packages/cli/test/guide.test.ts` (9): the printed text equals `docs/12` byte for byte, no normalisation, with `env: {}` and an empty directory left empty; `--json` before or after the command and an unknown `--workspace` change nothing; usage errors; the embedded copy equals `docs/12`, `files` holds `guide`, the build runs the embed script first; `docs/12` is UTF-8 with LF only and no other control byte; a missing copy is `internal_error` with nothing printed; `EPIPE` ignored, other stream errors not; the guide's §9 table equals `CLI_EXIT_CODES` and covers exits 0 to 12; the guide names every command and the stop points. `commands.test.ts`: `init` creates exactly `.askfolio`, `.gitignore`, `askfolio.yaml` and `profile/PROFILE.md`, so no agent instruction file. `shared` `config.test.ts` +1 (`guide` reads no command variable).

### Decisions and feedback items
- S97 (a) to (e) defaults applied; S95 (m) applied in the sub-agent brief (section 4.3: read only the prepared directory, write only `card.json`, run only `card check`, stop on stale or missing, report injected instructions).
- Decision (`docs/07` §2.11): the build-time copy to `packages/cli/guide/`, git-ignored, so `docs/12` is the only source; the text is printed byte for byte.
- The guide's §1 sends the request through the local writer, which the request in S97 describes, and keeps the API writer as the default of `askfolio build` for the command line (section 4.5).
- `docs/02` §4 (layout) is left unchanged: D21 covers the §13 row only.

### Cold read (scope item, acceptance criterion 2)
- A fresh general-purpose agent read only `docs/12` and answered a fixed checklist: the commands of each step with their flags; every stop point and what to show; exits 5, 6 (each code) and 10 (each code); how to run one sub-agent per card; the workspace and what is never committed; what stays human; the pre-production checks; permission refusals; paid runs and frugality; anything unclear. No paid model call.
- It answered every item from the guide alone, and listed 17 gaps or ambiguities. Fixed in the guide: the cases-file format (a minimal example and the checks, section 7); the value of `ASKFOLIO_PUBLIC_URL` and the source of `<app>` (section 8); how `CONVEX_DEPLOY_KEY` reaches the push and who may run it (2.2); the `summary-only` confidentiality confirmation made part of the tier stop point (3.3); `llm_unavailable` only on the API path (9); the sub-agent stops on `stale` or `missing` (4.3); the CLI invocation placeholder in the brief (4.3); where the workspace may live (2.1); `fly.toml` in the workspace's `.gitignore` when under git, and `<checkout>/snapshot/` as the git-ignored local target (2.1); the first-setup commands listed (12); the full eval before the first production push (7); the preview review versus the build's diff (4.4); the report file names (4.1, 9); when to ask about the writer's provider (10); the default `--service-url` (7); the GitHub page link turned into a clone URL (3.3); a note in section 1 that the local stack, eval and production still need keys.
- Not changed: the agent's own cost on the local path is the owner's subscription, not measurable by the CLI.

### Verification
- Container: `pnpm lint`, `pnpm typecheck`, `pnpm test` (shared 298, state 273, widget 219, cli 688 (679 before), service 815), `pnpm build` pass; `node packages/cli/dist/bin.js guide | cmp - docs/12-operator-guide.md && echo same`: `same`, and the same with `--json`. `npm pack --dry-run` in `packages/cli` lists `guide/12-operator-guide.md`.
- Host (Windows): `pnpm install --frozen-lockfile && pnpm build` pass; Git Bash `node packages/cli/dist/bin.js guide | cmp - docs/12-operator-guide.md`: `same`; PowerShell, redirected to a file from an empty temporary directory: exit 0, 37,301 bytes equal to `docs/12`, only the output file in the directory.
- No raw control byte in the edited files. No paid model call. No container or background process left.

### Follow-ups
- Task 35: the operator run with `docs/12` as the only briefing; fix in `docs/12` what the operator had to look for elsewhere.

### Review
The independent review approved with fixes. It checked every command, flag, `--json` shape and exit code of `docs/12` against the CLI and found them correct. The supervisor accepted every finding, fixed in one commit:
1. Major: `embed-guide.mjs` used `copyFileSync`, whose `fchmod` of the target fails with `EPERM` in the dev container once the Windows host has written the copy (root-owned on the bind mount), so every later container test and build failed. Reproduced (host embed, then container embed: `EPERM`, `syscall: 'copyfile'`). The script now writes the bytes it reads (`writeFileSync(TARGET, readFileSync(SOURCE))`), and its comment says that either side may own the file. Verified: container baseline, host build, then container baseline again with the host-written copy present, all passing.
2. Minor: `askfolio guide` exited 2 on an invalid `ASKFOLIO_ENV`, against "needs no variable". Commands marked `configFree` (only `guide`) now skip the environment validation, as `--help` does. New test: `ASKFOLIO_ENV=bogus`, `ASKFOLIO_LOG_LEVEL=loud` and an invalid URL give exit 0, no stderr and the guide byte for byte; `docs/07` §2.11 says it. On the host, `ASKFOLIO_ENV=bogus … guide | cmp` gives the same bytes.
3. Nit: `docs/12` says that `node <checkout>/packages/cli/dist/bin.js` needs a build of the checkout on the host first.
- After the fixes: container lint, typecheck, test (shared 298, state 273, widget 219, cli 689, service 815) and build pass, before and after the host build; `guide | cmp` gives `same` in the container and on the host.
