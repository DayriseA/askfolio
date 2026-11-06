# 38 — Launch content
**Status:** in-progress
**Depends on:** 36, 37
**Human required:** yes: the owner chooses the projects and their tiers, approves the profile and the card previews, and approves the production push.
**Size:** M
## Goal
Production serves the owner's real content, and nothing of the development content. Until now the three projects (`checkout-surge`, `repos-backup`, `hg-poc`) and their cards were development fixtures: task 35 pushed them only as a technical push, to validate `system-v2`, the 28c fix, the rebuilt image and the local-card chain on Fly. Production is a closed pre-production until the portfolio is published (task 28b): no chat opens without a Turnstile token from the portfolio origin. This task replaces the content before that opening.
## Governing documents
- `docs/12-operator-guide.md` (the whole path: §1, §3.2, §3.3, §4, §5 to §8)
- `docs/04-snapshot-and-manifest.md` §6, §7, §8
- `docs/06-security-and-abuse.md` §10, §11, §12
- `docs/05-agent-runtime.md` §8.4 (retention)
- Task 27e (profile draft from the CV), task 35 (runbook, checks)
## Scope
### In
- The owner chooses the real projects and their tiers (stop point, `docs/12` §3.3, including the `summary-only` confidentiality confirmation). Projects that are not chosen are removed (`project remove`).
- The owner finalizes `profile/PROFILE.md`, starting from the task 27e draft (stop point, `docs/12` §3.2).
- The cards are written by the local path as `docs/12` §4 says (prepare, one sub-agent per card, check loop). The owner reviews each `CARD.preview.md` and the card diff, and this review is not deferred.
- Build, local push, a targeted eval (`<workspace>/eval/<name>.yaml`). The full built-in eval runs only on a `docs/12` §7 trigger: a system or card prompt version newer than the last full run. Task 36 ran the full set on `system-v2` (it changed no prompt, so the version did not move), so new content alone does not trigger it.
- No trace of the development content in production:
  - the new snapshot replaces the old one (the dry-run plan shows the old projects `removed`; health shows the new version; `fly ssh` lists only the chosen projects under `/snapshot/projects/`);
  - the question-log rows written by tests are listed with `log export` (count and scopes only, `docs/06` §9) and reviewed with the owner. The production deploy key has no `deployment:data:view`, so sessions and counters are the owner's dashboard check. The owner decides whether to delete the test rows (dashboard, owner's action) or let retention expire them.
- The first push of the real content, after the owner's explicit approval, with the checks of task 35: health (new snapshot, `state: ok`), the prompt version and the image on the machine, rule 8 for each `summary-only` project, the two refusals, exactly one machine.
### Out (explicitly deferred to which task)
- The widget on the portfolio and the browser checks: 28b.
## Deliverables
- The owner workspace's new content (not committed), the eval scorecard and its cost, execution notes with every stop point and its answer, the approval, the push output and the checks.
## Acceptance criteria
1. Every project, tier and the profile are the owner's choices, recorded in the notes.
2. Every card passes `card check`, and the owner reviewed each preview before the push.
3. Production serves only the chosen projects; the development rows in Convex were reviewed with the owner.
4. The push happened only after the owner's explicit approval; the checks of task 35 pass.
## Verification
```bash
node packages/cli/dist/bin.js card check --all --json --workspace "$BACKLOG_OWNER_WORKSPACE"                     # on the host
node packages/cli/dist/bin.js build --cards local --workspace "$BACKLOG_OWNER_WORKSPACE"                         # on the host
node packages/cli/dist/bin.js eval --cases "$BACKLOG_OWNER_WORKSPACE/eval/<name>.yaml" --workspace "$BACKLOG_OWNER_WORKSPACE"   # on the host, local stack
node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --workspace "$BACKLOG_OWNER_WORKSPACE" --dry-run   # the projects not chosen: removed
# Only after the owner's explicit approval: the push and the checks of task 35's runbook.
```
## Notes for the implementer
- Frugality: no card call through the API (the cards are written locally). One targeted eval run; the full built-in set only on a `docs/12` §7 trigger; rerun only a failing case, once. Record the provider's usage before and after each run.
- Production at the end of task 35: release `v8`, image `registry.fly.io/redacted-fly-app:20261104T185421Z-817b4a2c`, machine `redacted-machine-1` in `cdg`, snapshot `20261104T181159Z` (the three development projects). Check `fly machine list` first.
- Why after 36 and 37: 36 closes the off-topic residual risk before the content goes public, and 37 makes `push` refuse a stale generic image (the trap found in task 35). Rebuild the generic image from the checkout that ships in any case (`docs/12` §8 step 1).
## Execution notes
