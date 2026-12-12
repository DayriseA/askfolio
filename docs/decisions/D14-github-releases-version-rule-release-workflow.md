# D14 — Distribution by GitHub release, the version rule, the release workflow

- **Status:** accepted
- **Date:** 2026-12-02

## Context

An integrator needs one built file, the widget or the headless client (D13), to copy into a static site. Without a release, they would clone the repository, install Node and pnpm and run a full build to obtain it. The expected audience is a few people. A package registry costs an account, an organisation and tokens, and gives such an integrator nothing a downloaded file does not.

The version number has two real uses: the generic image is named `askfolio:<version>`, and `GET /v1/health` reports it. A number that never moves lets two different images carry the same name.

Release files built on whatever machine the maintainer uses are not built the same way each time. A small workflow builds them on a clean machine from the tag alone, and shows how GitHub Actions is used here.

Rejected alternatives:

- **npm as well as GitHub releases**: two channels to keep in step and credentials to guard, for no integrator who asked for npm. It can be added if someone asks.
- **A version per package**: every package ships from one commit, and the image check compares one number.
- **The tag, the number or the changelog produced by a tool from commit messages**: the maintainer decides when a version exists and writes what it changes for integrators and operators.
- **A workflow that holds credentials** to deploy or to evaluate: the production push stays on the owner's machine (D4), and the evaluation stays on demand (D10).

## Decision

- **One channel.** Each release is a GitHub release on its tag, with the built files of the widget and the headless client attached, the files the integration guides tell an integrator to copy. There is no npm package: every package is `"private": true`. The CLI and the generic image come from a build of the checkout; no release carries them. A commit without a release is obtained by a build of the repository at that commit.
- **The version rule.** One number for the whole repository.
  - The version written in the repository is the version of the next release.
  - A release is an annotated tag `v<version>` on the commit a production push was built from, and a GitHub release on that tag.
  - The commit that follows a release moves the repository to the next number, so no later build carries a released number.
  - Before 1.0, the minor number moves when behaviour, a default, the API contract or what an operator must configure changes; the patch number moves for a correction. Such a change adds a line to the version's entry in `CHANGELOG.md`, which becomes the release's notes.
- **The release workflow.** `.github/workflows/release.yml` runs when a tag `v*` is pushed: it builds the files in the development container and creates the release, with the changelog entry as notes. It creates nothing when the tag is not `v` followed by the version the repository states, when the entry is missing or empty, or when a release, even a draft, exists for the tag. Started by hand, it rehearses with a draft release.
- **What stays the maintainer's**: pushing the tag, which is the decision that a version exists, checking the result, and moving the number. `main` holds the release commit before the tag is pushed. The commands of the build and of the release stay in the operator guide as the fallback.
- **The limits of every workflow of this repository:**
  - no secret but the token GitHub gives each run: no model provider key, no Fly or Convex credential;
  - never `askfolio eval` (D10), so no workflow spends on a model;
  - the token has only the permissions a job declares, nothing at the workflow's level (`permissions: {}`);
  - every third-party action is pinned by its full commit SHA, with its version in a comment;
  - an input someone can choose, such as a tag name, reaches a script through an environment variable, never written into it;
  - a time limit on every job;
  - `actionlint` passes on every workflow file.

## Consequences

### Positive

- An integrator downloads the files of a released version, with no clone, no Node and no build.
- `askfolio:<version>` and the `version` of health name one commit for a released version.
- The files of a release come from the tag, built on a clean machine the same way each time; a wrong tag, a missing changelog entry or an existing release stops the run before anything is published.

### Negative

- A release is a step after the production push; a forgotten one leaves a version without files, and the next push still needs the number to have moved.
- A run on GitHub is the only full test of the workflow; the rehearsal shows it before a real release.

`docs/12-operator-guide.md` section 8.1 holds the procedure; `AGENTS.md` the rule for contributors.
