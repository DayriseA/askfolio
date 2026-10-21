# 04 — Shared snapshot schemas and validator
**Status:** done
**Depends on:** 03
**Human required:** no
**Size:** M
## Goal
`@askfolio/shared` holds the Zod schemas of `askfolio.yaml`, `lock.json`, `manifest.json`, `meta.json` and `push.json`, and a Node-only subpath `@askfolio/shared/node` with the tree hash and a snapshot validator implementing every rule of `docs/04-snapshot-and-manifest.md` §3.3. Both the CLI (end of `build`, and `push` before packaging) and the service (loading at startup) will use the same validator. A dev script writes a valid fixture snapshot directory, the layout of `ASKFOLIO_SNAPSHOT_DIR`, so later tasks can verify without an LLM.
## Governing documents
- `docs/04-snapshot-and-manifest.md` §1.2 (config types), §1.3 (rules expressible in a schema), §2 (lock and tree hash), §3 (manifest, meta, invalid snapshots), §5.4 (`AllowEntry`), §9.1 (`PushDescriptor`, rule 5: the snapshot version is `builtAt` as `YYYYMMDDTHHMMSSZ`)
- `docs/02-architecture.md` §5.2-5.3 (layout, snapshot in the owner image), §6 (scope grammar)
- `docs/03-api-contract.md` §9 (snapshot version name in health)
- `docs/decisions/D03-owner-built-snapshot-shipped-in-image.md`
- `00-spec-feedback.md` S08 (node-only subpath), S26 (answered: `profile` is reserved)
## Scope
### In
- `packages/shared/src/snapshot.ts` (root entry, no Node imports):
  - `AskfolioConfigSchema`: strict objects everywhere so unknown keys fail; `version` literal 1; defaults of `docs/04` §1.2 (`profile`, `defaults.ref`, `include`, `exclude`, tool modes `auto`);
  - `projects` 0..50, id grammar from `PROJECT_ID_PATTERN`, reserved id `profile` rejected (S26), duplicate ids rejected, title 1..80, tier enum;
  - `hints` items 1..40 chars, max 20; `card` limits (role and context ≤ 300, facts ≤ 20 × 200, links ≤ 10, http(s) only);
  - limits positive integers with `maxFileBytes ≤ 4194304`; refs that are abbreviated hashes (7-39 hex) rejected;
  - `AllowEntry` with fingerprint `^[0-9a-f]{16}$|^\*$` and reason 1..200;
  - `LockFileSchema`, `ResolvedManifestSchema`, `ManifestProjectSchema`, `ProjectMetaSchema`, `PushDescriptorSchema` (the fields of `docs/04` §9.1: `formatVersion`, `pushId`, `createdAt`, `cliVersion`, `snapshotVersion`, `manifestSha256`, `tarSha256`, `tarBytes`, `baseImage`);
  - `SNAPSHOT_VERSION_PATTERN = /^\d{8}T\d{6}Z$/` and `snapshotVersionOf(builtAt)` (the manifest's `builtAt` written as `YYYYMMDDTHHMMSSZ`, used by `push`, the service and health), `PUSH_ID_PATTERN = /^\d{8}T\d{6}Z-[0-9a-f]{8}$/`.
- `packages/shared/src/node/tree-hash.ts`: `treeHash(dir)` per `docs/04` §2 (regular files only, `<posix path>\0<sha256>\n`, byte-order sort, sha256 of the concatenation, lowercase hex); `sha256File()`.
- `packages/shared/src/node/validate-snapshot.ts`: `validateSnapshot(dir, { supportedFormatVersions })` returning `{ ok: true, manifest } | { ok: false, violations: Array<{ rule: 1..10, path, message }> }`, implementing rules 1-10 of §3.3 (no symlinks, devices, FIFOs, sockets; segment and path byte limits; case-insensitive duplicates per project; limits from the manifest). It only reads: it must work on a read-only tree (files `0444`, directories `0555`, as in the owner image).
- `packages/shared/src/node/fixture.ts`: `writeFixtureSnapshot(dir, { projects, builtAt? })` producing a valid snapshot (profile, index, cards, meta, files) with correct hashes.
- `scripts/dev/make-fixture-snapshot.mjs <dir> [--with-private] [--built-at <ISO time>] [--read-only]`: writes a snapshot directly into `<dir>` (the layout of `ASKFOLIO_SNAPSHOT_DIR`, `docs/02` §5.2) through `writeFixtureSnapshot`, prints its snapshot version, and with `--read-only` sets files to `0444` and directories to `0555` as in the owner image. Fixture projects: `demo-public` (public, a few TypeScript files), optional `demo-private` (private), `demo-summary` (summary-only).
- `exports` entry `./node` in `packages/shared/package.json`.
### Out (explicitly deferred to which task)
- Config checks that need the filesystem or git (source kinds, local work tree, profile existence, glob compilation, `line:col` messages): 07.
- Generating real `index.md`, cards and manifests from repositories: 11.
- The private-project-without-judge-key rule: 14 (service only).
- Packaging (`snapshot.tar`, owner Dockerfile): 12.
## Deliverables
- `packages/shared/src/snapshot.ts`, `packages/shared/src/node/{index,tree-hash,validate-snapshot,fixture}.ts`
- `packages/shared/test/snapshot-schemas.test.ts`, `packages/shared/test/validate-snapshot.test.ts`, `packages/shared/test/tree-hash.test.ts`
- `scripts/dev/make-fixture-snapshot.mjs`; root `package.json` devDependency `@askfolio/shared: workspace:*` for scripts
## Acceptance criteria
1. `examples/askfolio.example.yaml`, parsed with the `yaml` package in the test, passes `AskfolioConfigSchema`; adding an unknown key at any level fails with the key name in the issue path.
2. A project with id `profile` fails `AskfolioConfigSchema` (S26).
3. The two JSON examples of `docs/04` §3.2 pass `ResolvedManifestSchema` and `ProjectMetaSchema` once their `…` placeholders are replaced by valid hex (test fixture).
4. `treeHash` is independent of file creation order and of directory entries, and changes when one byte of one file changes; a golden test pins the hash of a fixed three-file tree.
5. `validateSnapshot` returns `ok: true` for `writeFixtureSnapshot` output with and without private and summary-only projects.
6. For each rule 1-10 of §3.3, at least one fixture mutation produces a violation with that rule number: unsupported `formatVersion`, extra top-level entry, wrong `index.md` hash, unlisted project directory, empty `CARD.md`, `meta.json` tier mismatch, `files/` in a summary-only project, missing `files/` in a public project, wrong `dirHash`, a symlink (test skipped with a logged reason where the OS forbids creating one), oversize file, a segment with `\`, two paths differing only by case.
7. A copy of a valid snapshot made read-only (files `0444`, directories `0555`, under `os.tmpdir()`) still validates, and validation writes nothing.
8. The root entry of `@askfolio/shared` still imports no `node:` module (test greps the built `dist/index.js`).
9. `node scripts/dev/make-fixture-snapshot.mjs "$tmp" --with-private` writes a snapshot that `validateSnapshot` accepts, and prints the version equal to `snapshotVersionOf(manifest.builtAt)`.
10. `PushDescriptorSchema` accepts a descriptor with the fields of `docs/04` §9.1 and rejects one with an extra `archives` field.
## Verification
```bash
pnpm build
pnpm --filter @askfolio/shared test
tmp=$(mktemp -d) && node scripts/dev/make-fixture-snapshot.mjs "$tmp" --with-private --read-only   # prints e.g. 20261020T151200Z
ls "$tmp"                                        # index.md manifest.json profile projects
stat -c '%a' "$tmp/index.md" "$tmp/projects"     # 444 555
pnpm lint && pnpm typecheck && pnpm test
```
## Notes for the implementer
- Paths inside the snapshot are POSIX; compute relative paths with `path.posix` after converting platform separators, so the tree hash is identical on Windows and Linux (the CLI may run on Windows, S02).
- Use `lstat`, never `stat`, while walking; never follow symlinks.
- Rule 10: check UTF-8 validity of names from raw bytes where the platform gives them (`readdir` with `encoding: "buffer"`).
- The validator must not load whole large files into memory to hash them: stream with `crypto.createHash`.
- S26 answered yes: `profile` is a reserved project id. The schema rejects it, task 07 reports it with the message `reserved project id "profile": choose another id`, and this task adds that row to the validation table of `docs/04` §1.3 in its commit.
- `yaml` may be a devDependency of `shared` for tests only; the CLI owns YAML parsing at runtime.
## Execution notes

### What was done
- `packages/shared/src/snapshot.ts` (root entry, no Node import): `AskfolioConfigSchema` (strict objects; `version` literal 1; defaults of `docs/04` §1.2, plus the `defaults.limits` defaults of §4.2 as `SNAPSHOT_LIMIT_DEFAULTS`; `projects` 0..50 with unique ids; `DeclaredProjectIdSchema` = scope grammar minus `RESERVED_PROJECT_IDS`; `RefSchema` refuses 7-39 hex; hints, card, links, limits with `MAX_FILE_BYTES_CEILING`; `AllowEntrySchema`; allow targets must be `profile` or a declared id), `LockFileSchema`, `LockProjectSchema`, `ResolvedManifestSchema`, `ManifestProjectSchema`, `ProjectMetaSchema`, `PushDescriptorSchema`, the patterns (`SNAPSHOT_VERSION_PATTERN`, `PUSH_ID_PATTERN`, SHA-256, commit, card prompt version, fingerprint) and `snapshotVersionOf`. Messages follow the `docs/04` §1.3 table where the schema has the information (version, id, reserved id, duplicate, ref, tier, limit, link URL, allow target). `schemaIssues()` expands Zod's `unrecognized_keys` into one issue per key whose path ends with the key (`unknown key "<key>"`). Character limits count code points. `SnapshotVersionNameSchema` moved from `api.ts` to `snapshot.ts` (same export).
- `packages/shared/src/node/`: `walk.ts` (internal: `readdir` with buffer names, `lstat`, never follows links), `tree-hash.ts` (`sha256File` streamed with `O_NOFOLLOW` where available, `treeHashOf`, `treeHash`), `validate-snapshot.ts` (`validateSnapshot(dir, { supportedFormatVersions })`, rules 1-10, violations sorted by rule then path, control characters escaped in paths), `fixture.ts` (`writeFixtureSnapshot`, `fixtureProjects`, `FIXTURE_PROJECTS`, fixed default `builtAt` `2026-10-20T15:12:00Z`), `index.ts`. `exports["./node"]` in `package.json`; `tsconfig.node.json` typechecks `src/node` with Node types while `tsconfig.json` keeps `types: []` for the root entry.
- `scripts/dev/make-fixture-snapshot.mjs`: writes, optionally makes read-only (`<dir>` included), validates and prints the version; exits 1 on a usage error or an invalid snapshot. Root devDependency `@askfolio/shared: workspace:*`; `yaml` 2.9.1 devDependency of `shared`.
- `docs/04` §1.3: row for the reserved id `profile` (S26).

### Decisions and feedback items
- S08 default (accepted) applied: `@askfolio/shared/node`. S26 answer applied.
- S58 added (default applied): other entries of a project directory fail under rule 2; non-directory entries of `projects/` under rule 4; the rule 9 file limit covers every file, the totals only `files/`; a missing `projects/` is valid with zero projects.
- S59 added (default applied): strict lock, manifest, meta and push schemas; `cardPromptVersion` names the project's tier; `summary-only` `fileCount` and `bytes` are 0; the manifest `fileCount` and `bytes` are informational, not compared with `files/`.
- `meta.json` `source.url` must be null unless the project is public with a git source (§3.1); `manifest.json` and `meta.json` are opened with `O_NOFOLLOW` and `O_NONBLOCK` and read whole only up to 4 MiB.
- The tests that need `dist/` (the built root entry, criterion 8; the script, criterion 9) are in `test/built-package.test.ts`, whose `beforeAll` runs `tsc -p tsconfig.build.json` when `dist/` is missing or older than a source (`test/dist.ts`); only that file writes `dist/`, so test workers do not race. The Verification block runs `pnpm build` before the shared test.

### Verification
- `pnpm build`: ok. `pnpm --filter @askfolio/shared test`: 13 files, 252 tests passed, 0 skipped; also 0 skipped when run alone after deleting `dist/` (built on demand). The script printed `20261020T151200Z`; `ls`: `index.md manifest.json profile projects`; `stat`: `444 555`.
- Baseline: lint (biome 64 files, dependency check passed), typecheck, test (shared 252, service, cli, widget 1 each), build: all pass (biome 66 files after the review fixes).
- Each rule mutation of criterion 6 yields exactly its rule; symlink, socket and invalid-UTF-8 cases ran (not skipped) in the container. The golden tree hash was cross-checked with coreutils `sha256sum`.

### Review
The independent review approved with fixes; the supervisor's arbitration was applied in one extra commit. Accepted: (1) the schema choices beyond `docs/04` recorded as S59; (2) the `dist/` tests build on demand and never skip, and Verification builds first; (4) the rule 9 file test writes a real file one byte above the default `maxFileBytes` and asserts exactly that one violation; (6) `readJson` opens with the `O_NOFOLLOW` flags of `sha256File` (plus `O_NONBLOCK`) and re-checks type and size on the descriptor. Rejected: (3) comparing the manifest `fileCount` and `bytes` with `files/`: rules 1-10 do not require it, and the values stay informational (S59); (5) platform guards for the backslash, case-collision and script tests: by `AGENTS.md` development tests run in the Linux container.

### Follow-ups
- Task 07: source kinds and credentials, glob compilation and `line:col` positions (from `schemaIssues` paths).
