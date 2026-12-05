# D30 — The widget and the client distributed by GitHub release; the version rule

- **Status:** accepted, amended by D32 (the release is built and published by a workflow when its tag is pushed)
- **Date:** 2026-12-02
- **Amends:** D13 (its line on publication to npm and GitHub releases), D22 (the client is distributed like the widget)

## Context

D13 planned two channels for the widget script, the npm package `@askfolio/widget` and a GitHub release asset; D22 distributes the headless client like the widget. Neither existed: an integrator cloned the repository, installed Node 26 and pnpm and ran a full build to obtain one file of about 115 KB.

The integration is "copy a file into a static site", and the expected audience is a few people. An npm scope costs an account, an organisation and tokens, and gives such an integrator nothing a downloaded file does not.

The version number has two real uses: the generic image is named `askfolio:<CLI version>`, and `GET /v1/health` reports it. Every package said `0.1.0` from the first commit, and no tag existed. On 2026-12-01 two different generic images carried the same name (the rollback image had to be renamed by hand), and health said `0.1.0` before and after the production push.

Rejected alternatives:

- **npm and GitHub releases.** Two channels to keep in step, credentials to guard, for no integrator who asked for npm. It can be added later if someone asks.
- **A release workflow in CI.** There is no CI, by decision (D8). A release is a few commands an operator's agent can run by hand.
- **A version per package.** Every package ships from one commit, and the image check (`deploy/Dockerfile`, `askfolio push`) already compares one number.

## Decision

- **One channel.** From `v0.2.0` on, each release is a GitHub release on its tag, with the built files of the widget and the headless client attached: the files the two integration guides tell an integrator to copy. A commit without a release is obtained, as before, by a build of the repository at that commit. Askfolio publishes no npm package; every package is marked `"private": true`, so that no command publishes one by accident. The CLI and the generic image still come from a build of the checkout; no release carries them.
- **The version rule.** One number for the whole repository.
  - The version written in the repository is the version of the next release.
  - A release is an annotated tag `v<version>` on the commit a production push was built from, and a GitHub release on that tag with the built files.
  - The commit that follows a release moves the repository to the next number, so that no later build carries a released number.
  - Before 1.0, the minor number moves when behaviour, a default, the API contract or what an operator must configure changes; the patch number moves for a correction.
- **By hand.** The tag, the build of the files from it in the development container, `gh release create` and the move to the next number are commands in the operator guide (`docs/12-operator-guide.md` section 8.1). `CHANGELOG.md` holds one entry per version; the entry is the release's notes.
- The tag `v0.1.0` marks commit `d94ea73`, from which production was built on 2026-12-02. It has no release files: the documents of that commit say nothing is published.

## Consequences

### Positive

- An integrator downloads the files of a released version, with no clone, no Node and no build.
- `askfolio:<version>` and the `version` of health name one commit for a released version: its tag.
- No account, organisation or token for a package registry.

### Negative

- A release is a manual step after the production push; a forgotten one leaves a version without files, and the next push still needs the number to have moved.
- An integrator who needs a commit without a release still builds the repository.

### Follow-ups

- `docs/02-architecture.md` section 3.1, `docs/08-widget.md` section 1, `docs/11-roadmap.md` section 1.5, `docs/13-integration-guide.md` section 2, `docs/14-headless-client.md` section 2 and `README.md` name the GitHub release as the channel.
- `docs/12-operator-guide.md` section 8.1 (the rule and the procedure), `AGENTS.md` (the rule for contributors), `CHANGELOG.md`.
