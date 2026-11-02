# 28 — Production deployment: Convex and Fly
**Status:** todo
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
