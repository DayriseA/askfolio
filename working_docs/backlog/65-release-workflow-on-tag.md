# 65 — A release is built and published by a workflow when its tag is pushed
**Status:** in-progress
**Depends on:** 64
**Human required:** yes (the owner's decision of 2026-12-04; the rehearsal on GitHub needs the workflow on `main`, so the owner's merge of `dev` into `main`, and the owner's go for one run that creates a draft release, deleted afterwards)
**Size:** S
## Goal
Task 64 made the release a manual procedure (D30, `docs/12-operator-guide.md` section 8.1): tag, build the files, `gh release create`, move the number. The owner's decision of 2026-12-04: a GitHub Actions workflow does the two middle steps when the tag `v<version>` is pushed. The maintainer still pushes the tag and moves the number; the commands of the two middle steps stay in the guide as the fallback, for the day GitHub Actions is down or the workflow fails.

The reason is not time saved, a release happens a few times a year. It is that the files of a release are then built on a clean machine, the same way each time, and that the repository shows a real, small and careful use of GitHub Actions. The second point matters to the owner: the project is a showcase of their work and is going public.

## The owner's decisions (2026-12-04)
1. The workflow is the main path; steps 2 and 3 of section 8.1 stay as the documented fallback.
2. The trigger is the push of a tag `v*`. A second trigger, by hand (`workflow_dispatch`), rehearses the workflow: it builds and creates a **draft** release, which publishes nothing.
3. The care a reader of the workflow looks for first: the token has only the right it needs (`contents: write`, nothing else), and every third-party action is pinned by commit, not by a version tag.
4. The workflow needs no secret of Fly, Convex or a model provider: only the token GitHub gives each run.
5. Checks on every pull request are another task (66).

## Governing documents
- D30 (the release and the version rule), D8 (the evaluation is never part of a pipeline; it says nothing against a workflow that builds), `docs/11-roadmap.md` section 4 (the backlog item "CI pipeline")
- `docs/12-operator-guide.md` section 8 and 8.1; `CHANGELOG.md` (its introduction: an entry is the notes of its release); `AGENTS.md` ("CI: none in V1", the layout, "Version and releases")
- `docs/decisions/README.md`: an accepted record is never edited to say something else; D30 says a release is made by hand and rejects a release workflow, so this task needs a new record that amends it
## Scope
### In
- **`.github/workflows/release.yml`.**
  - On the push of a tag `v*`: check out the tagged commit; refuse (fail, create nothing) when the tag's name is not `v` followed by the version the repository states, when the entry `## <version>` of `CHANGELOG.md` is missing or empty, or when a release already exists for the tag (never overwrite one); build the files as section 8.1 step 2 does; create the release with the eight files and the entry as notes, exactly what section 8.1 step 3 creates (same title, same files, same notes); end by checking that the release lists the eight names.
  - By hand (`workflow_dispatch`): the same build and the same checks on the chosen ref, then a draft release clearly named as a rehearsal. A draft is visible only to people who can write to the repository, and the rehearsal's run ends by telling how to delete it.
  - `permissions`: `contents: write` for the job that creates the release, nothing else, and nothing at the workflow's top level beyond what the checkout needs. No other secret. Third-party actions pinned by full commit SHA with the version in a comment. One run per tag at a time (`concurrency`). A time limit on the job.
  - The build environment: the development container, through `node scripts/container.mjs`, as section 8.1 says ("so the files do not depend on the operator's machine"), unless you measure a reason against it; say which you chose and why, and how long a run takes.
- **D32**, short: the release's build and publication move to a workflow triggered by the tag; what stays by hand (the tag, the move of the number) and why (the maintainer decides when a version exists); the fallback; the limits every workflow of this repository keeps (no provider key, no Fly or Convex credential, never `askfolio eval`, D8; the least permissions; pinned actions). It amends D30. Index row. D30 gets only its status line.
- **`docs/12-operator-guide.md` section 8.1**: the workflow as the main path. Step 1 (the tag) and step 4 (the next number) are unchanged. Between them: how to follow the run and check its result (`gh run watch`, `gh release view`), what to do when it fails (read the run, rerun it, or use the fallback), and the fallback itself: the commands of today's steps 2 and 3, preceded by the check that no release exists for the tag. The paragraph on an interrupted release follows. Keep the section short: it must not grow by more than it needs.
- **The other documents that say a release is made by hand or that there is no CI**: `AGENTS.md` (the "CI" line, the layout with `.github/workflows/`, "Version and releases"), `CHANGELOG.md` (one line in the entry of the version in progress if an integrator has a reason to know where the files are built), `docs/11-roadmap.md` (the backlog item "CI pipeline": what this task covers of it). Search the repository for the others.
- **A static check of the workflow file** that runs without GitHub: `actionlint`, if it can run in the development container or as a pinned container image; say in the notes what ran. No test of the repository's suite calls GitHub.
### Out (explicitly deferred to which task)
- Checks (lint, types, tests, image build) on pull requests and pushes: task 66.
- Moving the number or pushing the tag from a workflow; choosing the number or writing the changelog from commit messages (release-please, semantic-release): not planned, the maintainer decides when a version exists.
- Signing or attesting the files; a container image in a release: not planned.
- The release `v0.2.0` itself: at the next production push, with the owner. It will be this workflow's first real run.
## Deliverables
- The workflow, D32 and its index row, the documents; execution notes with the rehearsal's result.
## Acceptance criteria
1. The workflow file passes the static check, requests no permission beyond `contents: write` on the release job, uses no secret other than the run's token, and names every third-party action by commit.
2. Read step by step, the tag-triggered path produces what section 8.1 step 3 produces by hand: the same eight files, the notes of the version's entry, the same title; and it creates nothing when the tag does not match the repository's version, when the entry is missing, or when a release exists.
3. **The rehearsal** (after the owner merged `dev` into `main`, with the owner's go): one run started by hand ends green, its draft release lists the eight files and carries the entry as notes, and the draft is deleted afterwards. The notes give the run's duration.
4. A reader of section 8.1 knows what the workflow does, what stays theirs, how to check the result, and can still make the release by hand from the fallback commands.
5. No document says a release is made only by hand, and none says the repository has no workflow; D8's rule on the evaluation is stated unchanged.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```
Then the static check of the workflow, and the rehearsal of criterion 3 (the supervisor's step, with the owner).
## Notes for the implementer
- Check GitHub's own documentation for every behaviour you rely on, do not write from memory: when a `workflow_dispatch` workflow becomes runnable (it must exist on the default branch), which commit's workflow file a tag push uses, what a draft release does to a tag that does not exist, what `--verify-tag` checks, the default permissions of the run's token. Quote the pages you used in the notes.
- A fork whose owner pushes a tag `v*` runs the workflow in the fork and publishes there. That is theirs; add no guard that writes an account name into the file.
- Publish nothing yourself: no tag, no `gh release`, no `gh workflow run`, no push. The rehearsal is the supervisor's.
- The documents are the contract: plain wording, the reason next to each rule.
## Execution notes
