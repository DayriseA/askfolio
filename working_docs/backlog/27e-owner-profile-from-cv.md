# 27e — The owner's profile drafted from their CV
**Status:** done
**Depends on:** 27d
**Human required:** no
**Size:** S
## Goal
The first production deployment ships a profile that is coherent with the owner's projects. Task 24 recorded the owner's decision to ship the synthetic `profile/PROFILE.md` of task 02 with the first deployment (task 28); the owner reverses it: before task 28, the profile is rewritten from the owner's CV, kept in the owner workspace outside the repository. The draft carries professional information only, invents nothing, and excludes every personal contact or civil-status detail; the owner refines it later and is not consulted on this draft. The rebuilt snapshot passes the secret and personal-data scan, is pushed to the local target, and one chat turn on scope `profile` through the local compose stack answers coherently from it.
## Governing documents
- `docs/04-snapshot-and-manifest.md` §5 (secret and personal-data scan of `PROFILE.md`), §7 (`PROFILE.md`, written by the owner, copied unchanged; the `init` template)
- `docs/05-agent-runtime.md` §1.2 (scope block `profile`)
- `docs/decisions/D16-languages.md` (English content, answers in the visitor's language)
- `docs/07-maintainer-cli.md` §2.5 (`build`), §2.6 (`push --target local:`)
- `docs/10-configuration-reference.md` §6 (local compose stack)
- Task 24 (owner decision on the profile, superseded here), task 27 (local stack commands)
## Scope
### In
- The owner's decision recorded in the backlog: task 28 header and Scope / Out, readiness checklist Part 24 ("Owner decision. Profile and sample job offers"), the task 24 and 25 notes that record the old decision (annotated, not rewritten), `acceptance/manual-acceptance.md` §2; README row 27e and the dependencies of 28.
- `$BACKLOG_OWNER_WORKSPACE/profile/PROFILE.md` rewritten from the CV in `$BACKLOG_OWNER_WORKSPACE/private/` (read only, never copied, moved or deleted): summary, roles and experience, skills, education, languages spoken, public professional links. Every statement comes from the CV; where the CV describes work that is one of the owner's projects, the profile names that project. English, neutral and factual.
- Excluded: phone, postal address, personal e-mail, date of birth or age, nationality, family status, photo, salary expectations, and non-professional interests.
- Host: `askfolio build` of the owner workspace (the profile goes through the scan; a finding is removed from the profile, not allowlisted, unless it is an evident false positive), `askfolio push --target local:<repo>/snapshot`, and one chat turn on scope `profile` through `deploy/docker-compose.yml` (R1, R2, R3 test keys, memory store); compose brought down afterwards.
### Out (explicitly deferred to which task)
- The owner's own refinement of the profile: the owner, later, through `askfolio build` and `askfolio push`.
- Any eval run or repeated live run (the owner asked to avoid unnecessary paid calls): none.
- Any change to `docs/`, the code, the cards or `askfolio.yaml`: none.
- Production: 28.
## Deliverables
- `$BACKLOG_OWNER_WORKSPACE/profile/PROFILE.md` (outside the repository, never committed).
- This task file; README row 27e and the dependencies of 28; task 28 header and Scope / Out; readiness checklist Part 24; annotations in tasks 24 and 25; `acceptance/manual-acceptance.md` §2.
## Acceptance criteria
1. `PROFILE.md` contains only professional information taken from the CV, and none of the excluded categories; the CV is not in the repository, the snapshot or `profile/`.
2. `askfolio build` exits 0 with the profile scan passed and no new allow entry; `push --target local:` pushes the new snapshot.
3. One chat turn on scope `profile` through the local compose stack returns a final answer coherent with the profile that mentions none of the excluded details; no container is left running.
4. No document of the backlog still says that the first deployment ships the synthetic profile, except dated records annotated as superseded.
5. `git status --porcelain` is clean after the commit; no owner workspace file, `.env`, `snapshot/` or CV in the repository.
## Verification
All on the host (owner workspace, docker), after `pnpm install --frozen-lockfile && pnpm build` on the host. One live chat turn only; no eval.
```bash
set -a; . ./.env; . ./.env.backlog; set +a
node packages/cli/dist/bin.js build --workspace "$BACKLOG_OWNER_WORKSPACE"; echo "exit=$?"   # 0, profile scan passed
node packages/cli/dist/bin.js push --target "local:$PWD/snapshot" --workspace "$BACKLOG_OWNER_WORKSPACE"; echo "exit=$?"
cmp "$BACKLOG_OWNER_WORKSPACE/profile/PROFILE.md" snapshot/profile/PROFILE.md && echo same
docker compose -f deploy/docker-compose.yml up -d --build askfolio && sleep 5 && curl -s localhost:8787/v1/health
# One session (Turnstile test token) and one chat turn on scope "profile"; read the final answer.
docker compose -f deploy/docker-compose.yml down
find "$BACKLOG_OWNER_WORKSPACE/.askfolio/snapshot" snapshot -iname '*.pdf'   # nothing
rg -n -i "ships the synthetic profile|synthetic profile" working_docs/backlog   # only annotated records
git status --porcelain
```
## Execution notes
- Task created by the supervisor from the owner's decision to replace the synthetic profile with one drafted from their CV before task 28, on branch `backlog/27e-owner-profile-from-cv` from `dev`. Row 27e inserted after 27d; task 28 now depends on 27a, 27b, 27c, 27d and 27e.

### What was done
- The CV (PDF in the owner workspace's `private/`) was read in place; it was not copied, moved or deleted, and no part of it is in the repository, the snapshot or `profile/`.
- `$BACKLOG_OWNER_WORKSPACE/profile/PROFILE.md` rewritten from the CV, in English: heading `# Dayrise` (the `owner.name` of `askfolio.yaml`, unchanged, so no card key changed), then Summary, Experience (three roles, the current one with two sub-items that name the related portfolio projects `checkout-surge` and `hg-poc`), Professional skills, Technical skills, Education, Practical (country only, languages spoken, the public portfolio link). 520 words. The synthetic sections that had no source in the CV (`How I work`, remote preference, availability) are gone; `docs/04` §7 imposes no section, its `init` template is only a template.
- Excluded categories present in the CV: phone number, personal e-mail, postal address (street and city), photo; also the interests section (not professional). Not present in the CV: date of birth or age, nationality, family status, salary expectations. The CV names no GitHub or LinkedIn link; only the portfolio link is kept.
- Backlog: task 28 header and Scope / Out, readiness checklist Part 24 ("Owner decision. Profile and sample job offers", which also said task 25 deploys to Fly: corrected to task 28), `acceptance/manual-acceptance.md` §2 updated; the dated task 24 decision line and the task 25 header annotated as superseded by 27e; README row 27e, the dependencies of 28 and the intro line (25 to 27e run without a human).

### Decisions and feedback items
- The heading keeps the name already used by the repository and the workspace; the owner may change it when refining (a change of `owner.name` in `askfolio.yaml` would also regenerate the cards).
- Location kept at country level only, the most conservative reading of "City or region only" in the `docs/04` §7 template given the exclusion of the postal address.
- No new spec item.

### Deviations
- None. `docs/`, the code, the cards and `askfolio.yaml` are unchanged.

### Verification
- Host, after `pnpm install --frozen-lockfile && pnpm build`: `askfolio build --workspace $BACKLOG_OWNER_WORKSPACE` exit 0, the three projects `reused`, 0 cards changed (no paid call); `profile.secrets.json`: passed, 0 findings, 0 allowed, no warning (gitleaks and trufflehog not installed, `auto`). No allow entry added.
- `push --target local:<repo>/snapshot` exit 0, snapshot `20261102T214444Z` (the local target held an older `checkout-surge`, reported `changed`; the other two `unchanged`); `snapshot/profile/PROFILE.md` identical to the workspace's; no PDF in the workspace snapshot or the local target.
- Compose (`askfolio` service only, R1, R2 from `.env`, R3 test keys, memory store): health showed the new snapshot version, `budget` and `state` `ok`. One session and one chat turn on scope `profile` ("What is the owner's background?"): events `progress`, `delta`, `message` (`streamed`, `not_required`), `sources` (`profile/PROFILE.md`), `done` `ok`; 2 steps, 1 tool call, cost 0.0015 USD. The answer summarises the three roles, education and languages consistently with the profile and contains none of the excluded details (checked by eye and by grep); it refers to the owner as "he", a pronoun the profile does not state. Compose brought down; no container left.
- `rg -i "synthetic profile" working_docs/backlog`: only the annotated task 24 and 25 records, this task file, the readiness checklist (which states the decision) and the past execution notes of task 27.
- Baseline (container) lint (biome 435 files), typecheck, test (shared 279, state 273, widget 219, cli 552, service 808) and build: all pass.
- Spend: one chat turn, about 0.0015 USD; no eval, no card generation, no judge call.

### Follow-ups
- The owner reads and refines the profile (`acceptance/manual-acceptance.md` §2), then `askfolio build` and `askfolio push`. The owner should confirm the `hg-poc` link (see Review) and may state pronouns in the profile.
- Task 28a (new, after 28): a `system-v2` Grounding line so the agent refers to the owner by name or with they/them unless the profile states pronouns, with one eval case and a targeted eval run.

### Review
The independent review approved with two minor fixes, both applied:
1. The CV never names `hg-poc`: the profile's link was softened to "Related portfolio project: `hg-poc`, a proof of concept in the same product area." The owner should confirm this link when refining the profile. Rebuilt and pushed (host): `askfolio build` exit 0, three projects `reused`, 0 cards changed, profile scan passed with 0 findings and 0 allowed; `push --target local:` exit 0, snapshot `20261102T215122Z`, the three projects `unchanged` (only the profile changed), `snapshot/profile/PROFILE.md` identical to the workspace's; 525 words. No paid call, no chat check.
2. Pronoun: `system-v1` has no rule about the owner's pronoun, so the model guessed "he". The prompt is not changed here; task 28a carries the change. `acceptance/manual-acceptance.md` §2 now says the owner may state pronouns in the profile.
