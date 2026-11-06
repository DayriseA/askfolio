# 28 — Production deployment: Convex and Fly
**Status:** done
**Depends on:** 27a, 27b, 27c, 27d, 27e
**Human required:** yes, only for the owner's go-ahead right before the first production command runs, and for the browser checks and the manual Fly trial, which the owner does or watches. Everything else runs as for an agent task. Uses R1, R2, R4, R5 and R8 from task 02 and R3 production and R6 from task 24; the first deployment ships the profile drafted from the owner's CV in task 27e (owner decision, superseding task 24's).
**Size:** M
## Goal
The deployment kit proven locally in tasks 25 to 27 is run against production once: the Convex functions deployed to the R8 production deployment and the owner image deployed to the owner's Fly app, both by one `askfolio push --target fly:<app>`, whose first deploy creates the single stateless machine. Health, refusals, the machine and its metadata, suspend and resume, `log export` from production, the browser checks on the real portfolio origin and the manual Fly trial are checked.
## Governing documents
- `docs/06-security-and-abuse.md` §7 (image, no volume, memory, process), §7.1 (Convex secret, deploy key), §8 (secrets, rotation), §11 (incident playbook)
- `docs/10-configuration-reference.md` §2.7, §4 (Convex environment, `CONVEX_DEPLOY_KEY`, region expression), §6 (Fly secrets, `[env]`), §7
- `docs/07-maintainer-cli.md` §1.3, §2.6 (Fly target), §2.8 (`log export`), §3.1 (first setup, steps 6-9: Convex project, Fly app without volume, first deploy creates the machine, placement), §3.7, §3.8 (rollback), §3.10 (region runbook), §4
- `docs/04-snapshot-and-manifest.md` §9.1 (owner image, private registry only)
- `docs/05-agent-runtime.md` §8.3 (deploy order and compatibility), §8.4 (retention), §8.5 (degraded mode), §10 (snapshot loading)
- `docs/08-widget.md` §14 (integration, CSP), `docs/03-api-contract.md` §9 (`state` in health)
- `docs/02-architecture.md` §5.3, §11, `docs/decisions/D18-fly-io-machines-hosting.md`, `D03-owner-built-snapshot-shipped-in-image.md`, `D19-convex-state-store.md`
- `docs/11-roadmap.md` §1.6 (manual Fly trial)
- `AGENTS.md` rules 3, 4, 8, 12, 15, 17
- `00-spec-feedback.md` S38 (testing production), S55 (Convex CLI from the installed package)
## Scope
### In
- Go-ahead: the owner confirms in chat, after reviewing task 27's acceptance checklist, that the production deployment may run. Nothing below runs before it.
- Pre-checks (host): `node working_docs/backlog/readiness/check.mjs R4 R8 prod` passes; the generic image `askfolio:<version>` of task 25 is rebuilt from the current `dev` (`docker build -f deploy/Dockerfile -t askfolio:<version> .`); `$BACKLOG_OWNER_WORKSPACE/fly.toml` (written in task 25) still has the production `[env]` values; `push --target fly:$BACKLOG_FLY_APP --dry-run` shows the plan.
- `fly secrets set` (staged when the app has no machine yet) for `ASKFOLIO_LLM_API_KEY`, `ASKFOLIO_JUDGE_API_KEY`, `ASKFOLIO_TURNSTILE_SECRET` (production), `ASKFOLIO_SESSION_SECRET` (generated, at least 32 characters, never written to disk or printed), `ASKFOLIO_STATE_SECRET` (= `BACKLOG_PROD_STATE_SECRET`, equal to the Convex variable checked by R8).
- `CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" askfolio push --target fly:$BACKLOG_FLY_APP` from the owner workspace with `ASKFOLIO_PUBLIC_URL` set: Convex functions first, then the owner image; the first deploy creates the machine in `cdg` (`docs/07` §3.1 steps 8-9; if Paris has no capacity, follow step 9 and record what was done).
- The checks of the acceptance criteria; then `log export` from production; the guest's memory (`fly ssh console -C "grep -E 'MemTotal|MemAvailable' /proc/meminfo"`) compared with the budget of `docs/06` §7, and `/snapshot` modes in the deployed image (`fly ssh console -C "stat -c '%a %U' /snapshot /snapshot/index.md /snapshot/projects"`).
- With the owner: integrate the widget into the portfolio per `docs/08` §14 with its CSP entries; check Turnstile with the real keys on the portfolio origin, health and a conversation against the Fly app, from the browser (S38).
- With the owner, the manual Fly trial of `docs/11` §1.6: suspend and resume; a deploy of a new owner image; a rollback to the previous image (`docs/07` §3.8); the region runbook (`docs/07` §3.10: `fly machine clone <id> --region cdg,eu`, check that the clone keeps `fly_platform_version`, destroy the original, a later `push` still updates the clone); degraded mode with Convex unreachable (for example a wrong `ASKFOLIO_STATE_SECRET` set with `fly secrets set`, then restored), health `state` going `degraded` and back to `ok`; the hourly `retention` cron visible in the production deployment's dashboard (`docs/05` §8.4).
### Out (explicitly deferred to which task)
- Publication of `@askfolio/widget` to npm and as a GitHub release asset (S39) and the merge of `dev` into `main`: the owner, after this task.
- The owner's refinement of the profile drafted from their CV in task 27e: the owner, later, through `askfolio build` and `askfolio push`.
- Moved to task 28b (owner decision of 2026-11-03): the portfolio integration with its CSP entries (runbook O2), the browser checks with the real Turnstile key, the conversations and the PDF analysis with the resident set and `log export` after them (O3), the `retention` cron seen in the Convex dashboard (O4 (f)), and the CSP `style-src` follow-up.
## Deliverables
- Execution notes with every command's outcome (no secret), the machine id and region, the release image references, the latencies measured, the memory read on the machine, and what the owner checked in the browser and in the Fly trial.
- Fixes to `push` (task 12 code) or to the deployment kit if the real deployment needs them, each with its test.
## Acceptance criteria
1. The push output shows the state step (Convex) before the image step, both done; `curl -s $ASKFOLIO_PUBLIC_URL/v1/health` returns the pushed version, `budget: "ok"`, `state: "ok"`; `POST /v1/sessions` with the dummy token and an allowed origin returns `403 turnstile_failed` (the production secret is active); an unlisted origin returns `403 origin_not_allowed`.
2. `fly machine list` shows exactly one machine (region recorded), `fly volumes list` none, and `fly machine status <id> -d` shows `fly_platform_version` in the metadata (the machine is managed by `fly deploy`); `fly releases -a <app> --image` lists `registry.fly.io/<app>:<pushId>`.
3. After at least 10 minutes without traffic (or `fly machine suspend` where available), the machine state is `suspended`; the next health request succeeds and its latency is recorded; after `fly machine restart` the snapshot version is unchanged (it comes from the image) and health still reports `state: "ok"`.
4. `log export` with `ASKFOLIO_STATE_URL=$BACKLOG_CONVEX_PROD_URL` and `ASKFOLIO_STATE_SECRET=$BACKLOG_PROD_STATE_SECRET` prints a JSON array and exits 0; a second `push` without change prints `nothing to push`.
5. In the deployed image `/snapshot` is `555 root` and its files `444 root`; the guest's `MemTotal` and the service's resident set after a PDF analysis are recorded against the `docs/06` §7 budget.
6. The owner's browser checks and the manual Fly trial items of Scope are each recorded as done, with their outcome.
7. No secret value appears in `fly.toml`, the repository, or command output pasted into execution notes; `git status --porcelain` shows no `fly.toml`, `.env*` or `snapshot/`.
## Verification
All on the host (Docker, flyctl, owner workspace), after `pnpm install --frozen-lockfile && pnpm build`, and only after the owner's go-ahead. Never print a secret: the values come from `.env` and `.env.backlog`, and the session secret is generated inline and never echoed.
```bash
set -a; . ./.env; . ./.env.backlog; set +a
node working_docs/backlog/readiness/check.mjs R4 R8 prod
version=$(node -p "require('./packages/cli/package.json').version") && docker build -f deploy/Dockerfile -t "askfolio:$version" .
node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --workspace "$BACKLOG_OWNER_WORKSPACE" --dry-run; echo "exit=$?"   # 0

# Secrets, staged (the app has no machine yet; applied by the first deploy). Output names only.
fly secrets set --stage -a "$BACKLOG_FLY_APP" \
  ASKFOLIO_LLM_API_KEY="$ASKFOLIO_LLM_API_KEY" \
  ASKFOLIO_JUDGE_API_KEY="$ASKFOLIO_JUDGE_API_KEY" \
  ASKFOLIO_TURNSTILE_SECRET="$BACKLOG_PROD_TURNSTILE_SECRET" \
  ASKFOLIO_SESSION_SECRET="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(48).toString("base64"))')" \
  ASKFOLIO_STATE_SECRET="$BACKLOG_PROD_STATE_SECRET" >/dev/null && echo "secrets staged"
fly secrets list -a "$BACKLOG_FLY_APP"   # names and digests only

# The production push: the deploy key is set for this one command only.
CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --workspace "$BACKLOG_OWNER_WORKSPACE"; echo "exit=$?"   # 0, state step before image step

# Criterion 1: health and the two refusals.
curl -s "$ASKFOLIO_PUBLIC_URL/v1/health"   # pushed version, budget ok, state ok
origin="${BACKLOG_PROD_ALLOWED_ORIGINS%%,*}"
curl -s -w ' %{http_code}\n' -X POST "$ASKFOLIO_PUBLIC_URL/v1/sessions" -H "Origin: $origin" -H 'Content-Type: application/json' -d '{"turnstileToken":"XXXX.DUMMY.TOKEN.XXXX"}'   # 403 turnstile_failed
curl -s -w ' %{http_code}\n' -X POST "$ASKFOLIO_PUBLIC_URL/v1/sessions" -H 'Origin: https://not-allowed.example' -H 'Content-Type: application/json' -d '{"turnstileToken":"XXXX.DUMMY.TOKEN.XXXX"}'   # 403 origin_not_allowed

# Criterion 2: one machine, no volume, managed by fly deploy, release image.
fly machine list -a "$BACKLOG_FLY_APP"; fly volumes list -a "$BACKLOG_FLY_APP"
id=$(fly machine list -a "$BACKLOG_FLY_APP" --json | node -e 'const m=JSON.parse(require("fs").readFileSync(0,"utf8"));if(m.length!==1)process.exit(1);console.log(m[0].id)')
fly machine status "$id" -d -a "$BACKLOG_FLY_APP" | grep -E 'fly_platform_version|fly_process_group'
fly releases -a "$BACKLOG_FLY_APP" --image   # registry.fly.io/<app>:<pushId>

# Criterion 3: suspend, resume latency, restart.
fly machine suspend "$id" -a "$BACKLOG_FLY_APP" && sleep 10 && fly machine status "$id" -a "$BACKLOG_FLY_APP" | grep -i state   # suspended
curl -s -o /dev/null -w 'resume: %{http_code} in %{time_total} s\n' "$ASKFOLIO_PUBLIC_URL/v1/health"
fly machine restart "$id" -a "$BACKLOG_FLY_APP" && sleep 10 && curl -s "$ASKFOLIO_PUBLIC_URL/v1/health"   # same snapshot version, state ok

# Criterion 4: production log and an unchanged second push.
ASKFOLIO_STATE_URL="$BACKLOG_CONVEX_PROD_URL" ASKFOLIO_STATE_SECRET="$BACKLOG_PROD_STATE_SECRET" node packages/cli/dist/bin.js log export --format json | head -c 400; echo " exit=${PIPESTATUS[0]}"
CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --workspace "$BACKLOG_OWNER_WORKSPACE"   # nothing to push

# Criterion 5: snapshot modes and memory on the machine (after one PDF analysis from the portfolio).
fly ssh console -a "$BACKLOG_FLY_APP" -C "stat -c '%a %U %n' /snapshot /snapshot/index.md /snapshot/projects"
fly ssh console -a "$BACKLOG_FLY_APP" -C "grep -E 'MemTotal|MemAvailable' /proc/meminfo"
fly ssh console -a "$BACKLOG_FLY_APP" -C "sh -c 'for p in /proc/[0-9]*; do grep -q \"dist/main.js\" \$p/cmdline 2>/dev/null && grep -E \"VmRSS|VmHWM|RssAnon|RssFile\" \$p/status; done'"

# Criterion 7
git status --porcelain | grep -E '\.env|fly\.toml|^.. snapshot/' && echo LEAK || echo clean
```
## Notes for the implementer
- The production deploy key is set for the `push` command only, never exported by a file (README "Working rules"). This is the only task that deploys Convex functions to production.
- `docs/07` §2.6 lists "the Convex CLI deploys correctly from an installed `@askfolio/state` package directory" as not verified: this task verifies it live (S55); record the result, and fix `push` (task 12 code) if needed.
- To verify (first relied on here): `fly secrets set --stage` on an app without any machine (secrets applied at the first deploy); check the installed flyctl help and record what was used. Fallback if staging is unavailable or refused: run the first `push` anyway (the machine starts, fails the production configuration check and exits, so the health check of `push` warns), then `fly secrets set` the values (which restarts the machine with them) and run `push --force` once more; record it.
- S38: agents verify production through health, the session refusal with the dummy token, `fly releases`, the machine metadata and `log export` from Convex; the browser checks of production are the owner's, on the portfolio.
- Rollback path if the deployment misbehaves (`docs/07` §3.8): `fly releases -a <app> --image`, then `fly deploy -a <app> -c <workspace>/fly.toml --image registry.fly.io/<app>:<previous pushId> --ha=false`; record what was done. The region runbook creates a second machine for a while: run it only within the manual trial, with the owner, and destroy the original afterwards.
- Fly costs: one shared-cpu-1x 512 MB machine with suspend, about 1 USD a month (D18), no volume. Convex stays on the Free plan. Do not create additional machines.
## Execution notes
- Go-ahead: the owner confirmed in chat on 2026-11-02 ("Oui, déploie"), relayed by the supervising agent. This is the go-ahead bullet of Scope.
- Session 1 (2026-11-02, agent, automated part only) stopped at the Fly login: **blocked**, see "Blocker". Nothing was changed on Fly or in the Convex production deployment. No secret was staged, nothing was pushed and no machine exists. The only production calls were the read-only ones of `check.mjs` (Convex environment listing, Turnstile siteverify with the dummy token).

### Pre-checks (host, after `pnpm install --frozen-lockfile && pnpm build`)
- `check.mjs R4 R8 prod`: exit 1, 16 PASS, 4 FAIL. R8 (both deployments, keys, state secrets equal to the Convex variables, separation) and `prod` (`R3/prod-site-key`, `R3/siteverify-prod`, `R6/allowed-origins` = `https://dayrisea.github.io`) all pass. The four FAIL are `R4/whoami`, `R4/app-status`, `R4/no-volume` and `R4/machines`, each with `Error: no access token available. Please login with 'flyctl auth login'`. `LOG_LEVEL=debug fly auth whoami` gives the cause: `token expired (731h27m since login, timeout is 720h0m0s)`. flyctl v0.4.111 ends its session 30 days after `fly auth login`. PowerShell gives the same result, so the shell is not the cause.
- Generic image: `docker build -f deploy/Dockerfile -t askfolio:0.1.0 .` exit 0 from this branch (`sha256:55418f0b8006…`, label `org.opencontainers.image.version` `0.1.0` = CLI version).
- `$BACKLOG_OWNER_WORKSPACE/fly.toml` (task 25) checks out:
  - `app = "redacted-fly-app"`, `primary_region = "cdg"`;
  - `ASKFOLIO_ENV = "production"`, `ASKFOLIO_STATE_URL` = `BACKLOG_CONVEX_PROD_URL`, `ASKFOLIO_ALLOWED_ORIGINS` = `BACKLOG_PROD_ALLOWED_ORIGINS`, `ASKFOLIO_TURNSTILE_SITE_KEY` = `BACKLOG_PROD_TURNSTILE_SITE_KEY` (production, not a test key);
  - `auto_stop_machines = "suspend"`, `min_machines_running = 0`, `shared-cpu-1x` with `512mb`, `kill_timeout = 30`;
  - sections `[build]`, `[env]`, `[http_service]` and `[[vm]]` only: no `[[mounts]]`. The words "secret" and "mounts" appear only in the header comments, and no secret value is in the file.
- Snapshot: `askfolio build --workspace $BACKLOG_OWNER_WORKSPACE` exit 0, `checkout-surge`, `repos-backup` and `hg-poc` `reused`, 0 cards changed (no paid call). Manifest `builtAt` `2026-11-02T22:14:37Z`, so snapshot `20261102T221437Z`, with the task 27e profile.
- `push --target fly:redacted-fly-app --dry-run`: exit 0. Plan: three projects `new` (no `fly:` push recorded yet). `snapshot.tar` 8.2 MiB. Outgoing directory `20261102T221439Z-9eb29a8b` kept; nothing deployed.
- flyctl help (v0.4.111, read locally): `fly secrets set --stage` "Set secrets but skip deployment for machine apps". The staged form of Verification is therefore available. It is not yet verified on an app without a machine.

### Fix to `push` (task 12 code): the flyctl login is checked before anything is deployed
- Found by the expired login. `docs/07` §1.3 lists "flyctl … logged in, checked with `fly auth whoami --json`" as a prerequisite, but `push` never ran that check. With an expired login it would have run `convex deploy` against production and only then failed at `fly deploy`. The Convex functions are backward compatible, so that is harmless, but it is a half-done production push.
- `packages/cli/src/push/target-fly.ts`: new `checkFlyLogin` runs `fly auth whoami --json` (`fly`, else `flyctl`), output captured and never printed (it names the account). It runs after the base-image version check and before `convex deploy` (`commands/push.ts`). A non-zero exit is `deploy_failed` at the image deploy step: "… flyctl is not logged in; run fly auth login, then push again (nothing was deployed)". Neither binary found gives the existing "neither fly nor flyctl" message, now also before Convex. `--dry-run` does not run it.
- Tests: `packages/cli/test/push/fly.test.ts`, 15 tests. Changes: the sequence is now `docker`, `whoami`, `convex`, `fly`; the whoami arguments are exact and its output is captured; the failing-step table gains a `whoami` row (exit 9, nothing recorded, outgoing kept, no Convex call); a new test with an expired-login stderr checks exit 9, the message, no Convex call, no push state, and the account e-mail never printed; the missing-tools test now also covers neither `fly` nor `flyctl`. `fixture.ts`: `callName` shared by `names()` and the tests.
- Docs: `docs/07` §2.6 step 1, one "Decision (this document):" sentence.
- Baseline in the dev container: lint, typecheck, test (shared 279, state 273, widget 219, cli 554 with 2 new, service 808) and build all pass. Host CLI rebuilt (`pnpm --filter @askfolio/cli build`) before the build and the dry run above.

### Blocker (resolved)
- The flyctl session on the owner's machine had expired, so every Fly command failed, read-only ones included. Logging in is the owner's action, and the status was set to `blocked`.
- Resolved the same day: the owner ran `fly auth login`, the supervisor confirmed `fly auth whoami`, and the status went back to `in-progress`. Session 2 below ran the Resume steps.

### Session 2 (2026-11-02, agent): production deployment and the automated checks
- Readiness: `check.mjs R4 R8 prod` exit 0, 20 PASS, 0 FAIL (logged in, app present, no volume, no machine yet).
- Secrets: the staged `fly secrets set --stage` command of Verification, unchanged, printed `secrets staged`; the session secret was generated inline and never written or printed. `fly secrets list`: `ASKFOLIO_JUDGE_API_KEY`, `ASKFOLIO_LLM_API_KEY`, `ASKFOLIO_SESSION_SECRET`, `ASKFOLIO_STATE_SECRET` and `ASKFOLIO_TURNSTILE_SECRET`, each `Staged`. This verifies `--stage` on an app without a machine: the first deploy applied them, as the healthy start below shows. The fallback was not needed.
- First push (`CONVEX_DEPLOY_KEY` on that command only, host CLI with the login check): exit 9 after 9 s.
  - The state step passed first: `Deployed Convex functions to https://redacted-convex-prod.eu-west-1.convex.cloud`, the first deploy to production, adding the 14 indexes of the schema.
  - The image step failed: flyctl printed `ignoring …\outgoing\<pushId>\Dockerfile, and using …\askfolio-owner\Dockerfile (from …\fly.toml)`, then `dockerfile '…\askfolio-owner\Dockerfile' not found`.
  - Cause: the `[build] dockerfile = "Dockerfile"` section that task 25 put in `deploy/fly.toml.example`, and so in the workspace copy. flyctl prefers it to `--dockerfile` and resolves it against the directory of `fly.toml`. Task 25's dry run never ran `fly deploy`, so it could not show this.
  - Nothing reached Fly: no machine, no release. `push-state.json` was not updated, and the Convex functions are the ones the retry deploys again.
- Fix (deployment kit): the `[build]` section is removed from `deploy/fly.toml.example` and replaced by a comment saying why. The same edit went into `$BACKLOG_OWNER_WORKSPACE/fly.toml`, outside the repository; a backup of it is in the session's scratchpad. The file now has `[env]`, `[http_service]` and `[[vm]]` only.
  - Tests: `packages/service/test/image.test.ts` gains `deploy/fly.toml.example` checks: `cdg`, no `[[mounts]]`, suspend, 512 MB, and no `[build]` section or `dockerfile`, `image` or `builder` key (13 tests, 2 new).
  - Docs: `docs/07` §2.6 step 3, one "Decision (this document):" sentence.
- Second push: exit 0 in 53 s. `Deploying state functions (convex deploy)… done (2.6 s)` came before `Building and deploying owner image (fly deploy --local-only)… done (47.1 s)`, then `✔ health: snapshot 20261102T221437Z, state ok`. Image `registry.fly.io/redacted-fly-app:20261102T222750Z-141fa1ed` (529 MB as Fly reports it, digest `sha256:1395697e…`). flyctl allocated a dedicated IPv6 and a shared IPv4 and printed `create 1 "app" machine`, `Machine redacted-machine-2 [app] was created`. The first deploy placed it in `cdg`, so `docs/07` §3.1 step 9 was not needed.
- Criterion 1:
  - `GET /v1/health`: `{"version":"0.1.0","snapshot":{"version":"20261102T221437Z","formatVersion":1},"budget":"ok","state":"ok","turnstileSiteKey":"0x4A…"}`, the production site key;
  - `POST /v1/sessions` with the dummy token and `Origin: https://dayrisea.github.io`: `403 turnstile_failed`, so the production secret is active;
  - with `Origin: https://not-allowed.example`: `403 origin_not_allowed`.
- Criterion 2:
  - `fly machine list`: exactly one machine, `redacted-machine-2` (`red-thunder-6355`), `started`, region `cdg`, process group `app`, `shared-cpu-1x:512MB`, no volume;
  - `fly volumes list`: none;
  - `fly machine status redacted-machine-2 -d`: `fly_platform_version` `v2`, `fly_process_group` `app`, `memory_mb` 512, the image above;
  - `fly releases --image`: one release, `v1` `complete`, `registry.fly.io/redacted-fly-app:20261102T222750Z-141fa1ed`.
- Criterion 4:
  - `log export --format json` against production: `[]`, exit 0. The log is empty because no conversation has run yet;
  - a second `push` without change: the three projects `unchanged`, `nothing to push`, exit 0.
- Criterion 5:
  - snapshot (`fly ssh console`): `555 root /snapshot`, `444 root /snapshot/index.md`, `555 root /snapshot/projects`. Of the 809 files, 0 are not root-owned and 0 are not `0444`; 0 directories are not `0555`;
  - the service runs as uid 1000 (`node dist/main.js`, pid 594).
- Memory on the machine:
  - `MemTotal` 472 556 kB (461.5 MiB), so the guest kernel and Fly's reservation take about 51 MiB, not the 32 the budget assumed. `MemFree` 246 328 kB, `MemAvailable` 339 184 kB (331 MiB) at idle;
  - the idle service: VmRSS 111 436 kB (109 MiB), VmHWM 131 536 kB, RssAnon 53 564 kB, RssFile 57 872 kB;
  - budget redone in `docs/06` §7 and `docs/10` §2.6 with the measured 51: about 492 of 512, margin about 20 MiB instead of 40 (a "Decision (this document):" in §7). The resident set after a PDF analysis waits for O3.
- Latencies (Paris, the machine warm):
  - `GET /v1/health`: 0.077 to 0.184 s total over 5 requests (TCP connect 0.028 to 0.059 s);
  - the session refusal: 0.238 s (it includes the siteverify call).
  - The resume after suspend is criterion 3 and belongs to the owner's trial, O4 (a).
- Machine log (`fly logs --no-tail`): `snapshot loaded`, `state kept in Convex`, `askfolio service listening`, `request`, and two `Turnstile token refused` (the dummy token). Nothing at `warn` or `error`.
- S55: the live production deploy works from the workspace's `@askfolio/state` package directory, resolved by `push`. A deploy from a package installed from a registry is still not verified (`docs/07` §2.6), since nothing is published yet.
- Paid model calls: none.

### Resume (agent, after `fly auth login`; the commands of Verification, from the repository root in Git Bash). Done in session 2.
1. `set -a; . ./.env; . ./.env.backlog; set +a`; `check.mjs R4 R8 prod` must pass (20 PASS). Rebuild `askfolio:0.1.0` only if the branch changed since this session.
2. The staged `fly secrets set --stage -a "$BACKLOG_FLY_APP" …` line of Verification, unchanged: the session secret is generated inline and the output goes to `/dev/null`. Then `fly secrets list` (names and digests). If `--stage` is refused on an app without a machine, use the fallback of "Notes for the implementer".
3. `CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --workspace "$BACKLOG_OWNER_WORKSPACE"` (`ASKFOLIO_PUBLIC_URL` comes from `.env.backlog`). Expected output: `Deploying state functions` before `Building and deploying owner image`, then `✔ health`. If Paris has no capacity, follow `docs/07` §3.1 step 9 and record it.
4. Criteria 1, 2 and 4 and the `fly ssh console` lines of criterion 5, as Verification writes them: health, the two refusals, the machine, volumes and metadata, `fly releases --image`, `log export`, the second push (`nothing to push`), `/snapshot` modes, `MemTotal` and `MemAvailable`, and the service's VmRSS and VmHWM. Health latency: `curl -s -o /dev/null -w '%{time_total}\n'`, warm and after a resume. The resident set "after a PDF analysis" needs a real conversation, so it waits for the owner's step O3.

### Owner runbook (what the owner does, and what the agent runs with them)
- O1. Done in session 2: the owner logged in; the deployment and automated checks are recorded above. Production now (after O4 (d)): `https://redacted-fly-app.fly.dev`, machine `redacted-machine-1` (the clone; the first machine `redacted-machine-2` is destroyed) in `cdg`, release `v7` (after the degraded-mode check, see Follow-ups), image `registry.fly.io/redacted-fly-app:20261102T223708Z-c3651355`, snapshot `20261102T221437Z`.
- O2. Portfolio integration (`dayrisea.github.io`, the owner's site repository; `docs/08` §1 and §14). Copy `packages/widget/dist/askfolio-chat.js` of this branch to the site as `/assets/askfolio-chat.js`, then add to the page:

```html
<askfolio-chat service-url="https://redacted-fly-app.fly.dev" scope="all" lang="en"
  contact-url="mailto:<contact e-mail>" privacy-url="/privacy" hide-when-unavailable></askfolio-chat>

<!-- On a project page, one button per scope -->
<button class="ask" data-scope="project:checkout-surge"
  data-draft="What was the hardest technical problem in this project?" hidden>Ask about this project</button>
<button class="ask" data-view="job-offer" hidden>Check my fit with your job offer</button>

<script type="module" async src="/assets/askfolio-chat.js"></script>
<script type="module">
  await customElements.whenDefined("askfolio-chat");
  const chat = document.querySelector("askfolio-chat");
  const buttons = document.querySelectorAll("button.ask");
  const sync = (state) => buttons.forEach((b) => (b.hidden = state === "unavailable" || state === "budget-exhausted"));
  chat.addEventListener("askfolio:statechange", (e) => sync(e.detail.state));
  sync(chat.state);
  buttons.forEach((b) => b.addEventListener("click", () =>
    chat.open({ scope: b.dataset.scope, draft: b.dataset.draft, view: b.dataset.view })));
</script>
```

  CSP (`docs/08` §1), only if the site sets one; on GitHub Pages that means a `<meta http-equiv="Content-Security-Policy">`, since headers cannot be set. Merge these entries into it:

```text
script-src 'self' https://challenges.cloudflare.com;
frame-src https://challenges.cloudflare.com;
connect-src 'self' https://redacted-fly-app.fly.dev;
```

  The second inline `<script type="module">` above also needs to be allowed (a hash, or moving it into a file under `/assets/`). The widget adds a `<style>` element to its shadow root, so a policy with a restrictive `style-src` also blocks the widget's styles: see "Follow-ups". The page also needs the privacy notice of `docs/06` §10, at `privacy-url`.
- O3. Browser checks on `https://dayrisea.github.io` (S38): the launcher appears (health reachable, real site key), and the Turnstile challenge passes, which creates the session. Then one question per scope (`profile`, `project:checkout-surge`, and the private `repos-backup`, which must give a judged answer with no code) and one PDF job-offer analysis. The agent then reads the resident set on the machine (criterion 5) and runs `log export` to see the rows.
- O4. Manual Fly trial (`docs/11` §1.6). The planned commands are below. Session 3 ran (a) to (d) under the owner's standing authorization, without the owner watching. Superseded: (e) was run later by the supervisor (Follow-ups, O4 (e) bullet), and (f) moved to task 28b (Closing):
  - (a) suspend and resume: `fly machine suspend redacted-machine-2 -a redacted-fly-app`, then the status shows `suspended`, then a health request with its latency; `fly machine restart redacted-machine-2 -a redacted-fly-app`, after which health shows the same snapshot version and `state: "ok"` (criterion 3);
  - (b) a new owner image: `askfolio build`, then `push`, which gives a new `pushId` and release `v2` (`push --force` if nothing changed);
  - (c) rollback: `fly releases -a redacted-fly-app --image`, then `fly deploy -a redacted-fly-app -c $BACKLOG_OWNER_WORKSPACE/fly.toml --image registry.fly.io/redacted-fly-app:20261102T222750Z-141fa1ed --ha=false` (the `v1` image, or the pushId before (b) in `fly releases`), health shows the previous snapshot, then `push --force` to return;
  - (d) region runbook (`docs/07` §3.10): `fly machine clone redacted-machine-2 --region cdg,eu -a redacted-fly-app`, then `fly machine status <new id> -d`, which must show `fly_platform_version` and `fly_process_group` (record whether the clone kept them); `fly machine destroy redacted-machine-2 --force -a redacted-fly-app`, after which the runbook and these notes use the clone id; one more `push --force` must update the clone;
  - (e) degraded mode: `fly secrets set ASKFOLIO_STATE_SECRET=<a wrong 32+ character value> -a redacted-fly-app` (generated inline, never printed), health `state: "degraded"`, then the real value restored from `.env.backlog`, health back to `ok` within `ASKFOLIO_STATE_RETRY_MS`;
  - (f) the owner opens the production deployment's Convex dashboard, which shows the hourly `retention` cron (`docs/05` §8.4).
- After O1 to O4: the status goes to `done` once each item is recorded, the independent review is done and the owner validates (task marked "Human required: yes").

### Session 3 (2026-11-02, agent): manual Fly trial, O4 (a) to (d) done, (e) not run in this session, (f) left to the owner
- Superseded for (e) and (f): (e) was run afterwards by the supervisor with the owner's explicit authorization (Follow-ups, O4 (e) bullet); (f) moved to task 28b (Closing). The (e) and (f) bullets below record this session only.
- Context: the supervisor relayed the owner's standing authorization for actions on `redacted-fly-app`, destructive ones included. The owner was not watching, so every outcome is recorded here. No paid model call. flyctl on the host is now v0.5.2 (updated with the owner's login); the machine metadata says `fly_flyctl_version` `0.5.2`.
- (a) Suspend and resume (criterion 3):
  - `fly machine suspend redacted-machine-2`: "is being suspended", and the next `fly machine status` showed `State: suspended`;
  - the first health request after that: `200` in 0.622 s (the resume). Body: snapshot `20261102T221437Z`, `budget` `ok`, `state` `ok`, and the machine `started` again;
  - `fly machine restart redacted-machine-2`: "restarted successfully"; health 10 s later `200` in 0.100 s, same snapshot, `state` `ok`. The snapshot comes from the image.
- (b) New owner image: `push --force`, nothing changed (three projects `unchanged`), exit 0.
  - The state step (2.7 to 3.0 s) ran before the image step (32.4 s), then `✔ health … state ok`;
  - the image is `registry.fly.io/redacted-fly-app:20261102T223355Z-7f1c35fe`, release `v2`;
  - flyctl reported "Updating existing machines … rolling strategy", and the same machine now runs that image.
  - Every push prints, on stderr, `ExperimentalWarning: localStorage is not available because --localstorage-file was not provided` from the Convex CLI under Node 26. It is harmless, and the first production push printed it too.
- (c) Rollback (`docs/07` §3.8):
  - `fly deploy -a redacted-fly-app -c $BACKLOG_OWNER_WORKSPACE/fly.toml --image registry.fly.io/redacted-fly-app:20261102T222750Z-141fa1ed --ha=false`: exit 0, release `v3` with the `v1` image, machine updated in place (no new machine);
  - health `200`, `state` `ok`. The snapshot version is unchanged because both images carry the same snapshot; the switch shows in the machine's image;
  - then `push --force`: exit 0, image `…:20261102T223532Z-5d394454`, release `v4`, the same machine updated.
- (d) Region runbook (`docs/07` §3.10):
  - `fly machine clone redacted-machine-2 --region cdg,eu`: exit 0, clone `redacted-machine-1` (`red-brook-7522`), placed in `cdg` and started, with the same image (pinned by digest);
  - **the clone keeps the managed metadata**: `fly machine status redacted-machine-1 -d` shows `fly_platform_version` `v2` and `fly_process_group` `app`, the same as the original, and `fly_release_version` `4`. This settles the "to verify" of `docs/07` §3.1 step 9 and §3.10 step 3 (flyctl 0.5.2); no `fly machine update -m` was needed;
  - `fly machine destroy redacted-machine-2 --force`: "has been destroyed". `fly machine list`: exactly one machine, `redacted-machine-1`, `cdg`, `started`. Health `200` in 0.118 s;
  - `push --force`: exit 0, image `…:20261102T223708Z-c3651355`, release `v5`. flyctl updated `redacted-machine-1` ("is now in a good state") and created no machine; still one machine, on the `v5` image.
- (e) Degraded mode: **not run, blocked by the permission system**.
  - The command was `fly secrets set -a redacted-fly-app ASKFOLIO_STATE_SECRET="$(node -e '<48 random bytes, base64>')"`, its output to a scratch file;
  - it was denied by the Claude Code auto-mode classifier, reason "Secret-Store Writes", before it ran;
  - no workaround was tried. A read-only check afterwards shows nothing changed: `ASKFOLIO_STATE_SECRET` digest still `2fca6188`, `Deployed`, latest release still `v5`, health `state` `ok`;
  - (superseded: done by the supervisor, see Follow-ups) to finish (e), the owner either runs the step or allows the command, then: health `state: "degraded"`, restore with `fly secrets set -a redacted-fly-app ASKFOLIO_STATE_SECRET="$BACKLOG_PROD_STATE_SECRET"`, health back to `ok`. Each `fly secrets set` restarts the machine, so recovery is seen at startup, not through the background probe.
- (f) Retention cron: the read-only check could not run.
  - `convex function-spec` with the production deploy key answered `You do not have permission to perform this operation (deployment:data:view)`: the least-privilege key of task 24 can deploy but cannot read;
  - the push output confirms that the functions, including `crons.ts`, were deployed (`Deployed Convex functions to https://redacted-convex-prod…`);
  - left to the owner: the production deployment's dashboard, Schedules, Cron jobs, `retention`, hourly at minute 7.
- End state: one machine, `redacted-machine-1` in `cdg`, on the latest image `20261102T223708Z-c3651355` (release `v5` at the end of this session; `v7` after the degraded-mode check, same image); health `200` with `budget` `ok` and `state` `ok`; the five secrets `Deployed`.

### Follow-ups
- CSP and the widget's inline `<style>`: `docs/08` §1 lists `script-src`, `frame-src` and `connect-src` only. The widget's style element (`packages/widget/src/lifecycle.ts`) needs `style-src 'unsafe-inline'`, or a hash, under a policy that restricts styles. The owner's browser check (O2, O3) shows whether this applies to the portfolio. If it does, the CSP sentence of `docs/08` §1 (the open roadmap item "including the CSP entries", `docs/11` §1.7) needs a correction. Not changed here, since it was not observed.
- O4 (e), degraded mode, run by the supervisor after the owner's explicit chat authorization ("Je t'autorise explicitement à modifier temporairement le secret pour tester le mode dégradé"; the classifier had refused the step to the implementing agent). `fly secrets set ASKFOLIO_STATE_SECRET=<random 64 hex, generated inline, never printed>` updated machine `redacted-machine-1`; health then reported `"state":"degraded"` (3 of 3 requests), `budget` `ok`, same snapshot. The real value was restored from `.env.backlog` (`BACKLOG_PROD_STATE_SECRET`): the secret digest is back to `2fca61883485c29b`, health `"state":"ok"` (3 of 3), exactly one machine. Releases (read with `fly releases --image`): `v6` with the wrong secret and `v7` with the real one restored, both on image `registry.fly.io/redacted-fly-app:20261102T223708Z-c3651355`; the machine is on `v7` (`fly_release_version` 7). Both changes went through a machine update, so the degraded state was entered at startup and left on the next start; the in-process recovery path was proven locally in tasks 16, 16a and 27.

### Closing (2026-11-03)
- Owner validation: on 2026-11-03 the owner answered "Oui, continue" to the supervisor's proposal to close task 28 and move the browser-dependent items to a new task 28b. Reason: their portfolio site is not published yet, so no browser on the portfolio origin can produce a real Turnstile token. Everything else in Scope is done and recorded above: the production deployment, the automated checks, and the manual Fly trial (a) to (e).
- Moved to `28b-verify-production.md` (at the time `28b-portfolio-integration.md`, status `blocked`, waiting for the owner's portfolio site to be published): O2, O3, O4 (f) and the CSP `style-src` follow-up. Acceptance criteria 5 (the resident set after a PDF analysis) and 6 (the owner's browser checks) are carried by 28b; criterion 6's Fly trial part is done.
- `acceptance/roadmap-evidence.md` updated: rows 42 and 65 `met` by this task; rows 29 and 70 point to 28b.
- The independent review and the merge into `dev` follow the README "Branching convention".
