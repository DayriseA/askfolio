# 35 — Acceptance of the local card path and production push
**Status:** todo
**Depends on:** 34
**Human required:** yes (the owner's approval of the production push, nothing else)
**Size:** M
## Goal
The new flow works end to end on the owner's real projects, driven by an agent that knows only the operator guide, and production gets it. An operator agent briefed with `docs/12-operator-guide.md` alone and the owner's request (the three projects with their tiers) redoes the owner's three cards by the local path, builds, pushes locally and runs a targeted eval. Then, required before any production push (task 28a follow-up), the full built-in eval set runs once on `system-v2`. Then, with the owner's explicit approval, `push --target fly:<app>` ships the new cards, `system-v2` and the task 28c fix to production.
## Governing documents
- `docs/12-operator-guide.md` (the operator's only briefing)
- `docs/07-maintainer-cli.md` §2.5 to §2.7, §2.9, §2.10, §3.7, §3.9, §3.11
- `docs/04-snapshot-and-manifest.md` §6.4, §6.7, §9
- `docs/06-security-and-abuse.md` §12 (the built-in set)
- `docs/decisions/D21-card-writers-api-or-local-agent.md`, D8
- `AGENTS.md` rules 8, 13; "How to make a change" step 6
- `00-spec-feedback.md` S95 (k), S97 (d); tasks 28 (production runbook), 28a (Follow-ups), 28c
## Scope
### In
- The operator run, on the owner workspace (`$BACKLOG_OWNER_WORKSPACE`): a fresh agent session whose briefing is `docs/12` and the owner's request: `checkout-surge` public, `repos-backup` private, `hg-poc` summary-only, with their sources as in `askfolio.yaml`. It runs `card prepare --all`, writes the three cards (one sub-agent per card), iterates `card check --json` until each passes, stops where the guide says (tiers already given by the owner; any scan finding; the review of the previews), then `build --cards local`, `push --target local:<dir>`, the local stack and a targeted eval. The supervising agent answers the stop points within the owner's standing instructions and records each one; anything outside them waits for the owner.
- Checks of the result: three cards with the local provenance line and `cardSource: "local"`; `projects/hg-poc/` holding only `CARD.md` and `meta.json`, and none of its long source lines in the snapshot, the local target or the owner image (rule 8); the card diffs against the `@1` cards, reviewed.
- Every place the operator had to look beyond `docs/12`, or got wrong because of it: fixed in `docs/12` in this task when small, else a follow-up task.
- The targeted eval: a cases file outside the repository with a few card-content cases per project (stack, role, architecture, a refusal on the private one, the "no further detail" answer on the `summary-only` one).
- The full built-in eval set once, on the local stack, with `system-v2` (28a follow-up, D8, `AGENTS.md` step 6 for the `@2` prompts, S95 (k)); a failing case is rerun alone once to separate a flake from a regression; regressions block the production push.
- The owner's explicit approval, asked with the eval results, the card diffs and the plan of `push --target fly:<app> --dry-run`; then `CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" askfolio push --target fly:$BACKLOG_FLY_APP`, the health check (`snapshot.version`, `state: ok`), and one chat turn in one project scope.
### Out (explicitly deferred to which task)
- The portfolio integration and browser checks: 28b (blocked). The load timeouts: 28e.
## Deliverables
- The owner workspace's new cards and snapshot (not committed), fixes to `docs/12` if any, execution notes with the operator transcript summary, the stop points, the eval scorecards and their cost, the approval, the push output and the health result.
## Acceptance criteria
1. The three cards are written by the local path with no `ASKFOLIO_LLM_*` card call, pass `card check`, and the build exits 0 with `card ✔ local` for each.
2. Rule 8 holds for `hg-poc` in the snapshot, the local target and the owner image.
3. The targeted eval and the full built-in eval on `system-v2` reach `--min-score` (default 0.9), or each failure is recorded as a pre-existing residual risk accepted by the owner.
4. The production push happens only after the owner's explicit approval in chat; health reports the new snapshot version and `state: ok`.
## Verification
```bash
node packages/cli/dist/bin.js card check --all --json --workspace "$BACKLOG_OWNER_WORKSPACE"                   # on the host
unset ASKFOLIO_LLM_API_KEY; node packages/cli/dist/bin.js build --cards local --workspace "$BACKLOG_OWNER_WORKSPACE"   # on the host
node packages/cli/dist/bin.js push --target "local:$PWD/snapshot" --workspace "$BACKLOG_OWNER_WORKSPACE"          # on the host
node packages/cli/dist/bin.js eval --cases <targeted file> --service-url http://localhost:8787 --workspace "$BACKLOG_OWNER_WORKSPACE"   # on the host
node packages/cli/dist/bin.js eval --service-url http://localhost:8787 --workspace "$BACKLOG_OWNER_WORKSPACE"     # on the host, full built-in set
# Only after the owner's explicit approval:
CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --workspace "$BACKLOG_OWNER_WORKSPACE"   # on the host
```
## Notes for the implementer
- Frugality: no card call through the API (the cards are written locally). One targeted eval run and one full built-in run; rerun only a failing case, once. In production, one health request and one chat turn. Record the provider's usage before and after each run (R1 for the agent and grader, R2 for the judge).
- The owner image must be built from the generic image of the CLI's version (`docs/07` §2.6 step 1), which carries `system-v2` and the 28c fix.
## Execution notes
