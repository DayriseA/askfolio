# 50 — The owner's training-project cards with their context, evaluation and production push
**Status:** in-progress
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
**Before the sessions** (supervisor, 2026-11-27). The work continues on the branch of task 49, `backlog/49-owner-context-in-cards`, which the owner merges into `dev` after this task. Backup of the workspace beside it, `askfolio-owner.backup-task50/`: `askfolio.yaml`, `lock.json`, `push-state.json`, the snapshot, the reports, the prepared cards without `files/`, and `reference-sha256.txt`. With the CLI of task 49, `card check --all` reports the six cards `card_stale` (`prepare.json cannot be read by this version of the CLI`), as expected.

**Pilot: `gudlift-registration`** (one session with the owner, an operating agent on Claude Fable 5.2, effort high, briefed with `docs/12` and the owner's request; 2026-11-27).
- *What the owner gave:* the assignment (a specification and a development guide, read where it was, summarised, not copied), their description of the project on an earlier portfolio, and the permission to read the repository's history. The operator compared the starting branch with the owner's branch in a temporary clone, deleted since.
- *Left out on the owner's decision:* the official title of the course project and its official list of skills (the operator's recollection, which the owner chose not to confirm), whether the school listed the defects, and the defence. The card states the pedagogical goal and what the project exercises, not an official list: the evaluation case for the prewritten question must expect that.
- *Names approved by the owner:* OpenClassrooms; Güdlft (the fictional company of the assignment). No name of a person in the notes or in the card.
- *Card:* written by a confined sub-agent from `previous-card.json`; only `roleAndContext` and `challengesAndDecisions` differ from the card of version 3. `card check`: passed, `card-public@4`, 9,665 characters (about 2,400 tokens), no error, no warning.
- *Independent review* (before the last correction): names, the two above; three nuances of wording in the owner's section, kept; no owner fact (`card.facts` is empty); nothing in another section whose only source is the notes (three overlaps it could not verify were already in the card written without notes); no third party's text copied. Outside its list, a contradiction: `Challenges and decisions` presented the choice of Flask and of JSON files as decisions of the project, which the owner's section attributes to the starting point. The owner had the two entries removed; the operator checked by comparison that nothing else moved and did not run the review again.
- *Workspace files changed:* one line of `askfolio.yaml` (`notes: notes/gudlift-registration.md` in the project's entry), `notes/gudlift-registration.md`, `.askfolio/cards/gudlift-registration/`, and what `card prepare` writes for the project under `.askfolio/reports/` and `.askfolio/cache/`. No build, push or eval. The supervisor checked it against the backup: only `askfolio.yaml` and that project's `card.json` differ.
- *Observed:* `gitleaks` and `trufflehog` are not installed on the machine; only the built-in scan ran.

**What the pilot changed in `docs/12`** (supervisor, before the three other sessions; `guide.test.ts` follows).
- §4.1: what a prepare writes besides the prepared directory (the project's clone, its reports, a pin under the workspace lock), for sessions that share a workspace.
- §4.2, §4.3: a variant of the writer's brief for a card the owner approved when only the owner's context changes (start from `previous-card.json`, keep every other field word for word, report each changed field), and the operator's comparison afterwards.
- §4.4: the `stale` row covers a prepared directory of another version of the CLI; a correction after the owner's review is applied by the writer, and the independent review runs again only when the owner's section or the notes change.
- §4.5: "Collecting the context" (material first, then only the open questions; "I do not remember" leaves the point out; what the operator believes it knows is not a source); what is listed apart at the approval of the notes (history, profile, the operator's conclusions); adding the approved names is not a change to approve again; which names are listed (a fictional company yes, tools and products no, commit authors only on the owner's request); the figures of the owner's section are not covered by the number check; the permission on the history extends to what the repository's host states publicly (a fork, and of what), under the same rule of confirmation.
- §4.6: item 5 also covers a close translation; a new item 6, what another section presents as the owner's choice or work that the owner's section attributes to someone else; how the operator settles items 4 and 6.

**Follow-ups so far.**
- Card prompts: rule 9 forbids repeating the date of `committedAt`, and a period the owner states may end on that day; the writer kept it under rule 8 and the check said nothing. One sentence in the prompts would settle it (a prompt change, so a new version: not in this task).
- The extension of the history permission to the host's public metadata reads D24 broadly ("the history of a project's source repository"); the owner confirms or narrows it.
