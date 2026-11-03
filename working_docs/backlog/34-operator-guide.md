# 34 — Operator guide, `AGENTS.md` pointer and `askfolio guide`
**Status:** todo
**Depends on:** 32, 33
**Human required:** no
**Size:** M
## Goal
An agent opened in the Askfolio repository and asked to operate it for an owner ("here are the GitHub links of these projects, with their tiers; prepare the cards, validate them, build the snapshot, then deploy to production") knows what to do, which commands to run, and where to stop and ask. `docs/12-operator-guide.md` gives the whole path; the top of `AGENTS.md` points to it; `askfolio guide` prints it for those without a clone.
## Governing documents
- `docs/07-maintainer-cli.md` (every command; §2.1, §2.9 to §2.11, §3), `docs/04-snapshot-and-manifest.md` §6.7 (the agent's contract, privacy), `docs/06-security-and-abuse.md` §10 and §12, `docs/10-configuration-reference.md`
- `docs/02-architecture.md` §13 (a new row, covered by D21)
- `docs/decisions/D21-card-writers-api-or-local-agent.md`
- `AGENTS.md`, `CLAUDE.md`
- `00-spec-feedback.md` S97 (all), S95 (m)
## Scope
### In
- `docs/12-operator-guide.md`, for an agent or an owner operating Askfolio, neutral and current:
  - the owner workspace, separate from the repository and named by `--workspace`; what lives where; what is never committed;
  - adding projects and choosing tiers (the tier is the owner's call);
  - cards on either writer: `card prepare`, writing `card.json` (one sub-agent per card as an option, each confined to its prepared directory), `card check --json` and the iteration loop, the owner's review of `CARD.preview.md`, `build --cards local`; the API writer and its variables;
  - build, local push, the local stack, eval (targeted cases, the full built-in set), deployment (`push --target fly:<app>`);
  - every command with its `--json` document and exit codes, by reference to `docs/07` sections, plus the table of exit codes and what to do for each;
  - the stop points of S97 (d), and what stays human at the first production setup: accounts, browser logins, the Turnstile widget;
  - the privacy note of `docs/04` §6.7, stated neutrally: with a local agent, private and `summary-only` code goes to that agent's provider, as it goes to the API provider on the default path; the terms of the owner's subscription are the owner's business;
  - frugality with paid calls: targeted runs, and rerun only the failing case.
- `AGENTS.md`: one line at the top: "If the task is to operate Askfolio for an owner (cards, snapshot, deployment) rather than to change its code, read `docs/12-operator-guide.md`." Its layout block and document list name `docs/12`.
- `docs/02` §13: the row of `12-operator-guide.md`; `docs/11` §1.7 unchanged (V1), the V1.1 item of §2 checked when done.
- `askfolio guide` (`docs/07` §2.11): the guide embedded in the npm package at build time, printed byte for byte, no workspace, no variable, no file written; a test that the embedded copy equals `docs/12`; `guide` in `CLI_COMMANDS`.
- A cold read: a fresh agent given only `docs/12` answers a fixed checklist (the commands of each step, the stop points, what to do on exits 5, 6 and 10, how to run one sub-agent per card); gaps are fixed in the guide and the result is recorded.
### Out (explicitly deferred to which task)
- Operating the owner's real workspace with the guide: 35.
## Deliverables
- `docs/12-operator-guide.md`, `AGENTS.md`, `docs/02` §13 row, the `guide` command and its test, execution notes with the cold-read result.
## Acceptance criteria
1. `askfolio guide` prints `docs/12-operator-guide.md` byte for byte, in the container and on the Windows host; it needs no workspace and writes nothing.
2. The cold-read checklist is answered fully from `docs/12` alone.
3. Lint, typecheck, test and build pass; no raw control byte in the edited files.
## Verification
```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build                                  # container
node packages/cli/dist/bin.js guide | cmp - docs/12-operator-guide.md && echo same      # container
pnpm install --frozen-lockfile && pnpm build && node packages/cli/dist/bin.js guide | cmp - docs/12-operator-guide.md && echo same   # on the host
```
## Notes for the implementer
- Frugality: no paid model call. The cold read is an agent session, not an `ASKFOLIO_LLM_*` call.
## Execution notes
