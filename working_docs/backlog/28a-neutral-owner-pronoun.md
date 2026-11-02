# 28a — A neutral pronoun for the owner
**Status:** todo
**Depends on:** 28
**Human required:** no
**Size:** S
## Goal
The agent never guesses the owner's gender. `system-v1` has no rule about the owner's pronoun; in task 27e's chat check the model referred to the owner as "he", which the profile does not state. After this task the system prompt `system-v2` tells the agent to refer to the owner by name or with they/them unless the profile states pronouns, an eval case checks it, and a targeted eval run shows the change caused no regression on the cases it could affect.
## Governing documents
- `docs/05-agent-runtime.md` §1.1 (segment 1, `system.md`, its version and Grounding section)
- `docs/07-maintainer-cli.md` §2.7 (`askfolio eval`, `--cases`), §3.9 (run the evaluation)
- `docs/06-security-and-abuse.md` §12 (the eval set)
- `docs/decisions/D08-on-demand-evaluation.md`, `D16-languages.md`
- `AGENTS.md` "How to make a change" step 6 (a changed system prompt bumps its version and runs `askfolio eval`)
- Task 27e (the observation), task 26 (eval command and built-in cases)
## Scope
### In
- `packages/service/prompts/system.md`: version `system-v2`; one line under Grounding: "Refer to the owner by name or with they/them unless the profile states pronouns." Segment 1 stays byte-identical across requests (`AGENTS.md` rule 10).
- `docs/05` §1.1 updated with the new line and version; the version constant and the tests that name `system-v1` updated.
- One built-in eval case in `packages/cli/eval/cases.yaml` for it (scope `profile`, a question that invites a pronoun, checks that no gendered third-person pronoun is used when the profile states none).
- A targeted eval run, frugal: the new case plus the cases the prompt change could affect (for example the profile and `all` scope cases), through `--cases` with a file outside the repository; not the full set unless the docs require it, and then record why.
### Out (explicitly deferred to which task)
- Stating pronouns in the profile: the owner, when refining it (`acceptance/manual-acceptance.md` §2).
- Any other prompt change: none.
## Deliverables
- `packages/service/prompts/system.md` (`system-v2`), the version constant, updated tests, `docs/05` §1.1, one case in `packages/cli/eval/cases.yaml`, execution notes with the eval result and its cost.
## Acceptance criteria
1. The served system prompt is `system-v2` with the Grounding line; the question log records `system-v2`.
2. The new eval case passes on the targeted run, and the other cases of that run pass as before (or their failures are pre-existing residual risks, recorded).
3. Baseline lint, typecheck, test and build pass.
## Verification
```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build                 # container
# Host, local compose stack (R1, R2, R3 test keys, memory store), one targeted run:
node packages/cli/dist/bin.js eval --cases <file with the selected cases> --service-url http://localhost:8787
docker compose -f deploy/docker-compose.yml down
```
## Execution notes
