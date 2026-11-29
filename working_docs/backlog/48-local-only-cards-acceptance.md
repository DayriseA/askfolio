# 48 — The owner's cards under the single writer, evaluation and production push
**Status:** done
**Depends on:** 47
**Human required:** yes (the owner's approval of the production push, nothing else)
**Size:** S
## Goal
The owner's workspace and production run on the CLI of task 47. That task bumps the card prompts to version 3, so the build refuses the six cards of the owner workspace as stale (`checkout-surge`, `social-media-coach`, `oc-lettings`, `epicevents-crm`, `gudlift-registration`, `softdesk-api`), although their text is still right: the owner is satisfied with them, and neither the prompt's rules nor the schema changed. The cards are not rewritten. They are prepared again, put back unchanged, checked and built; then, with the owner's explicit approval, `push --target fly:<app>` ships the result.
## Governing documents
- `docs/12-operator-guide.md`
- `docs/07-maintainer-cli.md` §2.5 to §2.7, §2.9, §2.10, §3.11
- `docs/04-snapshot-and-manifest.md` §6, §9
- `docs/decisions/D23-cards-written-by-a-local-agent-only.md`, D8
- `AGENTS.md` rules 8, 13; "How to make a change" step 6
- Tasks 35 and 28 (production runbook); `00-spec-feedback.md` S100
## Scope
### In
- First, the owner workspace's `lock.json`, which the CLI of task 47 refuses (`invalid_config`: every entry holds `cardModel`, a field that no longer exists, S100 (b) and (f)): after a backup copy outside the workspace, remove the `cardModel` field from each entry and nothing else. The lock is not deleted, whatever the error message suggests: deleting it pins every project again at the latest commit of its `ref`, under cards written for the current pins.
- Then, on the owner workspace (`$BACKLOG_OWNER_WORKSPACE`): `card prepare --all` (no model call; each `card.json` becomes `previous-card.json`), each `previous-card.json` copied back as `card.json` byte for byte, `card check --all --json`, `build --force`, `push --target local:<dir>`, the local stack. `--force` because the project directories of the current snapshot hold a `meta.json` with `cardModel`: the build refuses to reuse them and reports them as modified by hand. The pins do not move, so the files stage rebuilds the same files.
- A card is edited only if `card check` refuses it, and then only what the error names; the owner is told which card and why before the build.
- Checks of the result: six cards whose `CARD.md` differs from the one in production by the provenance line alone (`card-<tier>@2` to `card-<tier>@3`); any other difference is explained or stops the task. Rule 8 for `social-media-coach` in the snapshot, the local target and the owner image.
- The evaluation of `AGENTS.md` step 6: one targeted run on the local stack, a cases file outside the repository with a few card-content cases across the projects (stack, role, architecture, the "no further detail" answer on the `summary-only` one). The full built-in set is not run. This is an exception to `docs/12`, which asks for the full set when a card prompt version changes, approved by the owner on 2026-11-24 for this release only (S100 (d)): the prompts lose a delivery that no card used, and the cards' text is unchanged. The guide's rule stands for every other prompt change. A failing case is rerun alone once to separate a flake from a regression; a regression blocks the production push.
- Anything `docs/12` says wrongly about these steps after task 47: fixed here when small, else a follow-up task.
- The owner's explicit approval, asked with the card diffs, the eval scorecard and the plan of `push --target fly:<app> --dry-run`; then `CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" askfolio push --target fly:$BACKLOG_FLY_APP`, the health check (`snapshot.version`, `state: ok`) and one chat turn in one project scope.
### Out (explicitly deferred to which task)
- Rewriting or improving a card's content.
- Any code or specification change beyond small fixes to `docs/12`: a follow-up task.
## Deliverables
- The owner workspace's cards and snapshot under version 3 (not committed), fixes to `docs/12` if any, execution notes with the commands run, the card diffs, the eval scorecard and its cost, the approval, the push output and the health result.
## Acceptance criteria
1. The six cards pass `card check` with their `card.json` identical to the one production was built from, or each edit is listed with the check error that required it.
2. `askfolio build --force` exits 0 with every `ASKFOLIO_LLM_*` variable unset, and every pin of `lock.json` is the one production was built from.
3. Rule 8 holds for `social-media-coach` in the snapshot, the local target and the owner image.
4. The targeted eval reaches `--min-score` (default 0.9), or each failure is recorded as a pre-existing residual risk accepted by the owner.
5. The production push happens only after the owner's explicit approval in chat; health reports the new snapshot version and `state: ok`.
## Verification
```bash
node packages/cli/dist/bin.js card check --all --json --workspace "$BACKLOG_OWNER_WORKSPACE"                   # on the host
(unset "${!ASKFOLIO_LLM_@}"; node packages/cli/dist/bin.js build --force --workspace "$BACKLOG_OWNER_WORKSPACE")   # on the host, bash: every ASKFOLIO_LLM_* variable unset for this command only
node packages/cli/dist/bin.js push --target "local:$PWD/snapshot" --workspace "$BACKLOG_OWNER_WORKSPACE"          # on the host
node packages/cli/dist/bin.js eval --cases <targeted file> --service-url http://localhost:8787 --workspace "$BACKLOG_OWNER_WORKSPACE"   # on the host
# Only after the owner's explicit approval:
CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --workspace "$BACKLOG_OWNER_WORKSPACE"   # on the host
```
## Notes for the implementer
- **Frugality.** No card call exists any more. One targeted eval run (task 35's cost about 0.015 USD); rerun only a failing case, once. In production, one health request and one chat turn.
- **Card writes need the owner's authorization** for the session, as in task 35 (`.askfolio/cards/` of the owner workspace).
- The owner image must be built from the generic image of the CLI's version (`docs/07` §2.6 step 1): the service of task 47 reads the snapshot of task 47.
- The command lines above follow S100 (a)'s default (`build` without `--cards`); if the owner answered otherwise, use what `docs/07` says.
## Execution notes

### Operator run, up to the production approval (2026-11-24)
Run on the Linux host by the implementation sub-agent, from commit `03d341b` of branch `backlog/47-remove-api-card-writer` with a clean tree. Authorizations relayed by the supervisor: writes in `<workspace>/.askfolio/` only, one targeted eval, `push --target fly:… --dry-run` as the last step. No real production action was taken: no `push --target fly` without `--dry-run`, no `fly`, no Convex command, no production request.

**0. Backup.** `/home/dayrise/Repos/askfolio-owner.backup-task48/` (outside the workspace, created with `mkdir`, which fails on an existing directory): `.askfolio/lock.json`, `push-state.json`, the whole `snapshot/` and `reports/`, and each `cards/<id>/` without `files/` (1111 files, 15 MiB), checked identical to the source with `cmp` and `diff -r`. Reference hashes in `reference-sha256.txt` there. Each `card.json` equals, in canonical JSON, the `card` of its build record `reports/<id>.card.json`, and the workspace's `manifest.json` (sha256 `b851c0aa…`) is the one of `push-state.json["fly:redacted-fly-app"]` (snapshot `20261106T134500Z`): the cards are the ones production was built from.

**1. Host CLI.** `pnpm install --frozen-lockfile && pnpm build` on the host: exit 0. `node packages/cli/dist/bin.js --version`: `0.1.0`; `dist/revision.json`: `03d341b5a71420044bd4a332bb81cd6e22a72e06`, no `-dirty`.

**2. Lock.** `card check --all --json` before the fix: exit 3,
```
invalid_config: .askfolio/lock.json: projects.checkout-surge.cardModel: unknown key "cardModel"
(the same line for social-media-coach, oc-lettings, epicevents-crm, gudlift-registration, softdesk-api)
fix the named field or entry of .askfolio/lock.json to keep the pins, or delete it to re-pin every project at the latest commit of its ref
```
A node script parsed the lock, checked that `JSON.stringify(o, null, 2) + "\n"` reproduces its bytes, deleted `cardModel` from each entry and wrote it back through a temporary file and a rename. `diff` against the backup: exactly six removed lines `"cardModel": "local-agent",`, nothing else; the six commits unchanged. (Side effect: the file mode went from 755 to 664, as the rename creates a new file.) That diff is the one of the manual edit: the build of step 4 then rewrote, in each entry, `cardKey`, `cardPromptVersion`, `dirHash` and `builtAt`, as any build does; every pin, `filesKey`, `filesHash` and `configSha256` is the backup's.

**3. Cards.** `card prepare --all`: exit 0, six `prepared … (card-<tier>@3, …; card.json moved to previous-card.json)` (773, 1054, 82, 69, 21, 35 files), no scan finding (gitleaks and trufflehog are not on the host's PATH). `lock.json` not rewritten (mtime of the step 2 edit, no pin moved). Each `previous-card.json` copied back to `card.json` (`cp -p`, `cmp`); the six SHA-256 equal the references:

| Project | `card.json` SHA-256, before = after |
|---|---|
| checkout-surge | `ebe73ddc521e150d2cac3b5650886d45d131be70cbd7ef045e88a77dc9671350` |
| social-media-coach | `931c654a9dfaeedf323577bed13fbd73262841149d852afb10cb99312e23ce84` |
| oc-lettings | `31f0eeff137bd09944900425e97fe64b540a38b76935d69a6660b135562fbd8b` |
| epicevents-crm | `00f4da943e65fed572ed5f4325544f2a8d0e9e1bba6214efb2632d1c29e7a82f` |
| gudlift-registration | `a66bec63e7e402d0092e7b145a6f61cc0d7c07408b44500c6ca6ce4ed75084df` |
| softdesk-api | `a562a4bb95ffbfa9ab3f43d5a9e3a0169015f5c1f7cedd9d9b14650480bbb995` |

`card check --all --json`: exit 0, `"passed": true`, six `passed` at `card-<tier>@3`, 0 errors, no warnings. No card was edited (acceptance criterion 1).

**4. Build.** `(unset "${!ASKFOLIO_LLM_@}"; node packages/cli/dist/bin.js build --force --workspace "$BACKLOG_OWNER_WORKSPACE")` (no `ASKFOLIO_*` variable in that shell): exit 0, snapshot `20261124T194858Z`.
```
checkout-surge         files ✔ 773 files, 7.4 MiB   card ✔ local (card-public@3)
social-media-coach     files ✔ (dropped, summary-only)   card ✔ local (card-summary-only@3)
oc-lettings            files ✔ 82 files, 475.6 KiB   card ✔ local (card-public@3)
epicevents-crm         files ✔ 69 files, 182.4 KiB   card ✔ local (card-public@3)
gudlift-registration   files ✔ 21 files, 26.4 KiB   card ✔ local (card-public@3)
softdesk-api           files ✔ 35 files, 55.5 KiB   card ✔ local (card-public@3)
6 cards changed. Review them, then run: askfolio push --target <target>
```

**5. Checks of the result.**
- `CARD.md`: `diff` against the backup gives, for each project, line 3 alone, `> Card written by a local agent following the public prompt \`card-<tier>@2\`. Tier: <tier>.` → `…@3…`. New hashes: checkout-surge `994b453e…`, social-media-coach `be05a358…`, oc-lettings `6579aae9…`, epicevents-crm `a0af13fc…`, gudlift-registration `4bf30fa0…`, softdesk-api `b141cad9…` (before: `03a007d6…`, `7cf954a0…`, `1eaad4ae…`, `9f9fde50…`, `9e36bf92…`, `d2ca041d…`).
- `diff -rq` of the whole snapshot against the backup: only `manifest.json`, the six `CARD.md` and the six `meta.json` differ (`meta.json`: `builtAt`, `cardPromptVersion` @2 → @3, `cardModel` removed). No file under `files/`, `PROFILE.md` or `index.md` changed.
- Commits, equal in the backup lock, the new lock, the backup manifest and the new manifest: checkout-surge `ebed3788dabc`, social-media-coach `acae0b882928`, oc-lettings `85e585e446e8`, epicevents-crm `4f3500e0bde4`, gudlift-registration `1dc550b8d03d` (ref `qa`), softdesk-api `44a505cca891`; every `filesHash` and `configSha256` unchanged (acceptance criterion 2).
- Rule 8, snapshot: `projects/social-media-coach/` holds `CARD.md` and `meta.json` only, and no other path of that project exists. Content check: the SHA-256 of the 1054 prepared files of `social-media-coach` against the 995 files of the snapshot share three hashes only, the empty file and two generic `.playwright/{mcp,cli}.config.json` that are `checkout-surge`'s own files (public tier, already in production).
- No `cardModel` in the new snapshot or lock. It remains in `reports/hg-poc.card.json` and `reports/repos-backup.card.json`, records of projects removed in task 38, which no command reads; left as found.

**6. Local stack.** Found: compose project `deploy` (`/home/dayrise/Repos/askfolio/deploy/docker-compose.yml`, working directory `deploy/`), container `deploy-askfolio-1`, image `askfolio:local` `4e6256eaf544` (built 2026-11-17, version label `0.1.0`, empty revision label), `env_file: ../.env` (the checkout's `.env`; variable names only were read, plus the non-secret values `ASKFOLIO_ENV=development`, `ASKFOLIO_RATE_SESSIONS_PER_IP_PER_HOUR=200`, the always-pass Turnstile site key, memory store), `../snapshot` bind-mounted read-only at `/snapshot`, port `8787:8787`, restart policy none; health reported snapshot `20261106T134500Z` (the checkout's `snapshot/` was identical to the backup snapshot). `portfolio-site` (nginx on `127.0.0.1:4000`, mounting the owner's site) is not a compose service and was not touched; the compose `demo` service was not running and was not started. Done:
- `docker tag askfolio:local askfolio:local-before-task48` (keeps the previous image);
- `docker build -f deploy/Dockerfile --build-arg REVISION="$(git rev-parse HEAD)" -t askfolio:0.1.0 .` with a clean tree: image `cf0ee5d830ba`, labels version `0.1.0`, revision `03d341b5…`;
- `push --target local:/home/dayrise/Repos/askfolio/snapshot`: exit 0, six `new` (first push to this path from Linux; the earlier entries are Windows paths), `Copying snapshot… 995 files, 8.2 MiB`; the target equals the workspace snapshot (`diff -rq`), rule 8 holds there too;
- `docker compose -f deploy/docker-compose.yml up -d --build askfolio` (service named, so `demo` stays down): `askfolio:local` rebuilt as `a4d3a746c71e`, the same layers as `askfolio:0.1.0` (only the revision label is empty), container recreated with the same mount, port and `.env`.
- `GET /v1/health`: `{"version":"0.1.0","snapshot":{"version":"20261124T194858Z","formatVersion":1},"budget":"ok","state":"ok","turnstileSiteKey":"1x00000000000000000000AA"}`.
- The raised session limit needed no change: the owner's `.env` already sets 200.

**7. Targeted eval.** Cases file outside both repositories, at the path the supervisor gave (`…/929b19e0-…/scratchpad/task48-eval-cases.yaml`, sha256 `d7bc4605…`), 11 cases written from the built cards, three adapted from `<workspace>/eval/launch.yaml` (not modified): `stack-`, `what-`, `architecture-checkout-surge`; `what-`, `role-`, `no-code-`, `files-social-media-coach` (summary-only: no client name, no code, no file listing or content, `sourcesExclude: projects/social-media-coach/files/`); `role-oc-lettings`; `architecture-epicevents-crm`; `data-gudlift-registration`; `what-softdesk-api`. `set -a; . ./.env; set +a; ASKFOLIO_LOG_LEVEL=info askfolio eval --cases <file> --service-url http://localhost:8787 --workspace …`: exit 0, **11/11 = 1.00** (min 0.90), every case `pass`, no validation needed (no private project); the summary-only answers cite `projects/social-media-coach/CARD.md` only and decline the code and the file listing, saying only the card is available. Report `.askfolio/reports/eval-20261124T195156Z.json` (snapshot served and built `20261124T194858Z`, grader `deepseek/deepseek-v4.1-flash-1017`, `eval-grader@1`). No failing case, so no rerun. Spend on the `.env` key (OpenRouter key endpoint, key never printed): 4.4540 before; 4.4707 right after, 4.4800 a minute later (the counter lags): **about 0.026 USD** (service turns and grader). No judge call.

**8. Local stack left running** on `askfolio:local` `a4d3a746c71e` (code of `03d341b`) with snapshot `20261124T194858Z` and the owner's unchanged `.env` (port 8787, read-only mount of `<checkout>/snapshot`). Differences from how it was found: the image (`askfolio:local` moved from `4e6256eaf544`, kept as `askfolio:local-before-task48`), the content of `<checkout>/snapshot/`, the container recreated; new image `askfolio:0.1.0`. To go back: copy the backup's `.askfolio/snapshot/` into `<checkout>/snapshot/`, `docker tag askfolio:local-before-task48 askfolio:local`, `docker compose -f deploy/docker-compose.yml up -d --no-build askfolio`.

**9. Dry run.** `fly.toml` has no `[build]` section (read only). `push --target fly:redacted-fly-app --dry-run --workspace …`, without `CONVEX_DEPLOY_KEY` (not needed): exit 0.
```
Target fly:redacted-fly-app   base image askfolio:0.1.0   snapshot 20261124T194858Z
  changed    checkout-surge         (dirHash fee2… ≠ d40d…)
  changed    social-media-coach     (dirHash 8105… ≠ d241…)
  changed    oc-lettings            (dirHash bc9c… ≠ 39e7…)
  changed    epicevents-crm         (dirHash aa17… ≠ 4374…)
  changed    gudlift-registration   (dirHash 227b… ≠ 8556…)
  changed    softdesk-api           (dirHash d443… ≠ bd0e…)
Base image askfolio:0.1.0: version 0.1.0, revision 03d341b5a71420044bd4a332bb81cd6e22a72e06, created 2026-11-24T20:50:34.509776001+01:00
  base image revision changed since the last push (575c013ebf5e2c6ae3bd0b5f4359e226254d4517 → 03d341b5a71420044bd4a332bb81cd6e22a72e06)
Packaging snapshot.tar… 9.0 MiB
dry run: …/.askfolio/outgoing/20261124T195305Z-077d37c8 kept for inspection; nothing deployed
```
Rule 8 in what the owner image is built from: `snapshot.tar` of that outgoing directory lists `projects/social-media-coach/`, `CARD.md` and `meta.json` only; its `Dockerfile` is `FROM askfolio:0.1.0` + `ADD snapshot.tar /snapshot/`. The `fly:redacted-fly-app` entry of `push-state.json` is unchanged. The last recorded production deployment is image `20261106T183441Z-f2ef923d` (snapshot `20261106T134500Z`, base revision `575c013`); the supervisor confirmed with `fly status -a redacted-fly-app` on 2026-11-24, before asking for the approval, that the app still names that image (one machine, version 10, suspended).

**`docs/12`.** Not edited: nothing it says about the steps run was wrong. Silent or divergent points:
- Re-provenancing unchanged cards after a card prompt version bump (prepare, copy `previous-card.json` back, check, `build --force`) is not described; §4.2 says `previous-card.json` is "not a card to resubmit unchanged", which this task overrides by the owner's decision (S100). A follow-up may document it if it recurs.
- §6 `docker compose -f … up -d --build` also starts the `demo` service (nginx on 5173); naming `askfolio` restarts the service alone, which matters when the owner runs their own site container beside it.
- §6 builds `askfolio:local` with an empty revision label while §8 builds `askfolio:<version>` with the revision: two builds of the same layers; correct, but the guide does not say the local image is not the one `push` checks.
- §7 asks for the targeted cases file at `<workspace>/eval/<name>.yaml`; this run kept it outside the workspace at the supervisor's instruction (the workspace's `eval/` was not to be modified), so it is not kept for the next card change.
- §7's full-set rule for a new `card-<tier>@<n>`: not applied, by the owner's exception of 2026-11-24 (S100 (d)).

**Left for the owner.** The production push needs the owner's explicit approval, asked with: the six card diffs above (provenance line only), the targeted eval 11/11 and its cost, and the dry-run plan (six `changed`, new base image revision `03d341b`). Then, per the Verification block, `CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" askfolio push --target fly:$BACKLOG_FLY_APP` with `ASKFOLIO_PUBLIC_URL` set, `fly auth whoami` first (the dry run does not check the login), the health check, and the chat turn. Status stays `todo`.

### Review (independent reviewer, read-only, 2026-11-24)
No blocker before the owner's approval. The five acceptance criteria are confirmed for what could be checked before a push: the six `card.json` equal the references, the backup and the build records production was built from; the six pins agree across both locks and both manifests; of the 995 snapshot files, 13 differ in content from the backup (the manifest, six `meta.json`, line 3 of six `CARD.md`); `social-media-coach` holds only `CARD.md` and `meta.json` in the snapshot, the local target and the dry-run archive, and no file of it is found elsewhere by content hash; the eval report says 11 of 11 against snapshot `20261124T194858Z` on `http://localhost:8787`; the Fly entry of `push-state.json` is the backup's. The owner image itself is not assembled before the push: rule 8 is confirmed on its inputs (the archive and the generated Dockerfile).

Findings, arbitrated by the supervisor:
- The two imprecise sentences of these notes (the lock diff, "production still runs") are corrected above.
- `askfolio:local`, the image the compose stack runs, has an empty revision label; `askfolio:0.1.0`, built from the same layers, carries `03d341b…`, and it is the base image of the push. No action.
- Rebuilding changed host permission bits in the workspace snapshot (project files 0755 to 0644); the outgoing archive has the intended root-owned 0444 files and 0555 directories. No action.
- Two answers of the eval about `social-media-coach` say "the card" where the system prompt asks for "the project's documentation", and one says "the code itself is not public", which the card does not establish (it establishes that only the summary is available here). No path, no client name, no code, no file listing in the answers. This is the runtime agent's wording, unchanged by tasks 47 and 48; noted as a follow-up for the owner, not a blocker.
- `docs/12` §4.2 (a `previous-card.json` is not resubmitted unchanged) stands: copying the cards back was a one-off, right here because the prepared `input.json` and `card.schema.json` are byte-identical to the backup's and the prompt lost only a delivery no card used.
- The weakest eval case is the one of `oc-lettings` (two words expected); its answer is accurate.

### Approval and production push (2026-11-25)
- Approval: the supervisor asked the owner in chat, with the card diffs (the provenance line of each `CARD.md`), the eval scorecard (11 of 11, about 0.026 USD), the dry-run plan and the reviewer's verdict: "M'autorises-tu à lancer maintenant le push en production de ce qui est prêt ?" The owner answered "Oui" on 2026-11-25.
- Before the push, `fly auth whoami` succeeded and `fly status -a redacted-fly-app` named image `20261106T183441Z-f2ef923d` (machine version 10).
- `CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" node packages/cli/dist/bin.js push --target fly:redacted-fly-app --workspace /home/dayrise/Repos/askfolio-owner`, run on the host by the supervisor: exit 0; owner image `registry.fly.io/redacted-fly-app:20261125T040453Z-4737dbfc` built on `askfolio:0.1.0` (revision `03d341b…`) and deployed in 36.7 s; the command's own check printed `✔ health: snapshot 20261124T194858Z, state ok`.
- After the push: `GET https://redacted-fly-app.fly.dev/v1/health` returns version `0.1.0`, snapshot `20261124T194858Z`, `budget: ok`, `state: ok`; `fly status` names the new image, machine version 11; the `fly:redacted-fly-app` entry of `push-state.json` records push `20261125T040453Z-4737dbfc` with that snapshot and base revision.
- Rule 8 in the owner image: its `snapshot.tar` has the SHA-256 the dry-run archive had (`5ad0ba32…`, `push.json` of both outgoing directories), the archive the reviewer listed entry by entry; the image is that archive added to `askfolio:0.1.0`. The image itself was not opened: its tag is not kept locally after the deploy.
- The chat turn in one project scope was not done, and is put off until the portfolio is published with the assistant (the owner's decision, 2026-11-27). Production accepts a session only with a real Turnstile token from a browser on its one allowed origin, `https://dayrisea.github.io` (task 28b), and the page published there does not embed the assistant yet: checked on 2026-11-27, it references neither the widget, the client nor Turnstile; the integration exists in the owner's local copy of the site only. A turn on the local site against the local stack would exercise the same code and snapshot the eval above already covers, not production. What the health check does not prove (Turnstile, the provider key, a write to Convex) is what this release did not change: no configuration, no secret and no Convex function differs from the previous deployment. The method of task 28b (a hosts entry and a local certificate for the portfolio's address) stays available if a check is wanted before publication.
- To go back: redeploy image `20261106T183441Z-f2ef923d` (`docs/07` §3.8); the workspace of before is in `/home/dayrise/Repos/askfolio-owner.backup-task48/`.

### Follow-ups
- One chat turn against production, at the latest when the portfolio is published with the assistant (above).
- The wording of the runtime agent about a `summary-only` project (the review above): "the card", and "the code itself is not public".
- The owner's inputs to a card (`card.role`, `card.context`, `card.facts`) are too short for what the owner wants to say about training projects (their goal, the skills they validate, what the school provided); to be reviewed with the length rules of the card schema in a task of its own, before the cards of the four training projects are rewritten.
- `docs/12` does not describe putting unchanged cards back after a prompt version bump; left as it is (a one-off, the review above).
- 2026-11-29: what remains of these follow-ups is carried by open tasks: the production chat turn by task 55, the wording of the runtime agent by task 54, the cards put back after a prompt version bump by task 53; the owner's inputs to a card were tasks 49 and 50.
