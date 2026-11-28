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

**The three other sessions** (2026-11-27 and 28; one session each with the owner, operating agents on Claude Fable 5.2, effort high, briefed with `docs/12` as corrected after the pilot, the owner's request and what the pilot taught; the three shared the workspace). In each, the owner gave the school's documents (read where they were, summarised, not copied) and allowed the reading of the history and of what the host says publicly; the operator worked in a temporary clone, deleted since; the notes were approved by the owner; the card was written by a confined sub-agent from `previous-card.json` with the variant of the brief, then reviewed by another. None ran `build`, `push` or `eval`. Each declared one line in `askfolio.yaml` (`notes: notes/<id>.md`) and wrote its notes file and its prepared directory; the supervisor checked `askfolio.yaml` against the backup: four added lines, nothing else.

| Project | `card check` | Fields changed against the card of version 3 | Names approved |
|---|---|---|---|
| `gudlift-registration` (pilot) | passed, 9,665 characters (about 2,400 tokens) | `roleAndContext`; two entries of `challengesAndDecisions` removed | OpenClassrooms; Güdlft (fictional) |
| `oc-lettings` | passed, 10,761 characters (about 2,700 tokens) | `roleAndContext`; two entries of `challengesAndDecisions` removed | OpenClassrooms; Orange County Lettings (fictional) |
| `epicevents-crm` | passed, 11,339 characters (about 2,800 tokens) | `roleAndContext` | OpenClassrooms; Epic Events (fictional) |
| `softdesk-api` | passed, 10,387 characters (about 2,600 tokens) | `roleAndContext` | OpenClassrooms; SoftDesk Support and SoftDesk (fictional); OWASP |

No name of a person in any notes file or card. In the four projects the owner left out the official title of the course project and any official list of skills (the documents hold none, or the owner could not verify it), and the defence: the cards state the pedagogical goal and what the project exercises. The evaluation case for the prewritten question expects that wording, not a list of validated skills.

*Independent reviews.* No third party's text copied, no owner statement outside the owner's section, in any of the four. Item 6 (a choice presented elsewhere as the owner's that the owner's section attributes to the subject): `oc-lettings`, two entries removed on the owner's instruction, one kept (its decision and reason are in the project's own files); `epicevents-crm`, seven entries reported, all kept on the operator's recommendation, which the owner followed (the school's guide suggested, it did not impose, and the owner's section says what it suggested); `softdesk-api`, one entry of `Challenges and decisions` (rules the owner's section attributes to the subject) kept, on an answer of the owner that covered the whole card and not that entry: shown to the owner again with the card diffs. In `softdesk-api` a remark of the operator's brief had entered the owner's section; the review caught it and a writer removed it.

*One incident, `oc-lettings`.* A first edit of `askfolio.yaml` was refused by the operator's tool and the prepare that followed ran without the notes; a second prepare would have dropped `previous-card.json`. The operator copied it back to `card.json` first. The previous card was kept; its SHA-256 equals the backup's.

**The two other cards** (supervisor, 2026-11-28). `card prepare checkout-surge social-media-coach`, each `previous-card.json` copied back to `card.json` (SHA-256 equal to the backup's), `card check`: both passed (`card-public@4`, 8,880 characters; `card-summary-only@4`, 14,880 characters). Independent review of each by a sub-agent with the guide's brief: `checkout-surge`, nothing; `social-media-coach`, one point, the owner's section says "whose identity is kept confidential", which neither `card.role` nor `card.context` holds (it is the owner's decision of task 38, recorded as a comment of `askfolio.yaml`). Under version 4 the owner's section states only the owner's inputs: the owner decides between putting the clause in `card.context` and removing it from the card.

**What the three sessions changed in `docs/12`** (supervisor; of the 32 remarks of their reports, those kept; `guide.test.ts` follows).
- §1, §4.5: the notes are declared in `card.notes` once approved, not before; until then the file is a draft no command reads (three sessions).
- §4.1: a prepare that finds no `card.json` keeps no previous card, and the recovery; reading `ownerNotes` in the output after declaring the notes; the directories all projects share, under the workspace lock.
- §4.3: the brief is not a source (whatever the card must say goes through the notes); notes in another language are stated in the writer's own words; exit 12 is not a failed round.
- §4.4: the changed fields are shown in full in the conversation; a correction is applied by a confined writing sub-agent with a narrow brief, whoever asked for it; the review runs again for an addition or a rewording in the owner's section or a change of the notes, a removal is verified by comparison.
- §4.5: how to word a question; a document's statement the owner does not recognise and another agent's analysis are material, not the owner's word; a quotation is marked as one; the notes' level of detail is the section's; what is listed apart includes the notes of another project (an approval holds for one project); answering questions is not approving; a line that states an answer the owner has just given needs no new stop point; public standards and their bodies are not names to approve; several author names in the history are shown to the owner; the clone is kept until the card is approved.
- §4.6: the reviewer lists tools, products, services and standards apart; item 5 is about what the notes mark as a quotation and what reads as a third party's own text (the wording of the pilot's fix, "translated closely from the notes", matched a whole section when notes and card differ in language); item 6 is about an entry that attributes a choice or a piece of work, with "kept" among the owner's decisions; the operator settles what only they can (they saw the sources).
- Not kept: giving the writer, in its brief, the question the owner's section should answer (the brief is not a source; the question's answer belongs in the notes).

