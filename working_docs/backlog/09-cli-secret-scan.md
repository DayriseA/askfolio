# 09 — CLI secret and personal-data scan
**Status:** done
**Depends on:** 08
**Human required:** no
**Size:** M
## Goal
A scan library in `packages/cli` checks a filtered file set, `PROFILE.md`, generated card text and `index.md` with the built-in rules and, depending on `scan.tools`, gitleaks and trufflehog; applies the `scan.allow` list; prints the report of `docs/04-snapshot-and-manifest.md` §5.4 without ever printing a secret; writes `.askfolio/reports/<target>.secrets.json`; and signals `secrets_found` (exit 5) on any unallowlisted finding.
## Governing documents
- `docs/04-snapshot-and-manifest.md` §5.1-5.4, §1.2 (`AllowEntry`), §7 (`PROFILE.md` is scanned)
- `docs/07-maintainer-cli.md` §1.2 (exit 5), §1.3 (optional scanners on `PATH`), §4 (troubleshooting rows for `secrets_found`)
- `docs/06-security-and-abuse.md` T9
- `docs/02-architecture.md` §10, §11 (secrets scanned before anything leaves the owner's machine), principle 3
- `00-spec-feedback.md` S33 (email rule and false positives), S51 (allowlist targets for cards and `index.md`)
## Scope
### In
- Built-in rules exactly as the table of §5.3, ids `builtin:<id>`, as JavaScript `RegExp` applied line by line:
  - secrets: `private-key`, `aws-access-key-id`, `github-token`, `openai-key`, `anthropic-key`, `openrouter-key`, `stripe-live-key`, `google-api-key`, `slack-token`, `jwt`, `generic-secret-assignment` (case-insensitive);
  - personal data: `email` (not in `owner.emails`, not under `example.com`, `example.org`, `example.net`, `*.example`, `*.test`, `localhost`, `users.noreply.github.com`), `phone` (international and French forms), `iban` (only when the ISO 13616 mod-97 check passes), `postal-address` (Markdown and text files only);
  - `injection-phrase`: warning only, prose files and cards, never fails.
- Finding `{ target, path, line, rule, fingerprint }`; fingerprint = first 16 hex chars of SHA-256 of the matched text; preview = first 4 characters then `…`; the matched text itself is never printed or stored.
- External scanners by `ToolMode`: `auto` (run if on `PATH`, skip silently otherwise), `required` (missing binary is an error), `off`.
  - gitleaks: exact command of §5.2; temporary `gitleaks.toml` containing only the two lines `[extend]` and `useDefault = true`; empty ignore file; `--ignore-gitleaks-allow`; exit 0 clean, 99 findings, anything else a scanner error; rule id → `gitleaks:<RuleID>`.
  - trufflehog: `trufflehog filesystem <workdir> --results=verified --json --no-update --fail`; exit 0 clean, 183 findings, anything else an error; detector → `trufflehog:<Detector>`.
  - Fingerprints of external findings are computed like built-in ones: gitleaks runs with `--redact`, so the matched span is re-read from the file at the reported line and columns; for trufflehog the reported raw value is hashed in memory and discarded.
- Allowlist: an entry matches on `target`, exact POSIX `path`, `rule`, and `fingerprint` (or `*` for every match of that rule in that path); entries that match nothing are reported as warnings.
- Report: stdout block shaped exactly like §5.4 (header with target and count, one aligned line per finding, the suggested `scan.allow` entry); JSON file `.askfolio/reports/<target>.secrets.json` per target.
- API: `scanTarget({ target, root, files, kind: "project" | "profile" | "card" | "index" }, config) → { findings, warnings }`, plus `scanText()` for card JSON validation (task 10).
### Out (explicitly deferred to which task)
- Calling the scan from `build` before card generation and after it (cards, index): 11.
- Card-specific content validation (no code, URLs, numbers): 10.
## Deliverables
- `packages/cli/src/scan/{rules,builtin,gitleaks,trufflehog,allowlist,report,index}.ts`
- `packages/cli/test/scan/*.test.ts` with positive and negative fixtures per rule
## Acceptance criteria
1. Each built-in rule has at least one positive and one negative fixture; the AWS example key `AKIAIOSFODNN7EXAMPLE` is found; an IBAN failing mod-97 is not; `jane@example.com`, `x@users.noreply.github.com` and an `owner.emails` address are not findings.
2. `injection-phrase` matches produce warnings and never fail the scan.
3. No output (stdout, stderr, report JSON) contains a full secret: a test scans all outputs of a run over fixtures for every fixture secret string.
4. An allow entry with the exact fingerprint suppresses exactly that finding; `fingerprint: "*"` suppresses every match of that rule in that path; an entry that matches nothing is reported as a warning.
5. With fake `gitleaks`/`trufflehog` executables (test doubles placed first on `PATH`, or an injected runner), exit codes 0/99/other and 0/183/other map to clean, findings, scanner error; `required` with a missing binary fails; `auto` with a missing binary skips silently.
6. A repository-local `.gitleaks.toml`, `.gitleaksignore` or `gitleaks:allow` comment in the scanned tree cannot silence a finding (the command line built by the module contains `--config`, `--gitleaks-ignore-path` and `--ignore-gitleaks-allow`; asserted on the argument array).
7. The stdout report for two findings matches the layout of the example in §5.4 (golden test with fixed input).
8. The same secret found by gitleaks (redacted output) and by a built-in rule yields the same fingerprint, so one allow entry format works for both.
9. Unparseable scanner output or an unexpected exit code is a scanner error, never a clean result.
10. Every target kind is covered: a finding in `PROFILE.md` is reported with target `profile` and a workspace-relative path; a finding in a summary-only project's files fails like any other tier.
## Verification
```bash
pnpm --filter @askfolio/cli test scan
which gitleaks trufflehog || echo "external scanners absent: auto mode skips them"
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```
## Notes for the implementer
- The built-in `email` pattern is "RFC-like" in the spec; default (S33): `[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}` with the domain exceptions of §5.3. Expect findings in real repositories (authors in `package.json`, `LICENSE`); that is the owner's allowlist work, not a reason to weaken the rule.
- Run external scanners on the work directory of the filtered set only, never on the original repository or the cache.
- trufflehog verification calls third-party APIs with candidate secrets: that is documented behaviour (`docs/04` §5.2); keep `--no-update`.
- Spawn without a shell; capture stdout to a temp file for gitleaks (`--report-path`) and parse JSON lines for trufflehog.
- Order inside `scanTarget`: built-in rules, then gitleaks, then trufflehog; deduplicate findings with the same `(path, line, fingerprint)`, keeping every rule id in the report.
- Allow entries apply identically to built-in and external findings; `target` is a project id or `profile`; a generated card is scanned under its project id with path `CARD.md`, and `index.md` findings cannot be allowlisted (S51 default: fix the card or title that produced the line).
- Line numbers are 1-based; read files as UTF-8 text line by line (the filtered set is text by construction).
- Exit code 5 is produced by the `build` command in task 11; this module returns structured results.
## Execution notes

### What was done
- `packages/cli/src/scan/`: `rules.ts` (the 16 rules of docs/04 §5.3 in table order, email exceptions, ISO 13616 check, fingerprint and preview), `builtin.ts` (`scanText`, also for task 10's card validation), `external.ts` (shell-free runner where `ENOENT` means not installed, reported-path mapping, scanner errors), `gitleaks.ts` and `trufflehog.ts` (exact command lines, exit codes, report parsing, fingerprints), `allowlist.ts`, `report.ts` (§5.4 block, suggested entries, warnings, JSON file written atomically), `index.ts` (`scanTarget`, `reportScan`, `PROFILE_TARGET`, `INDEX_TARGET`).
- `scanTarget({ target, root, files, kind }, { config, env, output, runner? })` returns `{ findings, warnings, allowed, scanners }`; it throws `secrets_found` on a scanner error. Order: built-in, gitleaks, trufflehog; allow entries per rule; then merge by `(path, line, fingerprint)` keeping every rule id. Externals scan a project's work directory in place; single-file targets are copied into a private temporary directory. No matched text is printed or stored; trufflehog's stdout stays in memory.
- Reuse: `realDirectory` and `byteOrder` are now exported from `build/filter.ts`; `extensionOf` and `PROSE_EXTENSIONS` from `build/filter-rules.ts`; `writeFileAtomic`, `CliError`, `Output`, `AllowEntry`/`AskfolioConfig`/`DeclaredProjectIdSchema`/`codePointLength` from `@askfolio/shared`. The scan runs no git command. No new dependency.
- Tests `test/scan/` (77): a positive and negative fixture per rule and the rule ids against the §5.3 table (rules), every target kind, allowlist cases, a summary-only project through the real files stage, and a run whose stdout, stderr and JSON hold no fixture secret (scan), exit codes, modes, parse errors, argument arrays, fingerprint equality, column tolerance, the default runner with an empty `PATH` and with stand-in executables (copies or links of the node binary with a preloaded script) first on `PATH` (external), the §5.4 example read from the docs as a golden (report). Fake secrets are assembled from fragments at runtime.

### Decisions and feedback items
- S33 default applied (email pattern; findings are the owner's allowlist work). S51 default applied (cards under the project id with path `CARD.md`; `index.md` findings cannot be allowlisted and print no suggestion).
- Added S67 with its defaults applied and recorded in docs/04 §5.2-5.4: scanner errors and a missing `required` scanner are `secrets_found` (exit 5); gitleaks span re-read (1-based byte columns, end inclusive, one-byte-left fallback, else error); pattern refinements (`phone` lookbehind, Unicode boundary after `allée`, `injection-phrase` case-insensitive with `\b`); file classes; padded columns and one suggested entry per finding and rule (the §5.4 example now shows both entries and a padded rule column); JSON shape and file names (`<id>.card.secrets.json`, `index.md.secrets.json`); unused-entry scoping.
- S02: the scan tests (77/77) and the whole CLI suite (229/229) pass natively on Windows (host, after `pnpm install --frozen-lockfile && pnpm build`), including the default runner with stand-in `.exe` files and an empty `PATH`.

### Deviations
- The Verification command `test -- scan` does not reach vitest's filter (it ran the whole CLI suite, 229 tests, all passing); it is now `test scan` as in task 08.
- Deliverables: `external.ts` was added beside the listed files for what gitleaks and trufflehog share.

### Verification
- Container: `pnpm --filter @askfolio/cli test scan` 4 files, 77 tests passed (81 after the review); `which gitleaks trufflehog` finds neither (auto mode skips them). Baseline lint (biome, dependency check), typecheck, test (shared 270, state 259, cli 229, service 1, widget 1) and build: all pass.

### Follow-ups
- Task 10 uses `scanText(json, { path: "CARD.md", ownerEmails })` in the card validation. Task 11 calls `scanTarget` then `reportScan` per project (`kind: "project"`, `root` = `work/<id>/files`, `files` = `report.kept`), for `PROFILE.md` (`PROFILE_TARGET`, workspace root, `config.profile`), each card (`kind: "card"`) and `index.md` (`INDEX_TARGET`), maps findings and thrown `secrets_found` to exit 5, and prints the warnings.

### Review
The independent review approved with fixes (two major, two minor, two nits); every finding was accepted and fixed in one extra commit.
1. Major: the gitleaks column convention was wrong after line 1. Checked with the official image (`ghcr.io/gitleaks/gitleaks`, 8.30.1, synthetic secrets in a temporary directory): columns are exact on line 1 and one byte too far right, start and end alike, on every later line (last line without a newline, UTF-8, context matches, multi-line); `Match` is entirely `REDACTED` for rules without a secret group, so it cannot pick a span. The start is now corrected when the match starts after line 1 and the end when it ends after line 1, the other combinations only as fallback. A test reproduces the real report line by line (`AWS_AT` is 14..33); a real report of the image fed through `scanTarget` gives the built-in fingerprint for all 6 findings. docs/04 §5.2 and S67 corrected.
2. Major: the `email` pattern was quadratic (243 s on a 512 KiB line of letters); it starts with the lookbehind `(?<![A-Za-z0-9._%+-])` now. A timing test runs every rule on 54 adversarial 512 KiB lines (slowest about 0.1 s, bound 5 s). docs/04 §5.3, S67.
3. Minor: raw backspace bytes in docs/04, S67 and this file are literal `\b`; no control byte remains in the changed docs.
4. Minor: docs/07 §4 has a row for `secrets_found` from a scanner error or a missing `required` scanner (install or fix the scanner; an allow entry cannot help).
5. Nit: allow entries are keyed on the kind of scan: a `CARD.md` entry applies to the card scan only and cannot accept a finding in a root file named `CARD.md` (test). docs/04 §5.4, S67.
6. Nit: trufflehog filesystem lines checked with the official image (`--no-verification`): 1-based and exact; line 0 or no line is now kept at line 0 instead of failing the output (test). S67.

After the fixes: container baseline lint, typecheck, test (shared 270, state 259, cli 233, service 1, widget 1) and build pass; Windows host scan tests 81/81.
