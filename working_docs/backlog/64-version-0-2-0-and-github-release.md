# 64 — Version 0.2.0, and the widget distributed by GitHub release
**Status:** todo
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