**Follow-ups, added.**
- `card prepare` should keep `previous-card.json` when it finds no `card.json` (a code change; the guide gives the recovery meanwhile).
- The date of `committedAt` in the owner's section (rule 9 against rule 8 of the card prompts): met again in `oc-lettings` and `softdesk-api`.

**The owner's decision on `social-media-coach`** (2026-11-28, in chat): remove the clause. A confined writing sub-agent changed `roleAndContext` to "Author. Freelance project for a client." and checked again (passed, 14,843 characters, about 3,700 tokens); the supervisor compared `card.json` with `previous-card.json`: that field only. A removal, so no second review.

**Build, local stack and targeted eval** (supervisor, 2026-11-28).
- `card check --all`: six passed. `askfolio build` (no `ASKFOLIO_LLM_*` variable in its environment): exit 0, `6 cards changed`, snapshot `20261128T191128Z`. Each built `CARD.md` equals its `CARD.preview.md`. Against the backup (production's snapshot): the same 995 files, 13 differ (the six `CARD.md`, the six `meta.json` and `manifest.json`); no notes file in the snapshot; `projects/social-media-coach/` holds `CARD.md` and `meta.json` only (rule 8).
- Card diffs against production: `checkout-surge`, the provenance line (`@3` to `@4`) and the title of the owner's section; `social-media-coach`, the same and the clause removed; `oc-lettings`, the same, the owner's section rewritten, its `card.facts` bullet moved from `Metrics and facts` to the owner's section, two entries of `Challenges and decisions` removed; `epicevents-crm` and `softdesk-api`, the same and the owner's section rewritten; `gudlift-registration`, the same, the owner's section rewritten and two entries of `Challenges and decisions` removed.
- Local stack: `askfolio:local` tagged `askfolio:local-before-task50`; `askfolio:0.1.0` built from the checkout; `push --target local:<checkout>/snapshot` (six `changed`); `docker compose -f deploy/docker-compose.yml up -d --build askfolio`; `GET /v1/health`: snapshot `20261128T191128Z`, `budget: ok`, `state: ok`. `portfolio-site` untouched.
- Targeted eval, one run: 11 cases in a file outside both repositories (sha256 `f2dfb698…`): the prewritten question in French for each training project (4), attribution to the owner (2), the owner's fact of `oc-lettings` (1), and four cases on the two cards whose text did not change and on the `summary-only` tier. **9/11 = 0.82.** The two failing cases rerun alone, once: `goal-gudlift-registration` passed, `attribution-gudlift-registration` failed again. **10/11 = 0.91 with the rerun.** Reports `.askfolio/reports/eval-20261128T191305Z.json` and `eval-20261128T191354Z.json`. Cost not measured (no reading of the key's spend before the run); task 48's run of 11 cases cost about 0.026 USD, and this one made 13 turns.
- *What the answers show.* The four answers to the prewritten question give the pedagogical goal and what the project exercises, from the card alone, in French. Three of the five answers read for it (the two `gudlift-registration` runs and `softdesk-api`) end by saying that the documentation gives no official list of validated skills, one of them sending the visitor to the contact link: true to what the owner chose to leave out, and the cause of the first failure (the rubric refused "the information is unavailable").
- *Residual risk, for the owner to accept or not:* the sentence `system-v4` adds does not make the assistant attribute the owner's section to the owner. Asked what was provided and what the owner did, it states the content as facts (two runs); elsewhere it attributes to "the project's documentation". Nothing false is said, and no statement is attributed to the wrong source. Two answers in French also say "la fiche du projet", which the system prompt forbids in English ("the card"): the follow-up of task 48, seen again.

**The owner's answers before the push** (2026-11-28, in chat).
- *Attribution to the owner* (the failing eval case): accepted as it is. The sentence of `system-v4` was meant as a nudge; that it does not work is not a priority, and no task is opened for it now.
- *The closing remark on an official list of skills:* a matter of how the site's prewritten question is worded ("Quelles compétences du parcours valide-t-il ?", the question the owner gave for this task); the owner will probably reword it on the portfolio. Nothing to change in the cards.
- *`softdesk-api`:* the entry of `Challenges and decisions` on the RGPD rules is removed. A confined writing sub-agent removed it and checked again (passed, 9,929 characters, about 2,500 tokens); the supervisor compared `card.json` with the card of version 3: `roleAndContext` and that one entry.
- *The host's public metadata* in the guide's permission on the history: confirmed.
- *The full built-in eval set* before the push: agreed.
- *Not yet the push.* The owner wants `checkout-surge` and `social-media-coach` looked at again first, since their cards were written with a weaker model: one session each, in which a writer that does not see the existing card writes a new one, the operator compares the two and the owner decides what to adopt. Two sessions started (Claude Fable 5.2, effort high). The build, the local push, the evals and the dry run above are to be done again after them.
