# 02b — Architecture revision: owner image, stateless machine, Convex state (D20-D23)
**Status:** in-progress
**Depends on:** 02a
**Human required:** yes, for the decisions: the owner took decisions D20-D23 during task 02 and arbitrates the open questions of this revision; the editing itself is done by agents.
**Size:** L
## Goal
The specification and the V1 backlog describe one coherent architecture after the owner's decisions of 2026-10-21 (`working_docs/architecture-revision/brief.md`): the snapshot ships inside an owner image built on the owner's machine (D20), production runs one stateless Fly machine without volume, placed with the region expression `cdg,eu` (D21), the state lives in Convex (EU, `aws-eu-west-1`) behind a `StateStore` interface in the new package `@askfolio/state` with a non-negotiable rule for function security (D22, rule 17), and a degraded in-memory mode keeps the service answering without lifting any cost ceiling (D23). After this task, tasks 03 to 22 implement the revised specification, and the readiness checklist asks the owner for exactly the resources it needs.
## Governing documents
- `working_docs/architecture-revision/brief.md` (owner decisions, process rules of the revision)
- `docs/decisions/README.md`, `D20-snapshot-shipped-in-owner-image.md`, `D21-stateless-fly-machine-without-volume.md`, `D22-convex-state-store.md`, `D23-degraded-mode-without-state-store.md`, and the records they supersede or amend (D3, D7, D13, D14, D17, D18)
- `AGENTS.md`, `docs/02-architecture.md` and every document changed by phase A (`git show d841260 --stat`)
- This backlog: `README.md`, every task file, `00-spec-feedback.md`, `readiness/`
## Scope
### In
- **Phase A, specification** (commit `d841260`): decision records D20-D23 and the index; superseded and amended records marked; `docs/01`-`docs/11`, `AGENTS.md` (rule 17, layout, dependency direction, State store and Tests bullets), `deploy/.env.example`, `deploy/docker-compose.yml` and `deploy/fly.toml.example` aligned; every detail the brief left open marked "Decision (this document):". Reviewed independently; all findings fixed.
- **Phase B, backlog** (this commit): task files 03-22 and 19a aligned with the revised specification, with tasks re-cut (new 04a, 04b, 10a, 12a; 10 renamed); task 02 and the readiness checklist and script (R4 without volume, new R8 Convex resource with a zero-dependency read-only check); `00-spec-feedback.md` items made obsolete or changed by D20-D23 annotated, new open questions added; README sequence and resources tables; minimal repository hygiene (`/snapshot/` ignored). `docs/` is not changed in phase B: specification defects found are reported, not fixed.
### Out (explicitly deferred to which task)
- Creating `packages/state`, the Convex functions and every code change: tasks 04a onward.
- Owner actions of the readiness checklist (Fly app without volume, Convex project and keys): task 02, still blocked on the owner.
## Deliverables
- Phase A: the commit `d841260` (decision records, revised `docs/`, `AGENTS.md`, `deploy/` examples, the brief).
- Phase B: updated `working_docs/backlog/` (task files, new task files `04a-state-package-memory-store.md`, `04b-convex-backend.md`, `10a-cli-log-export.md`, `12a-degraded-mode.md`, renamed `10-cli-push-owner-image.md`, this file), `readiness/checklist.md`, `readiness/check.mjs`, `00-spec-feedback.md`, `README.md`; `.gitignore` (`/snapshot/`).
## Acceptance criteria
1. Every decision of the brief is recorded in D20-D23, and no document under `docs/` contradicts them (phase A review).
2. No task file 03-22 or 19a still asks for a volume, SQLite or `better-sqlite3`, `ASKFOLIO_DATA_DIR`, `snapshot apply|list|rollback`, a hot swap, the upload transport, the CLI in the service image, volume ownership or `snapshot_retention`; every remaining hit of the sweep below is a negation, a supersession note or a dev-container named volume.
3. The `@askfolio/state` package and its Convex functions are created by a task (04a, 04b) that precedes every task using them, and that task updates `scripts/check-deps.mjs`, `deploy/dev/compose.yml` and `deploy/dev/Dockerfile`.
4. Automated tests never call Convex; live Convex calls appear only in verification steps that say so, against the R8 development deployment, except task 20 (production).
5. `readiness/check.mjs` passes `node --check` and Biome, keeps every earlier check at least as strict, masks secrets, and `check.mjs tools env R3 R4 R8 hygiene` runs without crashing (R4/R8 FAIL on missing values until the owner completes them).
6. The owner (or the supervising agent on the owner's behalf) arbitrated the open questions listed in the phase B report; the outcome is recorded below.
## Verification
```bash
node --check working_docs/backlog/readiness/check.mjs && pnpm exec biome check working_docs/backlog/readiness/check.mjs
pnpm lint                                                                                       # on the host
node working_docs/backlog/readiness/check.mjs tools env R3 R4 R8 hygiene; echo "exit=$?"         # runs; FAILs only for values the owner has not provided yet
rg -n -i "volume|sqlite|better-sqlite3|DATA_DIR|snapshot apply|hot swap|upload transport|snapshot_retention" working_docs/backlog
git status --porcelain
```
## Notes for the implementer
- The revision runs on the branch `backlog/02b-architecture-revision`, in two phases with an independent review each, and is merged into `dev` like any task once validated (README "Branching convention").
- Task 02 stays `blocked` until the owner completes R4 (app without volume), R5 and R8 and removes `ASKFOLIO_DATA_DIR` from `.env`; tasks 03 onward depend on 02, 02a and 02b.
- `docs/` remains the contract: where a task file and a document disagree, the document wins and the task file is fixed.
- Supervisor arbitration of phase B (2026-10-21) answered S52-S54 and asked for matching edits of `docs/02`, `docs/03`, `docs/05`, `docs/06`, `docs/08`, `docs/09`, `docs/10`, D22 (one Consequences line, no new record) and `AGENTS.md` (S52 interface and record schemas in `@askfolio/shared`, `now` from the caller; S53 quota consumed once admitted; S54 production deploys only through `push`; the `docs/08` §15 local snapshot path). They are prepared but not applied: editing `docs/` needs the owner's permission. Until they land, the task files follow the answers in `00-spec-feedback.md`.
## Execution notes
