# 50 — The owner's training-project cards with their context, evaluation and production push
**Status:** todo
**Depends on:** 49
**Human required:** yes (the owner gives the context of each project in conversation, approves the notes, the names and the cards, and the production push)
**Size:** L
## Goal
The cards of the owner's four training projects (`gudlift-registration`, `oc-lettings`, `epicevents-crm`, `softdesk-api`) answer the portfolio's prewritten question, "What was the goal of this training project? Which skills of the course does it validate?", from what the owner states, marked as theirs. The two other cards (`checkout-surge`, `social-media-coach`) pass under prompt version 4 with their text unchanged unless the owner wants more. Production gets the result on the owner's approval.

The run is also the acceptance of task 49: each session is briefed with `docs/12-operator-guide.md` and the owner's request, and whatever the guide gets wrong or leaves out is fixed.
## Governing documents
- `docs/12-operator-guide.md` (each session's briefing)
- `docs/decisions/D24-owner-context-in-a-card.md`, D8
- `docs/04-snapshot-and-manifest.md` §6; `docs/07-maintainer-cli.md` §2.5 to §2.7, §2.9, §2.10
- `AGENTS.md` rules 5, 8, 13; "How to make a change" step 6
- Tasks 48 (the same workspace, its backup routine and its production runbook) and 49; `00-spec-feedback.md` S101
## Scope
### In
- **Pilot: `gudlift-registration`.** One session with the owner (the owner asked for Claude Fable 5.2, effort high): the owner says what they remember and gives what they have; the agent drafts the notes, lists the names of people and organisations for approval, gets the notes approved, prepares, has a confined sub-agent write the card, runs the check loop and the independent review, and shows the owner the preview with the reviewer's report. What the pilot teaches goes into `docs/12` before the three other sessions start.
- **Then `oc-lettings`, `epicevents-crm`, `softdesk-api`**, one session each, the same way. The sessions share one workspace: each edits only its project's entry of `askfolio.yaml` and its own notes file and prepared directory, and none runs `build` or `push`.
- **The two other cards**: prepared again, the card of version 3 put back, checked, reviewed; an edit only where version 4 requires one, listed for the owner.
- **Then, by the supervising agent**: a backup of the workspace as in task 48; `build`; the card diffs against production for the owner; `push --target local:<dir>` and the local stack; one targeted eval, with the prewritten question for each training project and a case that checks the answer attributes the owner's statements to the owner (`AGENTS.md` step 6 for `system-v4` and the card prompts at version 4; a failing case rerun alone once); `push --target fly:<app> --dry-run`; the owner's explicit approval; the push; the health check.
### Out (explicitly deferred to which task)
- Code or specification changes beyond fixes to `docs/12` that the sessions call for: a follow-up task.
- The chat turn against production: when the portfolio is published with the assistant (task 48's follow-up).
## Deliverables
- The owner workspace's notes, cards and snapshot (not committed), fixes to `docs/12`, execution notes with each session's summary, the names approved, the reviewers' reports, the card diffs, the eval scorecard and its cost, the approval, the push output and the health result.
## Acceptance criteria
1. Each training project's card states, in the owner's section, the goal of the project and what it validated, from notes the owner approved; no other section states what only the owner knows.
2. Every name of a person or an organisation in the six cards was approved by the owner, and the list is recorded.
3. Every card passes `card check` and its independent review; `askfolio build` exits 0; rule 8 holds for `social-media-coach`.
4. The targeted eval reaches `--min-score` (default 0.9), or each failure is recorded as a residual risk the owner accepts.
5. The production push happens only after the owner's explicit approval in chat; health reports the new snapshot version and `state: ok`.
## Verification
```bash
node packages/cli/dist/bin.js card check --all --json --workspace "$BACKLOG_OWNER_WORKSPACE"                   # on the host
node packages/cli/dist/bin.js build --workspace "$BACKLOG_OWNER_WORKSPACE"                                      # on the host
node packages/cli/dist/bin.js push --target "local:$PWD/snapshot" --workspace "$BACKLOG_OWNER_WORKSPACE"          # on the host
node packages/cli/dist/bin.js eval --cases <targeted file> --service-url http://localhost:8787 --workspace "$BACKLOG_OWNER_WORKSPACE"   # on the host
# Only after the owner's explicit approval:
CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --workspace "$BACKLOG_OWNER_WORKSPACE"   # on the host
```
## Notes for the implementer
- **Frugality.** No model call writes a card. One targeted eval run; rerun only a failing case, once. In production, one health request.
- **The owner's material stays the owner's.** Documents and images the owner gives are read where they are; none is copied into the workspace's `.askfolio/`, the repository or a report. A school's or a client's text is summarised, not copied, unless the owner asks for a quotation.
- **The workspace is not a git repository.** Back it up before the build, as task 48 did, in a new directory beside it.
- The owner image must be built from the generic image of the CLI's version (`docs/07` §2.6 step 1): the service of task 49 carries `system-v4`.
## Execution notes
