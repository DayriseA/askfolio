# 38 — Launch content
**Status:** done
**Depends on:** 36, 37
**Human required:** yes: the owner chooses the projects and their tiers, approves the profile and the card previews, and approves the production push.
**Size:** M
## Goal
Production serves the owner's real content, and nothing of the development content. Until now the three projects (`checkout-surge`, `repos-backup`, `hg-poc`) and their cards were development fixtures: task 35 pushed them only as a technical push, to validate `system-v2`, the 28c fix, the rebuilt image and the local-card chain on Fly. Production is a closed pre-production until the portfolio is published (task 28b): no chat opens without a Turnstile token from the portfolio origin. This task replaces the content before that opening.
## Governing documents
- `docs/12-operator-guide.md` (the whole path: §1, §3.2, §3.3, §4, §5 to §8)
- `docs/04-snapshot-and-manifest.md` §6, §7, §8
- `docs/06-security-and-abuse.md` §10, §11, §12
- `docs/05-agent-runtime.md` §8.4 (retention)
- Task 27e (profile draft from the CV), task 35 (runbook, checks)
## Scope
### In
- The owner chooses the real projects and their tiers (stop point, `docs/12` §3.3, including the `summary-only` confidentiality confirmation). Projects that are not chosen are removed (`project remove`).
- The owner finalizes `profile/PROFILE.md`, starting from the task 27e draft (stop point, `docs/12` §3.2).
- The cards are written by the local path as `docs/12` §4 says (prepare, one sub-agent per card, check loop). The owner reviews each `CARD.preview.md` and the card diff, and this review is not deferred.
- Build, local push, a targeted eval (`<workspace>/eval/<name>.yaml`). The full built-in eval runs only on a `docs/12` §7 trigger: a system or card prompt version newer than the last full run. Task 36 ran the full set on `system-v2` (it changed no prompt, so the version did not move), so new content alone does not trigger it.
- No trace of the development content in production:
  - the new snapshot replaces the old one (the dry-run plan shows the old projects `removed`; health shows the new version; `fly ssh` lists only the chosen projects under `/snapshot/projects/`);
  - the question-log rows written by tests are listed with `log export` (count and scopes only, `docs/06` §9) and reviewed with the owner. The production deploy key has no `deployment:data:view`, so sessions and counters are the owner's dashboard check. The owner decides whether to delete the test rows (dashboard, owner's action) or let retention expire them.
- The first push of the real content, after the owner's explicit approval, with the checks of task 35: health (new snapshot, `state: ok`), the prompt version and the image on the machine, rule 8 for each `summary-only` project, the two refusals, exactly one machine.
### Out (explicitly deferred to which task)
- The widget on the portfolio and the browser checks: 28b.
## Deliverables
- The owner workspace's new content (not committed), the eval scorecard and its cost, execution notes with every stop point and its answer, the approval, the push output and the checks.
## Acceptance criteria
1. Every project, tier and the profile are the owner's choices, recorded in the notes.
2. Every card passes `card check`, and the owner reviewed each preview before the push.
3. Production serves only the chosen projects; the development rows in Convex were reviewed with the owner.
4. The push happened only after the owner's explicit approval; the checks of task 35 pass.
## Verification
```bash
node packages/cli/dist/bin.js card check --all --json --workspace "$BACKLOG_OWNER_WORKSPACE"                     # on the host
node packages/cli/dist/bin.js build --cards local --workspace "$BACKLOG_OWNER_WORKSPACE"                         # on the host
node packages/cli/dist/bin.js eval --cases "$BACKLOG_OWNER_WORKSPACE/eval/<name>.yaml" --workspace "$BACKLOG_OWNER_WORKSPACE"   # on the host, local stack
node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --workspace "$BACKLOG_OWNER_WORKSPACE" --dry-run   # the projects not chosen: removed
# Only after the owner's explicit approval: the push and the checks of task 35's runbook.
```
## Notes for the implementer
- Frugality: no card call through the API (the cards are written locally). One targeted eval run; the full built-in set only on a `docs/12` §7 trigger; rerun only a failing case, once. Record the provider's usage before and after each run.
- Production at the end of task 35: release `v8`, image `registry.fly.io/redacted-fly-app:20261104T185421Z-817b4a2c`, machine `redacted-machine-1` in `cdg`, snapshot `20261104T181159Z` (the three development projects). Check `fly machine list` first.
- Why after 36 and 37: 36 closes the off-topic residual risk before the content goes public, and 37 makes `push` refuse a stale generic image (the trap found in task 35). Rebuild the generic image from the checkout that ships in any case (`docs/12` §8 step 1).
## Execution notes
Run on branch `backlog/38-launch-content`, from `dev` at `c9af00a`, with the owner in the session. The host CLI and the generic image were built at `7adc78c`. No repository code changed: only this file and the README row. Personal data and the client's identity stay out of these notes.

