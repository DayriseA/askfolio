# 64 — Version 0.2.0, and the widget distributed by GitHub release
**Status:** done
**Depends on:** 63
**Human required:** no for the task (the owner's decisions of 2026-12-02; no paid run, no production push, nothing published). The first release itself is made with the owner at the next production push.
**Size:** S
## Goal
Two things about the same subject, decided by the owner on 2026-12-02.

**The version.** Every package has said `0.1.0` since the first commit, and no tag existed. The number has two real uses: the generic image is named `askfolio:<CLI version>`, and `GET /v1/health` reports it. With one number for every state of the repository, two different images carried the same name on 2026-12-01 (the rollback image had to be renamed by hand), and health said `0.1.0` before and after the production push. The tag `v0.1.0` now marks commit `d94ea73`, the commit the production of 2026-12-02 was built from. This task moves the repository to `0.2.0` and writes the rule that keeps the number meaningful.

**The distribution of the widget.** The documents say that the npm package `@askfolio/widget` and a GitHub release asset are the planned channels. The owner drops npm: the integration is "copy a file into a static site", the expected audience is a few people, and an npm scope costs an account, an organisation and tokens for no gain to them. A GitHub release with the built files attached is the one channel. It also removes today's real cost for an integrator: a clone, Node 26, pnpm and a full build to obtain one file of 115 KB.

## The owner's decisions (2026-12-02)
1. The tag `v0.1.0` marks what was pushed to production on 2026-12-02 (done, on `d94ea73`, pushed). It has no release files: the documents of that commit say nothing is published.
2. `dev` moves to `0.2.0`: a minor step, since ceilings, prompts and the judge's rule changed behaviour during the 0.1.0 line.
3. No npm package. GitHub releases only. npm can be added later if someone asks.
4. A release is made by hand with documented commands; no automation, no CI (D8).
5. The first release with files is `v0.2.0`, at the next production push.

## Governing documents
- `docs/02-architecture.md` section 3.1 (distribution); `docs/08-widget.md` section 1; `docs/11-roadmap.md` (the widget's distribution item); `docs/13-integration-guide.md` section 2; `docs/14-headless-client.md` (its section on obtaining the client); `README.md`
- `docs/07-maintainer-cli.md` (`push`: the base image `askfolio:<CLI version>`); `docs/12-operator-guide.md` sections 8 and 13; `deploy/Dockerfile` (`ASKFOLIO_VERSION`)
- D13 (its line on publication to npm and GitHub releases), D22, D8; `AGENTS.md` rule 16 (a change of `docs/02` needs a decision record)
## Scope
### In
- **The number.** `0.2.0` in the root `package.json`, in every package of `packages/`, in `examples/portfolio-demo/package.json` if it follows the repository's version (say in the notes if it does not), and in the default of `ASKFOLIO_VERSION` in `deploy/Dockerfile`. One number for the whole repository, as today.
- **The rule, written where an operator and a contributor find it** (the implementer chooses the document; `docs/12` section 8 and `AGENTS.md` are the candidates):
  - the version written in the repository is the version of the next release;
  - a release is an annotated tag `v<version>` on the commit a production push was built from, and a GitHub release on that tag with the built files;
  - the commit that follows a release moves the repository to the next number, so that no later build carries a released number;
  - before 1.0, the minor number moves when behaviour, a default, the API contract or what an operator must configure changes; the patch number moves for a correction.
- **D30**: the widget and the headless client are distributed by GitHub release, no npm package; the version rule above in a few lines. It amends D13's line on publication. Status accepted, 2026-12-02.
- **The documents**: every place that names npm as a planned channel (`README.md`, `docs/02` section 3.1, `docs/08` section 1, `docs/11`, `docs/13` section 2, `docs/14`) says instead that the files come from the GitHub release of a version, from `v0.2.0` on, or from a build of the repository at a commit, as today. The integration guides tell an integrating agent which of the two to use: the release when the version it needs has one, the build otherwise. The pin file keeps its two lines (version, commit); for a release the commit is the tag's.
- **The release procedure**, as commands an operator's agent can run, in the document that holds the production push: the tag, the build of the files from that tag in the development container, `gh release create` with the files, then the move to the next number. The files are the ones the two integration guides tell an integrator to copy (the widget's module; the headless client, its markdown module, their type declarations and source maps): take the list from the guides and from `packages/widget/dist/`, do not invent one.
- **`CHANGELOG.md`** at the root, short, written for integrators and operators, not a list of commits: one entry for 0.1.0 (the first production line, closed on 2026-12-02; what an operator who followed it must have, including `kill_timeout = 300` in `fly.toml`, the per-question ceilings of D29 and the temporary refusal of task 63) and one for 0.2.0 (distribution by GitHub release; no change of behaviour of the service, the widget or the client so far). The release notes of a GitHub release are its entry.
- **No accidental publication**: `"private": true` on the packages that do not have it, unless a build step, a test or a document depends on a package being publishable. Say in the notes what was found.
- Tests: whatever pins the version follows it (`deploy/Dockerfile` already refuses an `ASKFOLIO_VERSION` that differs from the packages). Test fixtures that write `0.1.0` as sample data stay as they are unless a test compares them with the real version.
### Out (explicitly deferred to which task)
- Making the release `v0.2.0`: at the next production push, with the owner.
- A production push, a rebuild of the generic image for production: none here. Production keeps `0.1.0`.
- An npm package, a CDN, a release workflow: not planned.
- Any change of the service's, the widget's or the client's behaviour.
## Deliverables
- The version change, D30 and its index row, the documents, `CHANGELOG.md`; execution notes.
## Acceptance criteria
1. Every `package.json` of the repository's packages and the Dockerfile's default say `0.2.0`; `docker build -f deploy/Dockerfile` would not refuse the version (its check compares the two; the supervisor builds the image once).
2. No document says an npm package is planned or tells anyone to install one; D13 is not edited except its status line if the decisions' convention asks for it, D30 states the change.
3. A reader of the operator guide can make a release from the commands written there without guessing a file name, and knows that the number moves right after.
4. A reader of either integration guide knows where the files of a released version come from, and what to do for a commit that has no release.
5. `CHANGELOG.md` exists, with the two entries, and what it says of 0.1.0 is true of commit `d94ea73` (the documents of that commit are the source).
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```
## Notes for the implementer
- Nothing is published by this task: no `gh release create`, no tag, no push. The tag `v0.1.0` exists already.
- `docs/13` section 2 says that health reports only the version, so an integrator cannot find the service's commit: with releases, a released version names its tag. Keep the sentence true.
- The documents are the contract: plain wording, the reason next to each rule, no marketing.
- No real provider in tests; no paid run.
## Execution notes

### 2026-12-02 — implementation

**The number.** `0.2.0` in the root `package.json`, the five packages of `packages/`, `examples/portfolio-demo/package.json` (it followed the repository's version, `0.1.0`, so it moves with it) and the default of `ASKFOLIO_VERSION` in `deploy/Dockerfile`. `packages/service/test/image.test.ts` compares that default with the CLI's version. One test compared the real version with a literal: `packages/cli/test/commands.test.ts` ("lock.json is not rewritten when no pin moves") replaced `"cliVersion": "0.1.0"` in a lock the CLI wrote; it now replaces the real `cliVersion()` and asserts that the replacement happened (with `0.2.0` the old literal would have made the test vacuous). The other `0.1.0` in tests are sample data (fake health answers, eval fixtures) and stay.

**`"private": true`.** Added to `@askfolio/cli`, `@askfolio/shared`, `@askfolio/state` and `@askfolio/widget`; the root, `@askfolio/service` and `@askfolio/portfolio-demo` had it. Nothing depends on publishability: no `pnpm pack`, `npm pack` or publish in scripts, tests or `deploy/`; `pnpm --filter @askfolio/service deploy --prod` in `deploy/Dockerfile` copies workspace packages through their `files` field, which `private` does not change (the service was already private); the tests read `files`, `exports` and `dependencies`, never `private`; `scripts/check-deps.mjs` reads names and dependencies. `pnpm-lock.yaml` records neither versions nor `private` of workspace packages: unchanged.

**The rule and the procedure.** `docs/12-operator-guide.md` section 8.1 (new, after section 8, so no section is renumbered): the rule, when a release is made (every production push built from a commit without a release; a snapshot-only push from a released build makes none), the approval request of step 3 says the release follows, and four steps of commands: tag the commit of the generic image's revision label and push the tag (chained behind a check that the checkout is at that commit and clean); build in the development container; `gh release create --verify-tag` with the eight files and the `CHANGELOG.md` entry as notes (chained behind a non-empty check); move to the next patch with `sed` in the container, a check that prints only `checked`, the CHANGELOG entry, the checks and a commit. The bump commands were run on a scratch copy (GNU sed): every file moved, nothing printed but the end marker. Section 8 step 1 gains two preconditions (the CHANGELOG entry; no tag `v<version>` elsewhere). `AGENTS.md` has the rule for contributors (a change of behaviour moves the minor in its own commit and adds a CHANGELOG line) and `CHANGELOG.md` in the layout.

**The release files**, from `docs/13` section 2 (`askfolio-chat.js`, optional `.map`) and `docs/14` section 2's table (`askfolio-client.js`, `askfolio-markdown.js`, their `.d.ts` and `.js.map`), checked against `packages/widget/dist/`: eight files, exactly what `dist/` holds after a build.

**Documents.** D30 (48 lines) and its index row; D13's and D22's status lines say "amended by D30" (their text is unchanged; D22's follow-up still describes npm as planned, which the status line now qualifies). `docs/02` §3.1, `docs/08` §1, `docs/11` §1.5 (item left unchecked: no release with files exists yet), `docs/13` §2 (two sources, which to use, download commands, pin for a release, the health sentence kept true), `docs/14` §2 (same, with the six client files) and §7's pointer to the build, `README.md` (distribution, CHANGELOG row, the status paragraph that said "no code yet", decisions "D1 to D30"). Found on the way and corrected because they named an npm package or a release image: `docs/07` §2.6 step 1 ("or obtained from a release": no release carries an image), `docs/07` §2.11 and `docs/12`'s introduction ("embedded in the npm package", "available without a clone"), `docs/12`'s placeholder ("the installed package"), and the matching comment of `packages/cli/src/commands/guide.ts`.

**CHANGELOG.md.** 0.1.0 from the documents of `d94ea73` (`git show d94ea73:…`): `kill_timeout = 300` with `SIGTERM` (`deploy/fly.toml.example`, `docs/06` §7), the D29 defaults of `docs/10`, the Convex functions with task 63's admission rule deployed before the image, prompts `system-v7`, `rubric-v4`, `job-offer-v3`, card prompts version 5, and D27, D28 and the temporary refusal as what a visitor sees. The owner's own `fly.toml` choices of task 43 (provider routing, degraded fraction 0.5) are not in it: they are one deployment's settings, not the version's. 0.2.0: distribution by GitHub release, the version rule, no change of behaviour so far.

**Left as is, still true.** `@askfolio/widget` as the package name (layout tables, `pnpm --filter`, the pin's first line, which now says there is no npm package); D13's decision text and D22's follow-up (accepted records, amended by status line); "not published" about owner notes (`docs/04`, `docs/12`, card prompts, a test name); `1.0.0` in `docs/03`, `docs/04`, `docs/07` examples and test fixtures (sample values); `0.1.0` in test fixtures (sample data). Not changed, out of scope: `README.md` "How it works" still describes `askfolio snapshot apply` on the host, which D3 replaced.

**Tests that pinned the old wording.** `packages/cli/test/guide.test.ts` required "Neither is published yet" in `docs/13` and `docs/14`; the first verification run failed on those two tests (886 of 888 CLI tests passed). They now require the download path `/releases/download/v<version>/` and "there is no npm package, so do not try to install one", and still forbid an `npm install` or `pnpm add` of an `@askfolio` package.

**Verification** (`node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'`, second run): exit 0. Biome checked 500 files; typecheck passed; tests shared 388, state 295, widget 417, cli 888, service 939, all passed; build passed (`askfolio-chat.js` 36,784 bytes gzipped, under the 38,841 limit). One wording edit to `docs/08` §1 ("serves a pinned copy of it") came after that run started; no test reads that sentence. Nothing was tagged, pushed, published or built for production.

### 2026-12-02 — second pass, after the independent review

Twelve corrections from the review:
- **`docs/12`.** Only the maintainer of the Askfolio repository makes a release. The changelog precondition now applies only to a push a release will follow, so a snapshot-only push from `d94ea73` stays allowed. The generic-image name claim is limited to released versions (unreleased builds are told apart by the revision label). "Released" means a GitHub release with its files, with a resume rule for an interrupted release. Step 4 now fails, and commits nothing, on a missed file, a missing `## <next>` heading or a failed check. The blocks are said to be POSIX shell.
- **`docs/13`, `docs/14`.** The pin of a release comes from `git ls-remote <repo> 'refs/tags/v<version>^{}'`, with no clone. A build checks out the needed commit and checks `HEAD` first.
- **`CHANGELOG.md`, `README.md`, `acceptance/`.** The changelog follows §4.7 for cards and is accurate about `429`. The README dates production from 2026-11-02 and the closing tag to 2026-12-02. The npm action in `acceptance/manual-acceptance.md` and its row in `roadmap-evidence.md` are marked superseded by D30.
- **Commands checked on scratch copies.** The `ls-remote` peeled-tag pattern was run against a local bare repository with an annotated tag. Step 4's logic (with the checks replaced by a stub) was run in three cases: all moved (commits), one file not moved (stops), heading missing (stops).
- **Verification**, same command: exit 0; Biome checked 500 files, typecheck passed; tests shared 388, state 295, widget 417, cli 888, service 939, all passed; build passed.
- **Supervised loop, 2026-12-02** (implementer Claude Opus 5.5, effort high, two passes; reviewer Codex `gpt-6.2-astra`, reasoning effort high, two passes, one persistent session; about 30 minutes). The first review found eleven points, all in documents, all accepted, one reduced (no PowerShell equivalents for the release commands: one sentence says the blocks are POSIX shell). The three that mattered: the 0.1.0 entry of the changelog told operators to write every stale card again, which is not what section 4.7 says; the changelog precondition of section 8 blocked a snapshot-only push from a released commit; the block that moves the number could commit after a failed check. The supervisor added a twelfth: only the maintainer of the Askfolio repository makes a release, an operator who deploys from a clone they do not maintain skips section 8.1. The second review left five wordings, four of which the supervisor wrote (an interrupted release checks the checkout before the build and pushes a tag that exists only locally; the upgrade sentence of the integration guide no longer infers the commit from health for a service its operator built; two sentences of the 0.1.0 entry).
- **Not changed, by the supervisor's ruling:** both integration guides still tell an integrating agent to report a checkout with uncommitted changes and go on with the build. The line is older than this task, and what the human's checkout holds is theirs to explain.
- **Criterion 1, the image:** `docker build -f deploy/Dockerfile` of the working tree under a throwaway name ended with exit 0 and the label `org.opencontainers.image.version` `0.2.0`; the image was removed. The full verification ran again after the supervisor's wordings: exit 0, shared 388, state 295, widget 417, cli 888, service 939 tests.
- **Left for the next production push, with the owner:** the release `v0.2.0` (section 8.1 of the operator guide), then the move to `0.2.1`. Until then production says `0.1.0` and the local image `askfolio:0.1.0` is the one it was built from.
- **The README, at the owner's request (2026-12-04).** Its "How it works" section and two rows of its document table still described the design before D3 and D19: a push that uploaded changed projects to a host where `askfolio snapshot apply` swapped them in, and a SQLite schema. They now say what the documents say: the snapshot shipped whole in an owner image (D3), the state store and degraded mode (D19, D20), the check of private answers with its error when it cannot conclude (D27, D28), the ceilings of one question as safety nets with a spend ceiling (D29). The layout lists `packages/state`, `scripts/` and `working_docs/`. No test reads the README.
