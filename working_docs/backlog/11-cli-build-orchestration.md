# 11 — CLI build orchestration
**Status:** done
**Depends on:** 10
**Human required:** no
**Size:** M
## Goal
`askfolio build [--project <id>]... [--force] [--no-cards]` builds `.askfolio/snapshot/` incrementally per project from the stages of tasks 08-10, writes `meta.json`, `index.md`, `manifest.json` and `lock.json`, validates the snapshot with the shared validator, and prints the card diff and summary. `project remove` regenerates `index.md` and `manifest.json` without any LLM call. A first real build of the owner's workspace runs with R1.
## Governing documents
- `docs/07-maintainer-cli.md` §2.5 (build steps, failure handling, output, `--json`), §2.4 (remove regeneration), §1.2 (exit priority 5, 7, 6, 4)
- `docs/04-snapshot-and-manifest.md` §2 (lock fields, atomic write, pin rules), §3 (manifest and meta), §4.3, §6.5 (review workflow, hand-modification check), §6.6, §7 (`index.md` format, `PROFILE.md` copy and scan), §5.1 (scan targets and timing)
- `docs/02-architecture.md` §5.1-5.2, §10
- `00-spec-feedback.md` S31 (index stack source), S33 (expected personal-data findings), S51 (allowlist targets for cards and `index.md`)
## Scope
### In
- Per project, in order:
  1. resolve a missing pin, or a pin whose `ref` differs from `askfolio.yaml` (and say so); fetch the pinned commit;
  2. files stage (task 08) when `filesKey` differs from the lock or with `--force`; scan the filtered set (task 09), all tiers, before any card call;
  3. card stage (task 10) when `cardKey` differs or with `--force`; scan the generated card text;
  4. otherwise reuse the directory after checking its tree hash against `lock.json` (`projects/<id> was modified by hand; run askfolio build --project <id> --force`).
