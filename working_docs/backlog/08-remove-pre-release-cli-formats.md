# 08 — Remove the formats of pre-release CLIs

**Status:** todo
**Depends on:** 07 (number order)
**Human required:** one owner check before the first build with the resulting CLI (see below)
**Size:** M-L

Read `00-overview.md` first.

## Goal

The CLI stops handling workspace artefacts that only a CLI older than release 0.1.0 could have written, and
the tests and documents stop describing them. What remains is the fail-closed rule: an entry the build
cannot vouch for is refused with the command that rebuilds it.

## The facts

The first release is the tag `v0.1.0`, created on 2026-12-02. Each format below was replaced before it
(`git describe --contains <commit>` gives a position before `v0.1.0` for each), so no released CLI ever
wrote it:

| Artefact | Replaced by | Commit, date |
|---|---|---|
| A built lock entry without `scans`, a lock without `profileScan` | the recorded scans | `dbeaf9d`, 2026-11-29 |
| `cardSource: "api"`, `cardModel`, the line "reviewed by the owner", the `--cards` option | the single card writer | `e3d3361`, 2026-11-24 |
| The placeholder `> Card pending: run askfolio build to generate it.` | the current placeholder | 2026-11-03 |
| A `fly:` push record without `baseImageRevision` | the recorded revision | `110be5b`, 2026-11-04 |

## Governing documents

- `docs/04-snapshot-and-manifest.md` sections 2 and 5.4
- `docs/07-maintainer-cli.md` sections 1.4, 2.5, 2.6 and 4; `docs/12-operator-guide.md` sections 5 and 9
- `AGENTS.md` rules 3, 4 and 8

## Scope

### In

**A. Lock entries without a scan record**

- `packages/cli/src/build/orchestrate.ts`: when a built entry has no `scans`, the build reconstructs the
  record in place: `filteredDifferently`, the fallback of `#keptFiles`, `#firstFilesScan`, `#filterAgain`,
  the fallback of `#keptCard` and `#firstCardScan`, the branch of `retained` for an entry without a record,
  and the header paragraph that describes all this. Remove the reconstruction. An entry with a `dirHash`
  and no record fails its project with the message that names `askfolio build --project <id> --force`.
- `packages/cli/src/push/preconditions.ts`: the two lines "made by an earlier version of the CLI". Push
  still refuses such an entry, with the same rebuild instruction.
- `packages/shared/src/snapshot.ts`: `scans` stays optional only for what is legitimate (a pinned project
  that was never built, `dirHash` null); express that in the schema (required when `dirHash` is not null)
  and make `profileScan` required whenever `profileSha256` is set. Reword the comments.
- `packages/cli/test/build/allow-removed.test.ts`: the six tests of the no-record path. Keep one test of the
  refusal.

**B. The removed card writer and the old placeholder**

- `packages/cli/src/build/orchestrate.ts`: the "placeholder of another version of the CLI" branch of
  `outdatedProvenance`; keep its generic message.
- Tests whose fixtures are dated layouts: in `packages/cli/test/build/build.test.ts` the two tests of the
  old placeholder, the groups built on the "reviewed by the owner" line, `cardModel` and
  `cardSource: "api"`; in `build.test.ts` and `build-local.test.ts` the six
  `not.toHaveProperty("cardModel")` assertions, which cannot fail because the schemas are strict; in
  `build-local.test.ts` the test "--cards, in any form, is an unknown option"; in
  `packages/cli/test/cards/prompts.test.ts` the assertion on "reviewed by the owner"; in
  `packages/shared/test/snapshot-schemas.test.ts` and `validate-snapshot.test.ts` the cases of
  `cardSource: "api"`, `cardModel`, the "placeholder of an earlier CLI" and a `meta.json` without
  `cardSource`.
- The general mechanisms those tests reached stay tested, each by one generic case: a `meta.json` with a
  key the schema does not know is unreadable; a line 3 that is not the provenance line of `meta.json` is
  outdated; an unknown flag exits 2; a `cardSource` outside `local` and `none` is refused by the schema.

**C. Push records**

- `packages/cli/src/push/push-state.ts`: `baseImageRevision` stays optional (a `local:` record has none);
  remove the comment about records "written before it existed", and the test of
  `packages/cli/test/push/fly.test.ts` for a `fly:` record without the field.

**D. Documents**

- `docs/04` section 2 ("`scans` is optional …", "absent … from an entry an earlier CLI wrote") and section
  5.4 (the bullets on a lock entry without `scans`).
- `docs/07`: section 1.4 ("entries written before it existed"); section 2.5 (the end of the allowlist
  paragraph, "Projects not selected", the `--no-cards` bullet on a placeholder written by an earlier CLI);
  section 2.6 (the two "made by an earlier version of the CLI" lines); the matching rows of section 4.
- `docs/12`: the exit-8 row of section 9 and the passage of section 5 that mirror them.
- `CHANGELOG.md`: one line. A workspace last built by a CLI older than 0.1.0 is refused with the instruction
  to rebuild with `--force`.

### Out

- The version-tolerant readers of the owner's repositories (npm, yarn and pnpm lockfile formats), the
  Windows and Git Bash path handling, the alternative gitleaks column corrections: they serve current
  inputs.
- The unknown fields the API clients tolerate, `budget_weight`: current behaviour.
- The condition on the owner's limits in `cardKey`: see "Deferred" in `00-overview.md`.
- `CardsMode` and the `cards/local/` names: task 17. Merging `build.test.ts` and `build-local.test.ts`,
  renaming `allow-removed.test.ts`: task 12.

## Owner check before the first build with the resulting CLI

Run once in the owner workspace:

```bash
jq '[.projects[] | select(.dirHash != null and .scans == null)] | length, (.profileScan != null)' .askfolio/lock.json
```

Expected: `0` and `true`. Any other result means the lock predates the scan records: run
`askfolio build --force` once with the current CLI before upgrading, or accept that the new CLI will ask
for it.

## Acceptance criteria

1. The build no longer scans, re-filters or fetches to reconstruct a missing scan record; the functions
   named in part A are gone.
2. A built entry without `scans` fails with the documented message, in `build` and in `push`, each asserted
   by one test. No file of a `summary-only` project can reach a snapshot through this path (rule 8).
3. `rg -n "earlier version of the CLI|earlier CLI|cardModel|reviewed by the owner" packages docs` finds
   nothing, apart from the sentence of `preconditions.ts` about an `askfolio.yaml` this CLI cannot read, if
   it is still accurate.
4. `LockFileSchema` accepts every lock a released CLI writes, including a pinned project never built.
5. The documents of part D describe only what the CLI does now.
6. The version rule is applied and `CHANGELOG.md` has its line.
7. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- `orchestrate.ts` is dense. Read `#project`, `retained` and `isFresh` in full before removing the
  fallbacks: the branches that remain must still cover a project that is reused, rebuilt, not selected, or
  failed.
- A project that has failed in every build may also lack a record: it is handled by the same refusal.
- `docs/12` is embedded in the CLI package and compared by `packages/cli/test/guide.test.ts`.

## Execution notes
