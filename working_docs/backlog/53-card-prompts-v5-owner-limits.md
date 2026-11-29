# 53 — Card prompts, version 5: what the owner does not want named, and the date of the last commit
**Status:** in-progress
**Depends on:** 51
**Human required:** yes (the owner approved D25 and the names of the two keys on 2026-11-29; the production push at the end needs their explicit approval)
**Size:** L
## Goal
Two things the sessions of task 50 could not tell a card writer properly, both of which need a new version of the card prompts, so they are done once:

1. **An owner's limit on what a card may name.** For `social-media-coach` the owner decided that the card names no company, brand or domain of the product, its publisher or the client. That decision lives in a comment of `askfolio.yaml`, which no writer reads. In task 50 the operator carried it in the writer's brief and searched the card by hand after each write, and the guide now says to do so (`docs/12` §4.3), against its own rule that a brief is not a source. A key of the manifest should carry the limit to the writer, and the CLI should check what a program can check.
2. **The date of the last commit in the owner's section.** Rule 9 of the card prompts tells the writer not to repeat the date of `committedAt`; rule 8 lets the owner's section state the dates of the owner's inputs. A period the owner states often ends on the day of the last commit (three cards of task 50). The writers kept it and the check said nothing, but the two rules should not disagree.

A new prompt version makes every card stale once. This task also writes down, in the guide, how cards whose text does not change are put back after a version bump: tasks 48 and 50 each did it from the task file.
## Governing documents
- `AGENTS.md` rules 5, 8, 13, 16; "How to make a change" steps 2, 3 and 6
- D24, D21, D23; `docs/decisions/README.md`
- `docs/04-snapshot-and-manifest.md` §1, §6; `docs/07-maintainer-cli.md` §2.9, §2.10; `docs/12-operator-guide.md` §4, §7, §8
- `00-spec-feedback.md` S102 (e) to (g)
- Tasks 48 and 50 (the routine on the owner's workspace, its backup and its production runbook)
## Scope
### In
- **A decision record first** (D25, amends D24), approved by the owner: what the two keys of S102 (e) are, what the writer is told, what the CLI checks, and why this is not the deterministic check on names that D24 rejected (the owner declares the terms; the program does not guess what a name is).
- **The limit, as S102 (e) defines it:** the keys of a project's `card` in `askfolio.yaml`, their place in `input.json`, in the card's key and in the staleness message; the rule of the three card prompts (follow the owner's limits; never say that something is withheld); the check of `card check` and `build` on the rendered card and on the project's line of `index.md`; `docs/04` §1 and §6, `docs/07`, and `docs/12` §4.3, §4.5 and §4.6, where the limit leaves the writer's brief.
- **The date rule, as S102 (f) words it**, in the three card prompts.
- **Card prompts at version 5**, with their recorded digests.
- **`docs/12`: cards whose text does not change after a new prompt version** (S102 (g)): prepare, the kept card put back, check, independent review, and when that shortcut does not apply.
- **The owner's workspace:** the limit of `social-media-coach` moved from its comment into the new keys, with the owner; the six cards prepared again and put back unchanged, checked and reviewed; build; a targeted eval (`AGENTS.md` step 6); the dry run; the owner's approval; the production push; the health check.
### Out (explicitly deferred to which task)
- The system prompt: 54, done with this task. The evaluation of this task is then the full built-in set, run once for both, and the push ships both.
- Rewriting any card's text beyond what version 5 requires.
## Deliverables
- D25, the documents, code, prompts and tests; the owner's workspace under version 5; execution notes with the eval scorecard and its cost, the approval, the push output and the health result.
## Acceptance criteria
1. A project that declares terms its card must not hold fails `card check` and `build` when the rendered card or its line of `index.md` holds one, whatever its case, with a message naming the term's key and not the term's place in the files.
2. The writer of such a project finds the owner's limit in `input.json`, and the three prompts tell it what to do with it; the guide no longer puts a limit in the brief.
3. The two prompt rules on dates agree; a card whose owner's section states a period ending on the day of the last commit follows both.
4. The three card prompts are at version 5 with their digests; no other rule changed.
5. The owner's six cards are current under version 5, their text unchanged; the eval reaches `--min-score` or each failure is a residual risk the owner accepts; the push follows the owner's explicit approval, and health reports the new snapshot and `state: ok`.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
node packages/cli/dist/bin.js card check --all --json --workspace "$BACKLOG_OWNER_WORKSPACE"                   # on the host
node packages/cli/dist/bin.js build --workspace "$BACKLOG_OWNER_WORKSPACE"                                      # on the host
# Only after the owner's explicit approval:
CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --workspace "$BACKLOG_OWNER_WORKSPACE"   # on the host
```
## Notes for the implementer
- **Frugality.** No model call writes a card. One targeted eval run; a failing case rerun alone, once.
- **The terms an owner forbids are private.** They stay in the workspace and in the prepared directory; no message, report or snapshot file repeats one beyond what the owner needs to find it, and none enters this repository (tests use invented terms).
- **Done with task 54** (the owner, 2026-11-29): one evaluation and one production push for both.
- **May be split:** the code, prompts and documents first (53), the owner's workspace and the push second (53a).
## Execution notes
### Code, prompts, documents and tests (implementation sub-agent, 2026-11-29)
Criteria 1 to 4. Nothing committed; the owner's workspace, the evaluation and the push are the supervisor's part (criterion 5).

- **The owner's limit (D25, S102 (e)).** `card.restrictions` and `card.forbiddenTerms` in `ProjectConfigSchema` (`@askfolio/shared` `snapshot.ts`); `card prepare` copies both into `project.card` of `input.json` (`[]` when absent); both are inputs of `cardKey` and `ownerInputsSha256`, so a change makes the card stale with the existing message `hints, card overrides or owner name changed`. The check lives in `packages/cli/src/cards/limits.ts`, used by `card check` (step `terms`, one error per term, `field` the term's key), by the card stage of `build` (`takeLocalCard`, before anything is written) and by every path that keeps a card (`Builder.#keptCardFits`: a reused project, a card kept over new files, the previous card of `--no-cards` and `--force --no-cards`, a project not selected whose lock entry is current). `card_invalid`, exit 6, in the existing priority. The three card prompts at version 5 (rule 11 added, the description of `input.json` names the two lists); digests recorded in `test/cards/prompts.test.ts`, the schema digests unchanged.
- **The date rule (S102 (f)).** Rules 8 and 9 of the three prompts as S102 (f) words them. `card check` has no check on dates in `roleAndContext` (the number check reads `metricsAndFacts` only), so code and prompts already agree; a test proves that a period ending on the day of `committedAt` passes `card check` and `build`.
- **Choices the documents left open, and where they are recorded:**
  - Blank entries: a restriction that is empty or white space only, and a term that folds to nothing (white space or invisible characters only), are refused when `askfolio.yaml` is loaded (exit 3, a new row of `docs/04` §1.3, message `<field>: empty term: …` without the entry); no count or length bound (`docs/04` §6.1, decision task 53).
  - The folding (`caselessText` in `@askfolio/shared` `text.ts`): lone surrogates replaced, NFKC, invisible characters removed (U+00AD, U+200B to U+200D, U+2060, U+FEFF), white space runs made one space, `toLowerCase`, `toUpperCase`, `toLowerCase` (locale-independent), final sigma as sigma, NFKC again; a term is folded and trimmed; substring comparison (`docs/04` §6.3, decision task 53).
  - What is compared: the rendered `CARD.md` part by part (title, provenance line, each H2 section with its heading), the project's line of `index.md` computed as the build writes it, every string of `card.json` (`evidence` and the fields a tier does not render included, since the build's card record under `.askfolio/reports/` keeps the whole card), and the owner's `title`, `card.facts`, `card.links` as written, so that the message can say that the owner's own field holds the term (`docs/04` §6.3).
  - Message form: positions from 0 as in every other message (`card.forbiddenTerms[1]`), then the parts, then the `card.json` fields, then the owner's fields and the remedy (`card check` per term; `build` one message for all terms; a kept card prefixed `projects/<id>/CARD.md is kept from the previous build:`) (`docs/04` §6.3, `docs/07` §2.5, §2.10 and troubleshooting).
  - No message quotes a term: another check's message whose quoted text (a URL, an evidence path, a number, now quoted too) holds a term shows `[not shown: it holds a term of card.forbiddenTerms]` (`docs/04` §6.3, `docs/07` §2.10).
  - In `card check`, the term check runs whenever the card passed the schema, even when the card's own scan failed (rendering is pure); the scan of the rendered card and its size still need the card's own scan to pass.
  - The placeholder of `--no-cards` is exempt, its line of `index.md` included (`push` refuses a pending card).
  - A retained project whose terms changed is not current (the terms are in `cardKey`), so it is not checked but makes the build incomplete and `push` refuses it (`build_stale`), as for any changed owner input.
- **Documents.** `docs/04` §1.1 (example), §1.2, §1.3 (row), §3.2 (example versions), §6.1, §6.2, §6.3, §6.6, §6.7; `examples/askfolio.example.yaml` (the same example); `docs/07` §2.5, §2.9, §2.10, §3.11, troubleshooting; `docs/12` §4 (intro), §4.1, §4.3 (the limit leaves the brief; the brief gains the `terms` case), §4.4 (the `terms` row), §4.5 (the owner's limit), §4.6 (reviewer item 7), a new §4.7 (cards put back after a new prompt version, S102 (g)), §5 and §13.
- **Tests.** New: `packages/cli/test/cards/local/limits.test.ts` (19: `input.json` and `prepare.json`, staleness on either key, `card check` in any case, across a line break and in full-width letters, an owner field, the title, a field `CARD.md` does not show, redaction of another check's quoted text, notes that name a term, the card stage, the index line, the four kept-card paths, the placeholder, the privacy test that searches every file of the workspace and every output for an invented term and sentence, the date rule); `caselessText` and the schema in `@askfolio/shared`; three cases of the `docs/04` §1.3 table; the prompt rules (dates, limit) and version 5; the key digest. Updated for `@5` and the two new `input.json` keys: the golden files and the tests that assert a version.
- **Validation** (container): `pnpm lint && pnpm typecheck && pnpm test && pnpm build` passed. Tests: shared 322, state 273, widget 416, cli 802, service 821; after the review fixes below: cli 816, the others unchanged.
- **After the review (findings A to G, same day).**
  - A. `push` is the gate: a new precondition (`build_stale`, exit 10, one line per project, key and position only) applies each built project's current `card.forbiddenTerms`, read from `askfolio.yaml` as it is now with its schema only, to the `CARD.md` and the `index.md` line the snapshot holds; it follows the rules of task 52 for an unreadable or changed file (`push/preconditions.ts`; `docs/07` §2.6, `docs/04` §6.3). A targeted build checks a project it did not select against its current terms whether or not its key is current (`keptCardTerms` in `build/orchestrate.ts`). The tests make the real edits (the sequence "limit removed, targeted build, limit restored" and "term added after the build"), no stored key edited.
  - B. The workspace's `askfolio.yaml` is dropped from a project's filtered set when its local source holds it (new reason `workspace-manifest`, stage 6, shown in the filter report), and its path in the repository is an input of `filesKey` for that project only (`build/workspace-manifest.ts`, `filter.ts`, `files-key.ts`); a `profile` that is the manifest is refused when `askfolio.yaml` is loaded (`docs/04` §1.3, §4.2, §4.3).
  - C. The two lists enter `cardKey` and `ownerInputsSha256` only when either holds an entry, so a project without them keeps the previous CLI's digests and a version 4 `prepare.json` is stale for the prompt version (`card-key.ts`; `docs/04` §6.1, §6.6).
  - D. The build's card diff masks every line, old or new, holding a term of the project's current list (`cards/terms.ts` `maskedDiffLine`).
  - E. Scan and injection previews (the card's fields and the rendered card) and unknown keys of schema errors are masked when the field or line holds a term or the preview is part of one (`validate.ts`, `check.ts`).
  - F. A term in text the CLI generates (headings, labels, provenance line, project id or tier, computed language names) is named as such, sends to the owner (the term, or the project's id or title) and asks no rewrite unless a field of `card.json` holds it too; a section whose heading holds the term is named by its number. Rule 11's last sentence covers that case (prompts still version 5, which nothing has shipped; digests re-recorded).
  - G. A link's label and URL are compared apart.
  - Choice: the masking placeholder is one text everywhere, `[not shown: it holds a term of card.forbiddenTerms]`; the fixed vocabulary of the CLI's own messages (`CARD.md`, `index.md`) is not masked, so a term that is one of those words still appears in them.
- **After the second review (items 1 to 6, same day).** The principle applied: a workspace that declares no `card.forbiddenTerms` and no `card.restrictions` behaves as before this task.
  1. The `push` check reads nothing unless a built project declares terms, reads `CARD.md` and `index.md` only as regular files (anything else is the validation's, exit 8), and never throws over the other checks' lines (`push/preconditions.ts`).
  2. A retained project's term finding no longer pre-empts the re-check of its recorded scans and notes: both are reported in one line, code by the build's priority (`alongTermError` in `build/orchestrate.ts`); the kept-card checks read the card record and `meta.json` only for a project that declares terms.
  3. A finding needs the term in the rendered card, its index line as written, or `card.json`; the catalogue of generated texts only chooses the remedy, and only for texts the card holds (`cards/limits.ts`).
  4. `push` finds a project's index line by the form `index-md.ts` writes (title, scope and tier at the start, the card's path at the end, exactly one such line).
  5. The manifest path test uses `..` or a `../` prefix (`pathWithin` in `build/workspace-manifest.ts`).
  6. The folding and the blank-entry checks use `\p{White_Space}` (U+0085 included) (`@askfolio/shared` `text.ts`, `snapshot.ts`).
  - Choice under the principle (reversed in the third pass, below): the manifest exclusion and the `profile` rule of B were made to depend on a declared list; number errors keep their pre-task masking in scan-matched fields (their quoted token serves the term masking only). `input.json` always holds the two lists (`[]` when absent), the shape the version 5 prompt describes.
- **After the third review (points 1 to 3, same day).**
  1. The exclusion of the workspace's `askfolio.yaml` (stage 6, `workspace-manifest`, its part of `filesKey`) and the refusal of a `profile` that is the manifest apply again whatever `askfolio.yaml` declares: a condition on a declared list would flip `filesKey` and could leave the manifest in a pushable snapshot. It is the one accepted exception to "a workspace without lists behaves as before": a project whose source holds the workspace has its files filtered again, once (`docs/04` §1.3, §4.2, §4.3). The test that showed the manifest still published without lists now shows it dropped, and the profile refused.
  2. `push` fails closed on the line of `index.md`: for a built project that declares terms and has a real card, a regular `index.md` without exactly one line of the form `index-md.ts` writes gives `build_stale` naming the project and `askfolio build`; a non-regular `index.md` stays the validation's (`push/preconditions.ts`, `docs/07` §2.6).
  3. `build`: a failed notes scan on the paths that keep a card over new files or under `--no-cards` (with `--force`) is held and combined with the kept card's term finding, so both are reported (exit by priority); a project that declares no term, or whose card is taken, stops at the notes failure as before (`build/orchestrate.ts`, `docs/04` §6.3).