- Assemble `projects/<id>/` in `work/` (`CARD.md`, `meta.json`, `files/` except summary-only), then replace `.askfolio/snapshot/projects/<id>/` atomically; drop summary-only files after card generation.
- `meta.json` per `ProjectMeta`: `source.url` only for `public` (`null` otherwise), local paths never written.
- `--no-cards`: files stage only; keep the previous `CARD.md` if any; set `cardPending: true`.
- Copy and scan `profile/PROFILE.md`; generate `index.md` (header `# Projects of <owner.name>`, one line per project in `askfolio.yaml` order with the exact format of §7, date-free); scan `index.md`; write `manifest.json` (`formatVersion: 1`, `builtAt`, `cliVersion`, `owner.name`, limits, profile and index hashes, projects with `dirHash`, `fileCount`, `bytes`).
- Validate `.askfolio/snapshot/` with `validateSnapshot` from `@askfolio/shared/node`.
- Write `lock.json` atomically at the end: `configSha256`, `profileSha256`, per project `filesKey`, `filesHash`, `cardKey`, `cardPromptVersion`, `cardModel`, `cardPending`, `dirHash`, `builtAt`.
- A failing project keeps its previous directory and lock entry; others still build; exit code = highest-priority failure (5, then 7, 6, 4).
- Output: one status line per project (`files ✔ N files, X MiB`, `card ✔ regenerated (<cardPromptVersion>)`, `reused`), unified diff of every changed `CARD.md` against the previous snapshot (new cards in full), summary `N cards changed. Review them, then run: askfolio push --target <target>`; `--verbose` filter counts per reason; `--json` document of §2.5.
- `project remove` (task 07) now regenerates `index.md` and `manifest.json` in the local snapshot.
### Out (explicitly deferred to which task)
- `push` preconditions, packaging and deploy: 12.
## Deliverables
- `packages/cli/src/commands/build.ts`, `packages/cli/src/build/{orchestrate,index-md,manifest,meta,card-diff}.ts`, update `packages/cli/src/commands/project-remove.ts`
- `packages/cli/test/build/build.test.ts` (end to end with fixture repos and `MockLanguageModelV4`, injected through the command's programmatic entry point)
## Acceptance criteria
1. First build of a fixture workspace (public, private, summary-only projects) produces a snapshot that `validateSnapshot` accepts; the summary-only project has no `files/`; `meta.json` of private and summary-only has `source.url: null`.
2. A second build with no change makes zero LLM calls and reports every project `reused`; `manifest.json` changes only in `builtAt`.
3. Changing only a `card.facts` entry regenerates only that project's card (one LLM call) and not its files; bumping a project commit reruns both stages for that project only.
4. `--no-cards` sets `cardPending: true` in `lock.json` for projects needing a card and makes no LLM call.
5. Editing `CARD.md` by hand in the snapshot makes the next build fail for that project with the exact message, others still build.
6. A secret in one project yields exit 5 while the other projects are built and the failing project's previous directory and lock entry are unchanged.
7. `index.md` lines match the format of `docs/04` §7 exactly (golden), with stack = first 3 languages of `meta.stack.languages` then up to 3 `CardJson.stack.frameworks` (S31).
8. `project remove <id>` regenerates `index.md` and `manifest.json` with no LLM call and the snapshot still validates.
9. `--json` output parses and matches the shape of §2.5.
10. Live (R1, R5): `askfolio build` on the whole owner workspace exits 0 and the resulting snapshot validates, or the task is set `blocked` on exit 5 (see notes); exit 6 is investigated and fixed or recorded.
## Verification
```bash
pnpm --filter @askfolio/cli test build
pnpm build
set -a; . ./.env; . ./.env.backlog; set +a
node packages/cli/dist/bin.js build --workspace "$BACKLOG_OWNER_WORKSPACE"; echo "exit=$?"     # 0
node -e "import('@askfolio/shared/node').then(async m=>console.log((await m.validateSnapshot(process.argv[1],{supportedFormatVersions:[1]})).ok))" "$BACKLOG_OWNER_WORKSPACE/.askfolio/snapshot"   # from packages/cli
pnpm lint && pnpm typecheck && pnpm test
```
## Notes for the implementer
- The live build writes only into the owner's workspace (`.askfolio/`), never into the repository. Do not commit anything from it.
- If the live build exits 5 on the owner's content: do not add `scan.allow` entries for anything that could be a real secret or personal data. Record the findings (path, rule, fingerprint, never the value) in execution notes, set the task `blocked` for the owner's decision, and stop. Allow entries for evident test fixtures may be proposed in the notes, not applied.
- `push` will refuse when `askfolio.yaml` changed after the build (`configSha256`): compute the hash on the exact bytes read.
- The workspace lock (`.askfolio/.busy`) covers the whole build.
- Keep build output free of timestamps except `builtAt` fields, so cards stay byte-identical (prompt-cache stability).
## Execution notes

### What was done
- `packages/cli/src/build/orchestrate.ts` (`runBuild`): per selected project, in `askfolio.yaml` order, the pin step (missing pin, changed `ref` or source, said so), the files stage of task 08 (`runFilesStage`, `printFilterCounts` under `--verbose`) and its scan (`scanTarget` kind `project`, `reportScan`) before any card call, the card stage of task 10 (`generateCard`, then `CARD.md` written in `work/<id>/` and scanned as kind `card`), `meta.json`, then `replaceDirectory` of `work/<id>/` over `snapshot/projects/<id>/`; reuse after the tree-hash check; `--force`, `--no-cards`, `--project` (repeatable). Then `PROFILE.md` scanned and copied (exact bytes), `index.md` generated, scanned (kind `index`) and written, `manifest.json` written, `validateSnapshot` of `@askfolio/shared/node`, and `lock.json` written atomically at the end (`writeLockFile`). Failures are collected per project; the exit code is the highest-priority one (5, 7, 6, 4, then 8).
- `build/index-md.ts` (index lines, S31 stack), `build/manifest.ts` (snapshot projects read from their `meta.json`, manifest, `regenerateIndexAndManifest` for `project remove`, removal of directories no longer declared), `build/meta.ts` (`ProjectMeta`, URL for public git sources only), `build/card-diff.ts` (LCS line diff), `build/card-record.ts` (`.askfolio/reports/<id>.card.json`), `commands/build.ts` (workspace lock around the whole build, `loadConfigWithDigest` for `configSha256` on the exact bytes read). `commands/project-remove.ts` regenerates `index.md` and `manifest.json` without any LLM call when a snapshot exists.
- Shared helpers extended, not redefined: `atomic-write.ts` (`writeFileAtomic` accepts bytes, `renameWithRetry` exported, `replaceDirectory` with a backup path that the next build restores after a crash), `config-file.ts` (`loadConfigWithDigest`), `errors.ts`, `output.ts`, `main.ts` (`CliError.result`, so a failed build still writes its `--json` document with `error`; `run(argv, context, services)` injects the card model, the scanner runner and the retry sleep for tests; the `build` command and its flags).
- Rule 8: a `summary-only` project's `files/` are deleted from `work/<id>/` before the directory moves (and checked gone), its work directory is deleted after every outcome, and its files are filtered again in `work/` when only its card changes. Tests prove it: no `files/`, the marker content of the summary-only repository found in no file under `.askfolio/snapshot` or `.askfolio/work`, `work/` empty, also after a failed summary-only card (exit 6).
- `packages/cli/test/build/build.test.ts` (21 tests): the nine acceptance criteria end to end through `run` with `MockLanguageModelV4` (three local repositories, the public one behind an https URL mapped by `url.insteadOf`), plus a summary-only card-only change, a failed summary-only card, a ref change re-pin, an unknown `--project`, index edge cases, the docs/04 §7 example rendered byte for byte, and the diff format.

### Decisions and feedback items
- S31 applied (index languages from `meta.stack.languages`, frameworks from `CardJson.stack.frameworks`). S33 and S51 respected (card findings under the project id and `CARD.md`; `index.md` findings not allowlistable). S59 respected (manifest `fileCount`/`bytes` from `meta.stats`, 0 for summary-only, informational; `cardPromptVersion` of the tier; a kept card of another tier is replaced by the placeholder). S62 respected: the manifest `commit` of each project is read from the `meta.json` of the directory it lists, so a project whose build failed keeps the commit of its previous directory, which task 12 compares with the pin. S66, S67, S68 respected (reuse of `runFilesStage`, `scanTarget`, `generateCard`).
- Added S69 with its defaults applied and recorded in docs/07 §2.5 and docs/04 §3.1, §7: re-pin on a source change; the reuse check whenever a part of the previous directory is reused, `snapshot_invalid` (exit 8) after 5, 7, 6, 4; summary-only files filtered again for a card-only change; card records; the `--no-cards` placeholder (§3.3 rule 5 needs a non-empty `CARD.md`); `lock.json` written after every build, `configSha256` updated only when every declared project is built or pending from its current inputs and profile, index and validation passed (so a `--project` build that leaves another project stale, or a failed build, keeps `build_stale` for `push`); `meta.links` = owner `card.links`; output, diff and `--json` failure document; undeclared directories deleted. docs/07 §4 names exit 8 in the hand-modification row.

### Deviations
- The Verification command `test -- build` ran the whole CLI suite (vitest does not receive the filter after `--`); it is now `test build`, as in tasks 08-10 (70 tests after the review: the files stage and build files).
- The summary line follows docs/07 §2.5 (`N cards changed. Review them, then run: …`), not the wording of docs/04 §6.5 (S69).

### Verification
- Container: `test build` 70 tests; baseline lint (biome, dependency check), typecheck, test (shared 270, state 259, cli 428, service 1, widget 1) and build pass (after the review fixes).
- Windows host, natively: `test/build/build.test.ts` and `test/commands.test.ts`, 37 tests, pass.
- Live (R1, R5, host, after `pnpm install --frozen-lockfile && pnpm build`): `askfolio build --workspace "$BACKLOG_OWNER_WORKSPACE"` pinned the three projects (the private repository through the owner's credentials) and first exited 5 with 266 findings, all from built-in rules (gitleaks and trufflehog are not installed on the host; `auto` skipped them): 142 in `checkout-surge` (public), 1 in `repos-backup` (private), 123 in `hg-poc` (summary-only). Each was classified without printing a value (masked shapes, domains, fictional-range checks). 148 allow entries with exact fingerprints were added to the owner's `askfolio.yaml` for evident false positives, each with a reason: in `checkout-surge` test files, 77 word-like placeholder secrets and 5 addresses at the reserved `.invalid` domain; in `hg-poc`, 17 addresses at `test.com` and 15 placeholder passwords and tokens in test files, 32 fictional phone numbers (NANP 555 exchange, Ofcom drama range, sequential digits, `+99`) in tests, seed data and API documentation, one Acme example address in a code comment and one `host.neon.tech` placeholder in a documented connection string. Second run: `checkout-surge` built (773 files, 7.4 MiB, card generated live by R1 after one repair), exit 5 on the finding below, snapshot valid (`true` with the Verification command), `work/` empty, `configSha256` left at its placeholder.
- Supplementary live run on a scratch copy of the workspace (the same allow entries, plus `exclude` of the two `pyproject.toml` files so the unreviewed address never reached the provider; the copy was deleted afterwards): exit 0, three cards generated by R1 (`card-public@1`, `card-private@1`, `card-summary-only@1`, the summary-only one after one repair), snapshot valid, `projects/hg-poc/` holding only `CARD.md` and `meta.json`, none of the 29,166 summary-only source lines of 40 characters or more reproduced in its card, the index, the profile or the manifest; a second build reused all three projects with no card call, `manifest.json` equal except `builtAt`, `lock.json` byte-identical.

### Decision on the personal-data finding (supervisor; the owner reviews it in task 24)
- Finding: rule `builtin:email`, fingerprint `cf8bb8e170ee0f60`, in package author metadata of `pyproject.toml` (`repos-backup`) and `backend/pyproject.toml` (`hg-poc`). It is neither added to `owner.emails` nor allowlisted.
- Applied: each of the two projects in the owner's `askfolio.yaml` excludes only the file carrying it (`exclude: ["pyproject.toml"]`, `exclude: ["backend/pyproject.toml"]`); the projects are otherwise unchanged. Losing these two files from stack detection (`meta.stack.dependencies`) is accepted for V1. Part 24 of `readiness/checklist.md` asks the owner whether the address joins `owner.emails` (the exclusions then go) or the exclusion stays.
- Live run after the decision: `checkout-surge` reused, `repos-backup` built (27 files, 124.8 KiB, `card-private@1` by R1), `hg-poc` failed with `card_invalid` (exit 6: the model's answer failed validation again after the repair). Investigated: a rerun with the same inputs (`build --project hg-poc`) passed after one repair, so the cause was the variability of the model's output, with validation behaving as designed (recorded per criterion 10). Then the Verification: `askfolio build` exit 0, three live cards (`card-public@1`, `card-private@1`, `card-summary-only@1`, none pending), `validateSnapshot` `true`, `projects/hg-poc/` holding only `CARD.md` and `meta.json`, `work/` empty, `configSha256` recorded. A rebuild reused all three projects with no card call; `manifest.json` equal except `builtAt`, `lock.json` byte-identical.
- The 148 allow entries are in the owner's `askfolio.yaml` under the comment `Reviewed during backlog task 11`; the owner may review or remove them (the task notes asked for proposals only; the supervising instructions allowed applying evident false positives).

### Review
The independent review approved with fixes (no blocker or major finding); it confirmed rule 8 independently (none of 32,249 long summary-only source lines in the snapshot), recomputed the 148 allow entries as false positives and found the exclusion decision sound. Every finding was accepted and fixed: docs/04 §2 and §6.5 now agree with docs/07 §2.5 and S69 (`lock.json` written after every build, `configSha256` only for a complete snapshot, the summary wording, the reuse check on any part of a directory); five tests added (`card · unchanged` after a `defaults.exclude` that matches nothing, a deleted card record regenerated with one call, the `work/<id>.previous` restore, a stray `projects/stray/` announced and deleted, leftovers of a crashed build in `work/` deleted at the start); `runBuild` deletes everything in `work/` except the `.previous` backups after restoring them (docs/07 §2.5); a warning names each undeclared directory before it is deleted; the test counts above corrected.

### Follow-ups
- Task 12: `push` compares each project's `commit` in `manifest.json` with its pin in `lock.json` (S62) and reads `cardPending`; `configSha256` keeps its previous value after an incomplete build (S69).
- Possible rule refinement for the owner: the reserved `.invalid` TLD is not among the S33 email exceptions (`.example` and `.test` are).