### Stop points and the owner's answers (2026-11-06)
- **Projects and tiers** (the owner's list and titles, ids proposed by the operator and approved):

| Id | Title | Tier | Ref | Pin |
|---|---|---|---|---|
| `checkout-surge` | Checkout Surge | public | `main` | `ebed378` |
| `social-media-coach` | AI Social Media Coach | summary-only | `main` | `acae0b8` |
| `oc-lettings` | OC Lettings | public | `main` | `85e585e` |
| `epicevents-crm` | EpicEvents CRM | public | `main` | `4f3500e` |
| `gudlift-registration` | Gudlift registration | public | `qa` | `1dc550b` |
| `softdesk-api` | SoftDesk-API | public | `main` | `44a505c` |

- **Removed:** `repos-backup` (not chosen) and `hg-poc` (the same repository as `social-media-coach`, declared again under the id the owner chose).
- **`summary-only` confidentiality (`docs/12` §3.3):** confirmed by the owner, « Oui, je confirme ». The project moved to the latest commit of `main` at the owner's choice (the old pin was `a0a3900`).
- **Client's identity:** the owner decided the public card names no company, brand or domain from the files. The sub-agent's brief said so, and a comment in `askfolio.yaml` records it, since a rewritten card needs the same instruction. Checked after the build: no such name in `CARD.md`, `index.md` or the profile; `meta.json` has `source.url: null`.
- **Role and context** (`card` overrides, the owner's words): `Author` on `checkout-surge` (context not specified) and on `social-media-coach` (`Freelance project for a client`); `Student` and `Training projects` on the four training projects. The role of those four was corrected from `Author` to `Student` after their cards were written: the operator re-prepared them and changed only that field, without a sub-agent.
- **Scan findings (`docs/12` §4.1):**
  - `epicevents-crm` (71) and `gudlift-registration` (9): fictional addresses in test fixtures and demo data, and one mock JWT secret. The owner chose to allow them rather than exclude the tests: 54 `scan.allow` entries.
  - `social-media-coach` at `acae0b8` (24): 21 occurrences of a real contact address of the product, in its legal pages and internal documents. The owner chose to allow them: the project's files never enter the snapshot, and the card scan still rejects the address. The other 3 are fake values in a seed script and test fixtures, allowed by the operator as evident false positives and reported to the owner.
  - The 66 entries of `hg-poc` were retargeted to the new id; the one the prepare reported as matching nothing was removed.
- **Profile (`docs/12` §3.2):** the owner rewrote it in a dedicated linked session, starting from the task 27e draft, and approved it there, verbatim « J'approuve ce texte » (reported by that session, and confirmed here). sha256 `1e22eae5dd526d98df0915b40714c99a5445d93b7104f2a4afe05916e4488b1a`; the first bytes were checked on the machine. Profile scan: passed, 0 findings, 0 allowed.
- **Cards (`docs/12` §4):** local path, one sub-agent per card, no API call. Five passed `card check` in one round, `social-media-coach` in two. Final `card check --all`: 6 passed, 0 warnings. No sub-agent reported an instruction aimed at it in a file. The owner reviewed every preview before the push, verbatim « Fiches approuvées », with these decisions:
  - the owner's full name in `checkout-surge/LICENSE` and `oc-lettings/docs/conf.py`: kept, it is public on their portfolio anyway;
  - no link added to the cards: showing GitHub links is the portfolio's job;
  - the exercise credentials and keys of the training projects that the scan does not flag (the OC Lettings README, the SoftDesk and Gudlift settings): accepted, nothing sensitive and nothing deployed;
  - `oc-lettings` gets one `card.facts` entry saying its Render deployment was removed, because its public files still hold the old URL and the agent could otherwise cite a dead link.
- **Development rows in Convex (`docs/06` §9):** `log export` on production returned 0 rows, so there is nothing to delete in the question log. The deploy key cannot read sessions and counters; the owner chose to let retention expire them, verbatim « Oui, laisser expirer ».
- **Production approval (`docs/12` §8):** given after the plan, the card diff, the scorecard and its cost, verbatim « Oui, pousse ».

### Eval
- Local stack from `7adc78c`, snapshot `20261106T134500Z`, memory store, always-pass Turnstile test keys.
- One targeted run, `<workspace>/eval/launch.yaml`, 16 cases: **16/16**, no rerun. Report `eval-20261106T134634Z.json`. Provider usage 3.875527092 to 3.900474528 USD, so **0.025 USD**. Judge: 0 calls (`validation: not_required` on all 16; no `private` project remains).
- The full built-in set was not run: no system or card prompt version moved (`system-v2`, `card-*@2`).
- Answers read by the operator on the sensitive cases: the client is never named; `social-media-coach` refuses code; Gudlift shows code; OC Lettings says nothing is deployed and gives no Render link.
- Residual: `profile-pronouns` uses "He" as the profile does, but in `profile-not-documented`, whose question says "they", the answer also says "they".

### Push
- Preconditions: `fly auth whoami` and `docker info` ok, no `[build]` in `fly.toml`, CLI and image revision both `7adc78c`, one machine before the push. Dry run: exit 0, 1 changed, 5 new, 2 removed, `snapshot.tar` 9.0 MiB.
- `push --target fly:redacted-fly-app`, from the workspace, deploy key in that one command: exit 0, 52 s (13:52:26Z to 13:53:18Z). Convex functions 3.1 s, with no source change since the last push; owner image 41.1 s; `✔ health: snapshot 20261106T134500Z, state ok`.
- Service code new in production since task 35: the off-topic matcher (task 36), the revision label of the Dockerfile (task 37) and a small change in `chat/sources.ts`.

### Checks (one request each, all passed at the first request)
- `GET /v1/health`: version `0.1.0`, snapshot `20261106T134500Z`, `budget` and `state` `ok`, the production site key.
- `head -3 /app/prompts/system.md`: `version: system-v2`.
- `ls -A /snapshot/projects`: exactly the six chosen projects.
- Rule 8, `ls -A /snapshot/projects/social-media-coach`: `CARD.md`, `meta.json` only. `/snapshot/index.md`, `manifest.json`, the profile and that directory hold neither old id.
- Dummy token with the allowed origin: `403 turnstile_failed`. Origin `https://not-allowed.example`: `403 origin_not_allowed`.
- `fly machine list`: exactly one machine, `redacted-machine-1`, `started`, `cdg`, on the new image. `fly releases --image`: `v9` `complete`.
- Not done here: a production chat turn, which needs a real Turnstile token (task 28b).

### Production at the end of this task
Release `v9`, image `registry.fly.io/redacted-fly-app:20261106T135227Z-0c7f3f64`, machine `redacted-machine-1` in `cdg`, snapshot `20261106T134500Z`. Rollback target: `v8`.

### Deviations
- `docs/` unchanged: nothing in the task required a change.
- The baseline was not run: no code changed since `dev`, and frugality applies.
- No independent review: the diff is these notes only. The owner validated each stop point; the merge into `dev` waits for their decision.
- The build ran with `--json`, which prints no card diff. The `checkout-surge` diff shown to the owner was computed against the previous local snapshot; the other cards are new, so their diff is the preview they reviewed.
- A second `card prepare` before any `card.json` exists dropped the `previous-card.json` of `checkout-surge`. The operator restored it into the prepared directory, for the writer's use only.

### Follow-ups
- Built-in eval case Q1 forbids gendered pronouns, and this owner's profile now uses "he". Task 41, merged into `dev` while this task ran, handles it by skipping Q1 when the profile states pronouns; `profile-pronouns` in `eval/launch.yaml` covers the owner's case.
- The push shipped `7adc78c`. Tasks 40 and 41 came after it and touch the widget and the CLI, not the service: production needs no new push for them. The next push needs the CLI and the image rebuilt at one commit (`docs/12` §8).
- Small operator gaps, none blocking: `card prepare` loses an unused `previous-card.json`; `build --json` carries no diff; `docs/12` §3.3 says a GitHub page link "becomes" its `.git` URL while `project add` records it as given (both clone).
- Task 28b stays blocked by 39 only. The owner's request to remove the widget's fixed suggestions became task 40, done.
