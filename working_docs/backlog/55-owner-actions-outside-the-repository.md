# 55 — The owner's actions outside this repository
**Status:** done
**Depends on:** 50
**Human required:** yes (every item is the owner's to do; an agent can only record the result)
**Size:** S
## Goal
What tasks 48 and 50 left to the owner, in one place, so that an open row of the backlog stands for it. None of it is work in this repository.
## Governing documents
- Tasks 48 and 50, execution notes
- `docs/12-operator-guide.md` §8 (production), `docs/13-integration-guide.md`
## Scope
### In
- **Reword the prewritten question of the portfolio** for the training projects. As the owner gave it for task 50: "Quel était le but de ce projet de formation ? Quelles compétences du parcours valide-t-il ?". The cards state the pedagogical goal and what each project exercises, not an official list of validated skills (the owner's choice in the four sessions), so "valide" makes the assistant add that no official list is documented, and once send the visitor to the contact link. A wording such as "Quelles compétences fait-il travailler ?" matches what the cards hold. The question lives in the portfolio's own repository, which the agents of this backlog did not read: check its exact wording there.
- **One chat turn against production**, once the portfolio is published with the assistant (task 48). Production accepts only the portfolio's origin and a real Turnstile token, so no agent can do it. Ask one question about a project and one about a training project's goal.
- **Optional: install `gitleaks` and `trufflehog`** on the machine that builds the snapshot. Task 50's reports say neither is installed, so only the built-in scan ran (`scan.tools` is `auto`, which accepts their absence).
### Out (explicitly deferred to which task)
- Anything in this repository.
## Deliverables
- Execution notes: what was done and when, the wording chosen for the question, what the production turn answered.
## Acceptance criteria
1. The portfolio's prewritten question no longer asks for validated skills, or the owner decided to keep it and says why.
2. A production chat turn answered from the snapshot in production, or the portfolio is not yet published and the item stays open.
## Verification
```bash
curl -s https://redacted-fly-app.fly.dev/v1/health   # version, snapshot, state: ok
```
## Notes for the implementer
- Nothing to implement. An agent that opens this task asks the owner which items are done and records them.
## Execution notes
**2026-11-29, recorded by the supervising agent from what the owner said in chat.** The task stays open for its last item; it is not blocked, and nothing else waits on it.

| Item | State |
|---|---|
| The prewritten question of the portfolio | Done: the owner reworded it in the portfolio's repository (the new wording was not given here) |
| One chat turn against production | Done on 2026-12-08 at the latest: see the note of that day below |
| Scanners on the machine that builds the snapshot | Done for `gitleaks`; `trufflehog` not installed, the owner's decision |

**Scanners.** The owner's decision: `gitleaks` only. It is light, runs entirely on the machine and knows many more key formats than the built-in scan, which is most of the gain; `trufflehog` on top would add little at this scale and is heavier. The agent agrees, and adds that what `trufflehog` brings beyond patterns is the verification of a credential against its provider, a network call this workspace has no use for.
- Installed: `gitleaks` 8.30.1 (the release of 2026-03-21, `linux_x64`, SHA-256 checked against the release's checksum file), at `~/.local/bin/gitleaks`, no system package.
- What it changes: with `scan.tools.gitleaks: auto`, it runs whenever a project's files stage, a card, the notes or the profile are scanned. A directory the build keeps is not scanned again, so the snapshot in production was built without it.
- A read-only preview with the CLI's own options (`--redact`, reports outside the workspace, since removed) on the filtered files of the six projects, the notes, the profile and the snapshot: **one finding**, `gitleaks:generic-api-key` in `epicevents-crm`, `tests/unit_tests/test_database.py` line 24: a value of the mocked environment of a unit test, next to `test_user` and `test_pwd`, in a test that mocks the decryption. `askfolio card prepare epicevents-crm` confirms it (`secrets_found`, the prepared directory and its card untouched, the report in `.askfolio/reports/epicevents-crm.secrets.json`) and prints the allow entry, fingerprint `d2f9e1a86c9a98a2`.
- Until the owner accepts that entry in `scan.allow`, or the file is excluded, the next build that runs the files stage of `epicevents-crm` (a new commit, `--force`, a change of its filters) fails for that project and keeps its previous directory. Nothing else is affected.
- Decided by the owner the same day and applied to `askfolio.yaml` (two lines, nothing else): the allow entry for that finding, which the owner confirms is a test value; and `scan.tools: { gitleaks: auto, trufflehog: off }`. The agent had proposed `gitleaks: required`, so that a machine without it fails the build instead of scanning less without a sign; the owner prefers `auto`.
- Checked: `askfolio card prepare epicevents-crm` now passes with `gitleaks` (`scanners: gitleaks ran, trufflehog off`, 72 findings allowed, none left); its card was put back unchanged (SHA-256 equal) and `card check --all` passes for the six. `askfolio build` then reused the six projects (`0 cards changed`) and recorded the new configuration; only `builtAt` of `manifest.json` moved, so the workspace's snapshot is `20261129T200801Z` with the content production serves as `20261129T190958Z`. No push is needed for it; the next push carries it.
- Not done, and not needed now: the directories the build keeps were scanned without `gitleaks` and `lock.json` says so (`not-installed`); each is scanned with it the next time its files stage runs. The preview above found nothing else in them.

**2026-12-08, recorded by the supervising agent from what the owner said in chat.** The last item is done, and the task is closed. The portfolio is published with the assistant, built on the headless client. The owner asked two questions on it, against production, and both were answered: "it works". The owner did not give the questions or the answers and judged the details unnecessary, so the deliverable "what the production turn answered" is recorded as that. The verification command, run that day before the push of 0.2.1: `GET https://redacted-fly-app.fly.dev/v1/health` answered version 0.2.0, snapshot `20261129T200801Z`, `budget: "ok"`, `state: "ok"`.
