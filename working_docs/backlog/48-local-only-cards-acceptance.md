# 48 — The owner's cards under the single writer, evaluation and production push
**Status:** todo
**Depends on:** 47
**Human required:** yes (the owner's approval of the production push, nothing else)
**Size:** S
## Goal
The owner's workspace and production run on the CLI of task 47. That task bumps the card prompts to version 3, so the build refuses the six cards of the owner workspace as stale (`checkout-surge`, `social-media-coach`, `oc-lettings`, `epicevents-crm`, `gudlift-registration`, `softdesk-api`), although their text is still right: the owner is satisfied with them, and neither the prompt's rules nor the schema changed. The cards are not rewritten. They are prepared again, put back unchanged, checked and built; then, with the owner's explicit approval, `push --target fly:<app>` ships the result.
## Governing documents
- `docs/12-operator-guide.md`
- `docs/07-maintainer-cli.md` §2.5 to §2.7, §2.9, §2.10, §3.11
- `docs/04-snapshot-and-manifest.md` §6, §9
- `docs/decisions/D23-cards-written-by-a-local-agent-only.md`, D8
- `AGENTS.md` rules 8, 13; "How to make a change" step 6
- Tasks 35 and 28 (production runbook); `00-spec-feedback.md` S100
## Scope
### In
- First, the owner workspace's `lock.json`, which the CLI of task 47 refuses (`invalid_config`: every entry holds `cardModel`, a field that no longer exists, S100 (b) and (f)): after a backup copy outside the workspace, remove the `cardModel` field from each entry and nothing else. The lock is not deleted, whatever the error message suggests: deleting it pins every project again at the latest commit of its `ref`, under cards written for the current pins.
- Then, on the owner workspace (`$BACKLOG_OWNER_WORKSPACE`): `card prepare --all` (no model call; each `card.json` becomes `previous-card.json`), each `previous-card.json` copied back as `card.json` byte for byte, `card check --all --json`, `build --force`, `push --target local:<dir>`, the local stack. `--force` because the project directories of the current snapshot hold a `meta.json` with `cardModel`: the build refuses to reuse them and reports them as modified by hand. The pins do not move, so the files stage rebuilds the same files.
- A card is edited only if `card check` refuses it, and then only what the error names; the owner is told which card and why before the build.
- Checks of the result: six cards whose `CARD.md` differs from the one in production by the provenance line alone (`card-<tier>@2` to `card-<tier>@3`); any other difference is explained or stops the task. Rule 8 for `social-media-coach` in the snapshot, the local target and the owner image.
- The evaluation of `AGENTS.md` step 6: one targeted run on the local stack, a cases file outside the repository with a few card-content cases across the projects (stack, role, architecture, the "no further detail" answer on the `summary-only` one). The full built-in set is not run. This is an exception to `docs/12`, which asks for the full set when a card prompt version changes, approved by the owner on 2026-11-24 for this release only (S100 (d)): the prompts lose a delivery that no card used, and the cards' text is unchanged. The guide's rule stands for every other prompt change. A failing case is rerun alone once to separate a flake from a regression; a regression blocks the production push.
- Anything `docs/12` says wrongly about these steps after task 47: fixed here when small, else a follow-up task.
- The owner's explicit approval, asked with the card diffs, the eval scorecard and the plan of `push --target fly:<app> --dry-run`; then `CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" askfolio push --target fly:$BACKLOG_FLY_APP`, the health check (`snapshot.version`, `state: ok`) and one chat turn in one project scope.
### Out (explicitly deferred to which task)
- Rewriting or improving a card's content.
- Any code or specification change beyond small fixes to `docs/12`: a follow-up task.
## Deliverables
- The owner workspace's cards and snapshot under version 3 (not committed), fixes to `docs/12` if any, execution notes with the commands run, the card diffs, the eval scorecard and its cost, the approval, the push output and the health result.
## Acceptance criteria
1. The six cards pass `card check` with their `card.json` identical to the one production was built from, or each edit is listed with the check error that required it.
2. `askfolio build --force` exits 0 with every `ASKFOLIO_LLM_*` variable unset, and every pin of `lock.json` is the one production was built from.
3. Rule 8 holds for `social-media-coach` in the snapshot, the local target and the owner image.
4. The targeted eval reaches `--min-score` (default 0.9), or each failure is recorded as a pre-existing residual risk accepted by the owner.
5. The production push happens only after the owner's explicit approval in chat; health reports the new snapshot version and `state: ok`.
## Verification
```bash
node packages/cli/dist/bin.js card check --all --json --workspace "$BACKLOG_OWNER_WORKSPACE"                   # on the host
(unset "${!ASKFOLIO_LLM_@}"; node packages/cli/dist/bin.js build --force --workspace "$BACKLOG_OWNER_WORKSPACE")   # on the host, bash: every ASKFOLIO_LLM_* variable unset for this command only
node packages/cli/dist/bin.js push --target "local:$PWD/snapshot" --workspace "$BACKLOG_OWNER_WORKSPACE"          # on the host
node packages/cli/dist/bin.js eval --cases <targeted file> --service-url http://localhost:8787 --workspace "$BACKLOG_OWNER_WORKSPACE"   # on the host
# Only after the owner's explicit approval:
CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --workspace "$BACKLOG_OWNER_WORKSPACE"   # on the host
```
## Notes for the implementer
- **Frugality.** No card call exists any more. One targeted eval run (task 35's cost about 0.015 USD); rerun only a failing case, once. In production, one health request and one chat turn.
- **Card writes need the owner's authorization** for the session, as in task 35 (`.askfolio/cards/` of the owner workspace).
- The owner image must be built from the generic image of the CLI's version (`docs/07` §2.6 step 1): the service of task 47 reads the snapshot of task 47.
- The command lines above follow S100 (a)'s default (`build` without `--cards`); if the owner answered otherwise, use what `docs/07` says.
## Execution notes
