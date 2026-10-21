# 04 — Shared snapshot schemas and validator
**Status:** todo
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
pnpm --filter @askfolio/shared test
pnpm build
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
