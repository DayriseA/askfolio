# 09 — CLI build orchestration
**Status:** todo
**Depends on:** 08
**Human required:** no
**Size:** M
## Goal
`askfolio build [--project <id>]... [--force] [--no-cards]` builds `.askfolio/snapshot/` incrementally per project from the stages of tasks 06-08, writes `meta.json`, `index.md`, `manifest.json` and `lock.json`, validates the snapshot with the shared validator, and prints the card diff and summary. `project remove` regenerates `index.md` and `manifest.json` without any LLM call. A first real build of the owner's workspace runs with R1.
## Governing documents
- `docs/07-maintainer-cli.md` §2.5 (build steps, failure handling, output, `--json`), §2.4 (remove regeneration), §1.2 (exit priority 5, 7, 6, 4)
- `docs/04-snapshot-and-manifest.md` §2 (lock fields, atomic write, pin rules), §3 (manifest and meta), §4.3, §6.5 (review workflow, hand-modification check), §6.6, §7 (`index.md` format, `PROFILE.md` copy and scan), §5.1 (scan targets and timing)
- `docs/02-architecture.md` §5.1-5.2, §10
- `00-spec-feedback.md` S31 (index stack source), S33 (expected personal-data findings), S51 (allowlist targets for cards and `index.md`)
## Scope
### In
- Per project, in order:
  1. resolve a missing pin, or a pin whose `ref` differs from `askfolio.yaml` (and say so); fetch the pinned commit;
  2. files stage (task 06) when `filesKey` differs from the lock or with `--force`; scan the filtered set (task 07), all tiers, before any card call;
  3. card stage (task 08) when `cardKey` differs or with `--force`; scan the generated card text;
  4. otherwise reuse the directory after checking its tree hash against `lock.json` (`projects/<id> was modified by hand; run askfolio build --project <id> --force`).
- Assemble `projects/<id>/` in `work/` (`CARD.md`, `meta.json`, `files/` except summary-only), then replace `.askfolio/snapshot/projects/<id>/` atomically; drop summary-only files after card generation.
- `meta.json` per `ProjectMeta`: `source.url` only for `public` (`null` otherwise), local paths never written.
- `--no-cards`: files stage only; keep the previous `CARD.md` if any; set `cardPending: true`.
- Copy and scan `profile/PROFILE.md`; generate `index.md` (header `# Projects of <owner.name>`, one line per project in `askfolio.yaml` order with the exact format of §7, date-free); scan `index.md`; write `manifest.json` (`formatVersion: 1`, `builtAt`, `cliVersion`, `owner.name`, limits, profile and index hashes, projects with `dirHash`, `fileCount`, `bytes`).
- Validate `.askfolio/snapshot/` with `validateSnapshot` from `@askfolio/shared/node`.
- Write `lock.json` atomically at the end: `configSha256`, `profileSha256`, per project `filesKey`, `filesHash`, `cardKey`, `cardPromptVersion`, `cardModel`, `cardPending`, `dirHash`, `builtAt`.
- A failing project keeps its previous directory and lock entry; others still build; exit code = highest-priority failure (5, then 7, 6, 4).
- Output: one status line per project (`files ✔ N files, X MiB`, `card ✔ regenerated (<cardPromptVersion>)`, `reused`), unified diff of every changed `CARD.md` against the previous snapshot (new cards in full), summary `N cards changed. Review them, then run: askfolio push --target <target>`; `--verbose` filter counts per reason; `--json` document of §2.5.
- `project remove` (task 05) now regenerates `index.md` and `manifest.json` in the local snapshot.
### Out (explicitly deferred to which task)
- `push` preconditions, packaging and deploy: 10.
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
pnpm --filter @askfolio/cli test -- build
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
