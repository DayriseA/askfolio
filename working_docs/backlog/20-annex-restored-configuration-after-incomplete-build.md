# 20 — Annex: a restored configuration after an incomplete build

**Status:** done
**Depends on:** 18 (it touches the same code; can be taken earlier if the owner wants it sooner)
**Human required:** no
**Size:** M

Read `00-overview.md` first. This task is functional, not cleanup: it changes what `push` accepts. The
owner decides when to do it. No incident is known.

## The defect

`lock.json` records `configSha256`, the digest of the `askfolio.yaml` the snapshot was completely built
for. `push` refuses a snapshot when the current file's digest differs.

When a build is incomplete (one project fails), `runBuild` keeps the previous digest
(`packages/cli/src/build/orchestrate.ts`, where the lock is written: `configSha256: complete ?
input.configSha256 : previous.configSha256`), so that push reports the snapshot as stale. But the projects
that built successfully in that run are in the snapshot and their lock entries are up to date.

So this sequence passes every check of `push`:

1. `askfolio.yaml` is in state A, in which project X is `summary-only`. A complete build records
   `sha256(A)`.
2. The owner edits the file to state B (X becomes `public`, or loses an `exclude`, or gains an `include`)
   and builds. X is rebuilt from B, another project fails: the build is incomplete, the lock keeps
   `sha256(A)`.
3. The owner restores the file to state A, byte for byte (an undo, a `git checkout`).
4. `askfolio push`: the digest matches, each project's commit and directory hash match its lock entry, the
   snapshot validates. The snapshot is pushed with X as it was built from B.

`checkSnapshot` (`packages/cli/src/push/preconditions.ts`) compares commits, directory hashes, pending
cards, the profile, the scan allowlist and the forbidden terms. It does not compare a project's tier or
filters with the current file. The consequence can be files of a project the current configuration
declares `summary-only` in a pushed image, which is what rule 8 of `AGENTS.md` forbids.

The project already defends against this same sequence for `scan.allow` and for the forbidden terms
(`allowlistLines`, `forbiddenTermLines`, and the test of an allowlist entry removed after an incomplete
build in `packages/cli/test/build/recorded-scans.test.ts`).

## Governing documents

- `docs/04-snapshot-and-manifest.md` section 2 (`lock.json`, `configSha256`)
- `docs/07-maintainer-cli.md` sections 2.5 and 2.6 (what a build records, what push checks)
- `AGENTS.md` rules 3, 4 and 8; "How to make a change"

## Scope

### In

- **A regression test first**, reproducing the sequence above end to end and failing on the current code.
  Cover the tier change, and one filter change (an `exclude` removed in B).
- **The proof of completeness does not survive a change of the snapshot.** When an incomplete build has
  changed any project directory, the profile or the index, the lock must not keep a digest that a restored
  file can match. Record no digest, or one that no file can produce, and make push's message say that the
  last build was incomplete and name `askfolio build`.
- **Push compares what it ships with what the file says.** For each project, the tier of the snapshot
  (`manifest.json`, `meta.json`) equals the tier of the current `askfolio.yaml`; a difference is a stale
  build, listed with the other stale lines. This is the second line of defence and the one that speaks
  rule 8 directly.
- The owning documents (`docs/04` section 2, `docs/07` sections 2.5 and 2.6, the troubleshooting rows of
  `docs/07` section 4 and `docs/12` section 9), and one line of `CHANGELOG.md`.

### Out

- A general comparison of every field of the configuration at push: the digest is that comparison; the
  point is to stop it from vouching for a snapshot it did not see built.
- Any change of what a complete build records.

## Acceptance criteria

1. The regression test fails before the change and passes after it, for the tier case and the filter case.
2. After an incomplete build that changed the snapshot, `push` is refused with `build_stale` whatever the
   content of `askfolio.yaml`, until a complete build.
3. After an incomplete build that changed nothing (every project failed or was reused unchanged), the
   behaviour is what it was.
4. `push` refuses a snapshot in which a project's tier differs from the current file, by its own check.
5. The lock file written in every case passes `LockFileSchema`; the schema and `docs/04` section 2 describe
   the new state of `configSha256`.
6. A lock written by the released CLIs is still read (`configSha256` present and matching keeps working).
7. The version rule is applied and `CHANGELOG.md` has its line.
8. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- Change the Zod schema in `@askfolio/shared` first if the type of `configSha256` changes.
- Read how `complete` is computed and what `isFresh` means before deciding where "the snapshot changed" is
  observed; the build already knows which projects it rebuilt.

## Execution notes

- After an incomplete build that changed the snapshot, `configSha256` is `UNBUILT_HASH` (64 zeros), the
  value a new lock already holds; the type and `LockFileSchema` do not change. "The snapshot changed" is
  observed by `snapshotState` in `packages/cli/src/build/orchestrate.ts`, taken before and after the build:
  the `dirHash` of each built entry, the profile's hash, the hash of `index.md`, and whether the directory
  of an undeclared project was deleted.
- A targeted build (`--project`) that exits 0 while another project is not fresh for the current file is
  such a build too: it records the zeros once it has rebuilt something.
- Push's check 8 (`declaredLines` in `packages/cli/src/push/preconditions.ts`) refuses a project of the
  snapshot the file declares under another tier, and one the file does not declare at all. The second
  case came from the review: the fixture of the push tests now declares the projects of its snapshot, so
  the push suites run the check for real.
- The regression tests are in `packages/cli/test/build/incomplete-build.test.ts`; the tier case and the
  filter case failed on the code before the change (push exited 0).
- Left as they are, by decision: the lines of check 8 are not repeated in the early refusal on a digest
  mismatch (same refusal, same remedy); an unreadable `index.md` read before the build is a damaged
  workspace and is not handled.
