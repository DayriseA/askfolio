# D32 — A release is built and published by a workflow when its tag is pushed

- **Status:** accepted
- **Date:** 2026-12-05
- **Amends:** D30 (its decision "By hand" and its rejection of a release workflow)

## Context

D30 made the release a manual procedure: tag the commit of the production push, build the files of the widget and the headless client in the development container, `gh release create`, move the number. It rejected a release workflow because the repository had no CI, by decision (D8). D8 is about the evaluation: running `askfolio eval` costs money and means something only after a change of model or prompt, so it is never part of a pipeline. It says nothing against a workflow that builds.

The files of a release are then built on whatever machine the maintainer uses. A release happens a few times a year, so time is not the reason. The reason is that the files are built on a clean machine, the same way each time, from the tag alone. The repository is also going public, and a small, careful workflow shows how GitHub Actions is used here.

Rejected alternatives:

- **The tag or the move of the number by a workflow, or the number and the changelog from commit messages** (release-please, semantic-release). The maintainer decides when a version exists and writes what it changes for integrators and operators.
- **A workflow that holds credentials** to deploy or to evaluate. The owner's production push stays on the owner's machine (D3), and the evaluation stays on demand (D8).

## Decision

- **The workflow** `.github/workflows/release.yml` runs when a tag `v*` is pushed. It builds the files in the development container and creates the GitHub release that `docs/12-operator-guide.md` section 8.1 describes: the same eight files, the same title, the entry of `CHANGELOG.md` as notes. It creates nothing when the tag is not `v` followed by the version the repository states, when the entry is missing or empty, or when a release, even a draft, exists for the tag.
- **A rehearsal.** Started by hand, the same workflow builds and checks the same way, then creates a draft release named as a rehearsal, which publishes nothing and is deleted afterwards.
- **What stays the maintainer's**: pushing the tag, checking the result, and moving the number after the release. Pushing the tag is the decision that a version exists.
- **`main` holds the release commit before the tag is pushed** (the owner merges `dev` into it): GitHub refuses the run's token a release whose target changes workflow files compared with the default branch, at creation and at update, and publishing the draft is an update; how the target of a draft is resolved when its tag exists is not documented, so the rule removes the question.
- **The fallback.** The commands of the build and of `gh release create` stay in section 8.1, for the day the workflow fails or GitHub Actions is down.
- **The limits of every workflow of this repository**, so that any reader can check them in a few lines:
  - no secret but the token GitHub gives each run: no model provider key, no Fly or Convex credential;
  - never `askfolio eval` (D8), so no workflow spends on a model;
  - the token has only the permissions a job declares, nothing at the workflow's level;
  - every third-party action is pinned by its full commit SHA, with its version in a comment;
  - an input that someone can choose, such as a branch or tag name, reaches a script through an environment variable, never written into the script;
  - a time limit on every job;
  - `actionlint` passes on every workflow file (the command is in `AGENTS.md`).

## Consequences

### Positive

- The files of a release come from the tag, built on a clean machine, the same way each time.
- A wrong tag, a missing changelog entry or an existing release stops the run before anything is published.

### Negative

- The workflow runs only when the tagged commit contains it, so a commit from before this decision is released by the fallback.
- A run on GitHub is the only full test; the rehearsal shows it before a real release.

### Follow-ups

- `docs/12-operator-guide.md` section 8.1, `AGENTS.md`, `CHANGELOG.md`, `docs/11-roadmap.md`, `docs/06-security-and-abuse.md` and `docs/07-maintainer-cli.md`.
