# 65 — A release is built and published by a workflow when its tag is pushed
**Status:** done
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

### 2026-12-05, implementation (uncommitted, for the supervisor)

**Files.** New: `.github/workflows/release.yml`, `docs/decisions/D32-release-built-by-a-workflow-on-its-tag.md` (47 lines). Changed: `docs/decisions/README.md` (D32 row), D30 (status line only: "accepted, amended by D32 …"), `docs/12-operator-guide.md` §8.1 (step 2 the workflow, step 3 failure and fallback, the interrupted-release paragraph moved after step 4 and updated), `AGENTS.md` (layout, the "CI and workflows" line with the `actionlint` command, "Version and releases"), `CHANGELOG.md` (one sentence in 0.2.0's "Distribution"), `docs/11-roadmap.md` (§1.6 workspace line, §4 "CI pipeline"), `docs/06-security-and-abuse.md` §12 and `docs/07-maintainer-cli.md` (eval) ("there is no CI in V1" removed).

**The workflow.** Triggers: `push` of tags `v*`, `workflow_dispatch`. `permissions: {}` at the top; the one job `release` has `contents: write`. `concurrency: release-${{ github.ref }}`, `cancel-in-progress: false`. `runs-on: ubuntu-24.04` (not `ubuntu-latest`, which the runner images announce moves to 26.04 in November 2026), `timeout-minutes: 20`, `shell: bash` (`-eo pipefail`). Steps: checkout (`persist-credentials: false`); checks (tag = `v<version>` when the ref is a tag, no release or draft for `v<version>` in `gh release list`, the entry non-blank by the awk of §8.1); build (`chmod -R a+w .`, then `node scripts/container.mjs -c 'pnpm install --frozen-lockfile && pnpm build'`, no token in that step); `gh release create "$TAG" "$MODE"` (`--verify-tag` on a push, `--draft` by hand, tag `rehearsal-<version>-<run id>-<attempt>`, title `Askfolio <version> (rehearsal)`), then a comparison of the release's asset names with the eight names; a rehearsal ends with the delete command in the log and the step summary. No `${{ }}` in any `run:`: only default variables (`GITHUB_REF_NAME`, …), quoted.

**Pinned action.** `actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1`: `git ls-remote https://github.com/actions/checkout 'refs/tags/v7.0.1' 'refs/tags/v7.0.1^{}'` printed one line (a lightweight tag, no peeled line); `git fetch --depth 1` of that SHA in an empty repository, `git cat-file -t` = `commit`, "prep v7.0.1 release (#2531)", 2026-07-17. v7.0.1 is the highest tag; its `action.yml` keeps `persist-credentials` (default true) and runs on `node24`.

**Why the development container, and the one change it needs on a runner.** Kept, as §8.1 asks. `scripts/container.mjs` needs on the host: Node (any recent: checked under `node:22-bookworm-slim`, the runner's Node is 22.23.5), Docker with compose v2 (runner: Docker 28.0.4, Compose 2.38.2; `--progress quiet` exists in compose v2.38.2's source), no TTY (it passes `-T`), no git in the container for the release files. It runs as `node`, uid 1000, while the checkout belongs to the runner's user: measured here with a clone `chown`ed to 1001 on fresh volumes: without the `chmod` the build fails (`TS5033 … mkdir /workspace/packages/shared/dist: permission denied`), with `chmod -R a+w` it passes and writes the eight files (cold install and build: 5 s here). The runner's uid is not on a GitHub page I found; the `chmod` works whatever it is. Estimated run: 2 to 4 minutes (image build about 1 to 2 min on a cold runner, install and build under 1 min); the rehearsal gives the real figure.

**GitHub documentation relied on** (docs.github.com, read through `https://docs.github.com/api/article/body?pathname=…`, 2026-12-05):
- `actions/concepts/workflows-and-actions/workflows`: "Each workflow run will use the version of the workflow that is present in the associated commit SHA or Git ref of the event."
- `actions/reference/workflows-and-actions/events-that-trigger-workflows`, `push`: `GITHUB_SHA` "Tip commit pushed to the ref"; "Events will not be created for tags when more than three tags are pushed at once." `workflow_dispatch`: "This event will only trigger a workflow run if the workflow file exists on the default branch"; `GITHUB_SHA` "Last commit on the `GITHUB_REF` branch or tag".
- `actions/how-tos/manage-workflow-runs/manually-run-a-workflow`: "To trigger the `workflow_dispatch` event, your workflow must be in the default branch."
- `actions/reference/workflows-and-actions/workflow-syntax`: "If you specify the access for any of these permissions, all of those that are not specified are set to `none`"; `permissions: {}` disables all; permissions are "adjusted … first at the workflow level and then at the job level"; concurrency: "at most one running job or workflow in a concurrency group … the queued job or workflow will be `pending` … any existing `pending` job … will be canceled"; group names "must be unique across workflows"; shell `bash` runs `bash --noprofile --norc -eo pipefail {0}`, unspecified runs `bash -e {0}`.
- `repositories/…/managing-github-actions-settings-for-a-repository`: "By default, when you create a new repository in your personal account, `GITHUB_TOKEN` only has read access for the `contents` and `packages` scopes."
- `actions/concepts/security/github_token`: the token is created per job, limited to the repository, "expires when the job finishes"; events it triggers create no run (except dispatch).
- `actions/how-tos/write-workflows/choose-what-workflows-do/use-github-cli`: "GitHub CLI is preinstalled on all GitHub-hosted runners … set an environment variable called `GH_TOKEN`."
- `actions/reference/security/secure-use`: "the preferred approach to handling untrusted input is to set the value of the expression to an intermediate environment variable"; "Pin actions to a full-length commit SHA".
- `actions/reference/runners/github-hosted-runners`: label list (`ubuntu-24.04` → Ubuntu2404 image), passwordless `sudo`, and "GitHub Actions must be run by the default Docker user (root). Ensure your Dockerfile does not set the `USER` instruction, otherwise you will not be able to access `GITHUB_WORKSPACE`" (the reason for the `chmod`). Software list: `actions/runner-images` `images/ubuntu/Ubuntu2404-Readme.md`.
- `rest/releases/releases`: "Only users with push access will receive listings for draft releases"; `target_commitish` "Unused if the Git tag already exists. Default: the repository's default branch"; and the note: when the commit of `target_commitish` (or the default branch's latest commit when omitted) "adds or modifies any file under .github/workflows/ relative to the repository's default branch", creation needs the workflows permission, which "The GITHUB_TOKEN … cannot be authorized for", else 404 or 403.
- Not found on docs.github.com: what a draft does with a tag that does not exist. gh's source (v2.106.0, `pkg/cmd/release/shared/fetch.go`) speaks of a draft's "pending tag name"; the rehearsal must confirm no tag `rehearsal-*` was created. `--verify-tag` is from the gh manual/source: "Abort in case the git tag doesn't already exist in the remote repository"; with assets and no `--draft`, gh creates a draft, uploads, then publishes, and deletes the draft if an upload fails; `gh release list` includes drafts (it has `--exclude-drafts`); `gh release view` finds drafts.

**Checks run.** `node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'`: exit 0 (Biome 505 files; tests shared 391, state 321, widget 444, cli 891, service 951, all passed; build wrote the eight files). Static check: `actionlint` 1.7.12, release binary (SHA-256 `8aca8db9…a3d8` matched the release's checksums file, in the scratchpad) and the image `rhysd/actionlint:1.7.12@sha256:b1934ee5…5667` (with shellcheck): both exit 0, no finding; a deliberate unquoted variable in a copy was reported (SC2086), so shellcheck was active. The check and create steps' scripts were run locally with a stub `gh`: the tag path, wrong tag, existing release, missing entry, empty entry (heading then a blank line), rehearsal, a dispatch on a mismatched tag, seven assets instead of eight: each behaved as intended. Nothing was pushed, tagged, published or dispatched.

**For the rehearsal (criterion 3, the supervisor's).** It must confirm: the run is green on `main`; the draft lists the eight names and its notes are the 0.2.0 entry; `git ls-remote --tags origin 'rehearsal-*'` prints nothing (no tag made by a draft); the run's duration; then `gh release delete <tag> --yes`. A rehearsal on a branch whose version already has a release refuses, by design.

**Open points.**
- The REST note on `.github/workflows/`: the workflow passes no `target_commitish`, so by the page's wording the check concerns the default branch's latest commit and cannot fail. Whether GitHub instead compares the existing tag's commit with `main` is not stated; if it does, a tag on a commit whose workflow files differ from `main`'s (for example `dev` with task 66's workflow before its merge) would fail with 404 or 403 at the release step, and the fallback with the maintainer's own token applies (gh suggests `gh auth refresh -s workflow`). The rehearsal cannot show it; the first real run (`v0.2.0`) will.
- §8.1's fallback now checks the entry with `grep -q '[^[:space:]]'` instead of `test -s`: an entry made of its heading and a blank line gave a one-byte notes file that `test -s` accepted.
- The 0.2.0 changelog line says the files are built by the workflow; if `v0.2.0` ends up released by the fallback, that sentence must change before the release.

### 2026-12-05, after the independent review (uncommitted)

- F1: §8.1's fallback build and creation are one `&&` chain, so a failed build or an empty entry creates nothing. A `( set -e … )` subshell was tried first and rejected: run through an agent's command wrapper, which puts the commands in an `&&` list, bash ignored `set -e` and `gh` still ran after a failed build (measured with a stub `gh`). The chain was measured the same way: failed build 0 calls, empty entry 0 calls, good case 1 call.
- F2: the result is checked with `gh release view "v$v" --json isDraft,assets --jq '"draft: \(.isDraft)", .assets[].name'` in step 2 and in the fallback. In step 3 the release is checked before anything else (`draft: false` and eight names: complete, go to step 4), and a draft is looked at and shown to the owner before it is deleted.
- F3: on a rehearsal the workflow writes the draft's tag and the delete command to the step summary before `gh release create`.
- F4: `docs/06` §12 (end of the cases paragraph) and the rationale sentence of `working_docs/backlog/README.md` no longer say there is no CI.
- F5: the 0.2.0 changelog sentence covers the fallback ("or, when the workflow cannot run, by hand with the same commands").
- F6: §8.1 step 1: the owner merges `dev` into `main` before the tag, with the reason; the tag command runs only after `git fetch origin main && git merge-base --is-ancestor "$rev" origin/main`. Section 8 step 1's release precondition points to it, D32 states it in one line, and the rehearsal paragraph says a rehearsal stops at a draft, so it does not show the publication. Open: by the docs' wording, a commit that `main` already holds adds no workflow change compared with `main`. Whether GitHub compares a commit that is behind `main` (when `main` changed workflow files after it) is not stated.

For information, not acted on:
- `chmod -R a+w .` gives more write access than the build needs; accepted: an ephemeral runner, no path from a fork into this job.
- The check for an existing release reads the newest 1,000 releases.
- A rehearsal dispatched on another ref than `main` builds that ref, while its draft's pending tag defaults to `main`.

### 2026-12-05, the supervised loop and the supervisor's rulings

- **Supervised loop** (implementer Claude Opus 5.5, effort high, two passes; reviewer Codex `gpt-6.2-astra`, reasoning effort high, two passes, one persistent session; about thirty minutes). The first review found no fault in the workflow's own path (triggers, permissions, the pin, the refusals before the build) and six points around it, F1 to F6 above: the fallback could publish after a failed build, the check of the result did not tell a draft from a published release, a rehearsal that failed midway did not name its draft, two sentences still said there is no CI, the changelog did not cover the fallback, and nothing made sure `main` holds the release commit. The second review found the six corrected and one sentence wrong: the reason given for the rule on `main`. Tally: rung 3, pass 2 of 3, failures 0.5 of 2.
- **The reason of the rule on `main`, rewritten by the supervisor** in section 8.1 and in D32. GitHub's page states the rule on workflow files for the creation of a release and for its update; `gh` creates a draft, uploads the files, then publishes the draft, and that publication is an update. What the page does not say is how the target of a draft is resolved when its tag already exists. The rule (the tag goes only on a commit `main` holds) removes the question. This replaces the first "Open point" above and the open sentence of F6.
- **Kept as they are** (the three points "for information" above): the `chmod` on an ephemeral runner, the list of 1,000 releases, a rehearsal on another ref than `main`. None can go wrong in the use this repository makes of the workflow.
- **Final verification, after the supervisor's edit:** exit 0; shared 391, state 321, widget 444, cli 891, service 951 tests; `actionlint` 1.7.12 (the pinned image), exit 0, no finding.
- **Left:** the rehearsal of criterion 3, with the owner's two approvals (the merge of `dev` into `main`, then one run started by hand). It shows the build on a runner, the eight files and the notes on a draft, that a draft creates no tag, and the duration. It does not show the publication of a release on a tag: the first real release, `v0.2.0`, will.

### 2026-12-05, the rehearsal (criterion 3), with the owner's approvals

- **The approvals.** The owner approved the merge of the task into `dev`, the merge of `dev` into `main` (both pushed, `1b09404`), then one run started by hand.
- **The run.** `gh workflow run release.yml --ref main`, run 47526035816 on `1b09404`: green, **52 seconds** from its creation to its end, 46 for the job. The build in the development container took 36 seconds on a cold runner (image build, install, build); the `chmod` was enough for the container's user to write. The checks before the build took one second, the creation of the draft and its check two.
- **The draft.** `rehearsal-0.2.0-47526035816-1`, title `Askfolio 0.2.0 (rehearsal)`, `draft: true`, the eight names. Its notes are the entry `## 0.2.0` of `CHANGELOG.md`, to the last line. The eight files, downloaded, are byte for byte those of a build on the supervisor's machine at the same tree (SHA-256 compared): the files do not depend on the machine.
- **No tag.** `git ls-remote --tags origin 'rehearsal-*'` printed nothing while the draft existed: a draft creates no tag (its page was `…/releases/tag/untagged-…`).
- **Deleted.** `gh release delete rehearsal-0.2.0-47526035816-1 --yes`; the repository has no release and the one tag `v0.1.0` afterwards.
- **Section 8.1** now says a run takes about one minute, instead of "a few minutes".
- **Not shown, as planned:** the publication of a release on an existing tag. `v0.2.0` will be the first, at the next production push; the fallback of section 8.1 is there for it.

### 2026-12-05, the first real release, `v0.2.0`

- **The production push of 0.2.0**, with the owner's approval after the dry run: the CLI and the generic image `askfolio:0.2.0` built from `55d5bda` (`main` and `dev`); six projects unchanged, the base image's revision changed, 9.1 MiB; the Convex functions, then the image; `GET /v1/health` answers version 0.2.0, `budget: "ok"`, `state: "ok"`. No evaluation was needed: no prompt, rubric or model changed since `v0.1.0`.
- **The tag and the run.** `v0.2.0` on `55d5bda`, pushed with the owner's approval; run 47539933055, green, 55 seconds. The release `Askfolio 0.2.0` is published (`draft: false`) with the eight files and the entry as notes.
- **The open question is answered:** the publication of the draft on an existing tag, with the run's token, went through. `main` held the commit, as section 8.1 requires.
- **The move of the number:** `e213518`, version 0.2.1, with the heading `## 0.2.1` and no text yet: the workflow refuses a release whose entry is empty, so the entry must be written before `v0.2.1` exists.
