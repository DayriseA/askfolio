# 55 — The owner's actions outside this repository
**Status:** todo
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
