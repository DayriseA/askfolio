# 52 — A removed `scan.allow` entry takes effect at the next build
**Status:** in-progress
**Depends on:** 51
**Human required:** no
**Size:** S
## Goal
An owner who removes an entry of `scan.allow` withdraws an approval: a finding they had accepted must be reported again. Today that depends on the scan target (found in task 49, review fixes, item 3 (b)):

- the profile, `index.md` and the owner notes are scanned in every build, so the next build fails;
- a project's files are scanned only when its files stage runs, and its `CARD.md` only when a card is taken; `scan.allow` is an input of neither key, so the next build passes, and the finding comes back only when the project changes or with `--force`.

After this task the behaviour is one rule, written in `docs/04` §5, and the same for every target.
## Governing documents
- `AGENTS.md` rule 5 ("How to make a change")
- `docs/04-snapshot-and-manifest.md` §5 (the scan, the allowlist), §6.6 (the keys); `docs/07-maintainer-cli.md` §2.5; `docs/12-operator-guide.md` §5
- `00-spec-feedback.md` S102 (d)
- Task 49, execution notes, "Review fixes", items 3 and 4
## Scope
### In
- The rule of S102 (d), in `docs/04` §5 and in the build: after a change of `scan.allow`, the next `askfolio build` applies the current allowlist to every project's files and card, selected or not, and fails the projects whose findings are no longer allowed, with the message their own scan would give.
- Tests on a second build, not a first one: an entry removed for a file of a project, and one for a `CARD.md`.
- `docs/07` §2.5 and `docs/12` §5, where they describe when each target is scanned.
### Out (explicitly deferred to which task)
- The scan rules themselves, the external scanners, the report format.
## Deliverables
- The documents, code and tests above; execution notes with the cost of the rule on an unchanged workspace (the time of a build that reuses everything, before and after).
## Acceptance criteria
1. After a successful build, removing an allow entry that a project's files need fails the next build of that project, and of a build that did not select it; the same for an entry at `CARD.md`.
2. A build of an unchanged workspace with an unchanged allowlist does not fetch any repository again.
3. `push` cannot ship a snapshot that the current allowlist refuses.
4. No prompt file changed; no paid model call.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```
## Notes for the implementer
- The findings of a project's files cannot be recomputed without its files, which a reused project does not fetch. The scan report of the last files stage (`.askfolio/reports/<id>.secrets.json`) or a record of the allow entries a project used are two ways to apply a changed allowlist without fetching; choose, and write the choice as a "Decision (this document)" in `docs/04` §5.
- A `summary-only` project's files are never kept: the rule must hold for it without them.
## Execution notes
