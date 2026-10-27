# 25 — Generic image, compose, Convex and Fly production deployment
**Status:** todo
**Depends on:** 24
**Human required:** no (uses R1, R2, R4, R5 and R8 from task 02, and R3 production and R6 from task 24, which also re-checked R4 and R8 and recorded two owner decisions: the first deployment ships the synthetic profile, and the `pyproject.toml` exclusions of the owner workspace stay)
**Size:** L
## Goal
The deployment kit is complete and proven: a hardened generic service image that contains no owner content and no CLI and carries its version label; a docker compose setup that runs it with the local snapshot mounted read-only and the demo page; `deploy/.env.example` and `deploy/fly.toml.example` final, without volume; and a real production deployment: the Convex functions deployed to the R8 production deployment and the owner image deployed to the owner's Fly app, both by one `askfolio push --target fly:<app>`, whose first deploy creates the single stateless machine. Health, refusals, the machine and its metadata, suspend and resume, and `log export` from production are checked.
## Governing documents
- `docs/06-security-and-abuse.md` §7 (image, user, no volume, memory, process, compose hardening), §7.1 (Convex secret, deploy key), §8 (secrets, rotation)
- `docs/10-configuration-reference.md` §2.7, §4 (Convex environment, `CONVEX_DEPLOY_KEY`, region expression), §6 (`.env.example`, compose, Fly secrets, `[env]`), §7
- `docs/07-maintainer-cli.md` §1.3, §2.6 (Fly target), §2.8 (`log export`), §3.1 (first setup, steps 6-9: Convex project, Fly app without volume, first deploy creates the machine, placement), §3.7, §3.8 (rollback), §3.10 (region runbook), §4
- `docs/04-snapshot-and-manifest.md` §9.1 (owner image, `ADD` of the tar, private registry only)
- `docs/05-agent-runtime.md` §8.3 (deploy order and compatibility), §10 (snapshot loading)
- `docs/02-architecture.md` §5.3, §11, `docs/decisions/D18-fly-io-machines-hosting.md`, `D03-owner-built-snapshot-shipped-in-image.md`, `D19-convex-state-store.md`
- `docs/11-roadmap.md` §1.6
- `AGENTS.md` rules 3, 4, 8, 15, 17
- `00-spec-feedback.md` S15, S17, S38 (testing production), S55
## Scope
### In
- `deploy/Dockerfile`: multi-stage on `node:26-bookworm-slim`; build stage copies the `package.json` of every workspace project (including `packages/state/package.json` and any other manifest listed by `pnpm-workspace.yaml`) before `pnpm install --frozen-lockfile`, then installs and builds the workspace; final stage has the production dependencies of `@askfolio/service` only (with `@askfolio/state` and `@askfolio/shared`), `ripgrep` from Debian, no compilers, git, curl, CLI or owner content; application files owned by root with `0444` files and `0555` directories; `NODE_OPTIONS=--max-old-space-size=384`; `EXPOSE 8787`; starts the service entry built by task 14 (`node packages/service/dist/main.js`, the `start` script of `@askfolio/service`); runs as `node` (uid 1000) with no entrypoint script; `LABEL org.opencontainers.image.version=<workspace version>` from a build argument read from `package.json`; nothing at `/snapshot` (the owner image adds it, `docs/04` §9.1).
- `deploy/docker-compose.yml`: service `askfolio` per `docs/10` §6 (`read_only`, `tmpfs /tmp`, `cap_drop: [ALL]`, `no-new-privileges`, `mem_limit: 512m`, `pids_limit: 128`, `env_file: ../.env`, `../snapshot:/snapshot:ro`, `user: "1000:1000"`, no other writable path), in-memory state by default (`.env` leaves `ASKFOLIO_STATE_URL` empty), and service `demo` (`nginx:1.27-alpine`, `examples/portfolio-demo` read-only on port 5173).
- `deploy/.env.example` final (values of `docs/10` §6) and `deploy/fly.toml.example` final: `app`, `primary_region = "cdg"`, `kill_signal = "SIGTERM"`, `kill_timeout = 30`, `[build]` dockerfile, the `[env]` block of §6 with `ASKFOLIO_STATE_URL`, `[http_service]` `internal_port = 8787`, `force_https = true`, `auto_stop_machines = "suspend"`, `auto_start_machines = true`, `min_machines_running = 0`, `[[vm]]` `size = "shared-cpu-1x"`, `memory = "512mb"`; no `[[mounts]]`; comments: exactly one machine (`fly deploy --ha=false`, by `askfolio push`), copied to the owner workspace as `fly.toml`, region expression `cdg,eu` for the runbook of `docs/07` §3.10.
- Local proof (host): `docker compose -f deploy/docker-compose.yml up -d --build` (generic image), `askfolio push --target local:$PWD/snapshot`, `docker compose restart askfolio`, health, one chat through `scripts/dev/sse-client.mjs`.
- Production proof (host), in this order:
  1. generic image `docker build -f deploy/Dockerfile -t askfolio:<version> .` (the default `--base-image` of `push`);
  2. `$BACKLOG_OWNER_WORKSPACE/fly.toml` from the example with `app = $BACKLOG_FLY_APP`, `ASKFOLIO_STATE_URL = $BACKLOG_CONVEX_PROD_URL`, `ASKFOLIO_ALLOWED_ORIGINS = $BACKLOG_PROD_ALLOWED_ORIGINS`, the production Turnstile site key (outside the repository: it is the owner workspace's file, `docs/07` §1.4);
  3. `fly secrets set` (staged if the app has no machine yet) for `ASKFOLIO_LLM_API_KEY`, `ASKFOLIO_JUDGE_API_KEY`, `ASKFOLIO_TURNSTILE_SECRET` (production), `ASKFOLIO_SESSION_SECRET` (generated, at least 32 characters, never written to disk or printed), `ASKFOLIO_STATE_SECRET` (= `BACKLOG_PROD_STATE_SECRET`, equal to the Convex variable checked by R8);
  4. `CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" askfolio push --target fly:$BACKLOG_FLY_APP` from the owner workspace with `ASKFOLIO_PUBLIC_URL` set: Convex functions first, then the owner image; the first deploy creates the machine in `cdg` (`docs/07` §3.1 steps 8-9; if Paris has no capacity, follow step 9 and record what was done);
  5. the checks of the acceptance criteria; then `log export` from production.
### Out (explicitly deferred to which task)
- Eval runs: 26. Browser-level checks on the real portfolio and the manual Fly trial (rollback to the previous image, region runbook with `fly machine clone --region cdg,eu`, degraded mode with Convex unreachable): 27 checklist (`docs/11` §1.6).
## Deliverables
- `deploy/Dockerfile`, `deploy/docker-compose.yml`, `deploy/.env.example`, `deploy/fly.toml.example`
- `packages/service/test/image.test.ts` or a script asserting the Dockerfile rules that can be checked statically (version label, `USER node`, no `askfolio` binary, no CLI package in the final stage)
## Acceptance criteria
1. `docker build -f deploy/Dockerfile .` succeeds; in the image `rg --version` works; `askfolio`, `git` and `curl` are absent; `id -u` of the service process is 1000; `/app` is not writable by uid 1000; `docker image inspect` shows `org.opencontainers.image.version` equal to the CLI version; the image holds no `/snapshot` content.
2. `docker compose -f deploy/docker-compose.yml up -d` starts both services; health on `localhost:8787` reports `snapshot: null` and `state: "ok"` with an empty `snapshot/`, then the pushed version after `askfolio push --target local:$PWD/snapshot` and a restart.
3. A chat turn through compose completes with `done.status: "ok"`; the container wrote nothing outside `/tmp` (read-only root file system).
4. On Fly: the push output shows the state step (Convex) before the image step, both done; `curl -s $ASKFOLIO_PUBLIC_URL/v1/health` returns the pushed version, `budget: "ok"`, `state: "ok"`; `POST /v1/sessions` with the dummy token and an allowed origin returns `403 turnstile_failed` (the production secret is active); an unlisted origin returns `403 origin_not_allowed`.
5. `fly machine list` shows exactly one machine (region recorded), `fly volumes list` none, and `fly machine status <id> -d` shows `fly_platform_version` in the metadata (the machine is managed by `fly deploy`); `fly releases -a <app> --image` lists `registry.fly.io/<app>:<pushId>`.
6. After at least 10 minutes without traffic (or `fly machine suspend` where available), the machine state is `suspended`; the next health request succeeds and its latency is recorded in execution notes; after `fly machine restart` the snapshot version is unchanged (it comes from the image) and health still reports `state: "ok"`.
7. `log export` with `ASKFOLIO_STATE_URL=$BACKLOG_CONVEX_PROD_URL` and `ASKFOLIO_STATE_SECRET=$BACKLOG_PROD_STATE_SECRET` prints a JSON array and exits 0; a second `push` without change prints `nothing to push`.
8. No secret value appears in `fly.toml`, the repository, or command output pasted into execution notes; `git status --porcelain` shows no `fly.toml`, `.env*` or `snapshot/`.
## Verification
All on the host (Docker, flyctl, owner workspace), after `pnpm install --frozen-lockfile && pnpm build`:
```bash
docker build -f deploy/Dockerfile -t askfolio:local .
docker run --rm --entrypoint sh askfolio:local -c 'rg --version && ! command -v askfolio && ! command -v git && ! command -v curl && id -u'
docker image inspect askfolio:local --format '{{ index .Config.Labels "org.opencontainers.image.version" }}'   # the CLI version
set -a; . ./.env; . ./.env.backlog; set +a
node packages/cli/dist/bin.js push --target "local:$PWD/snapshot" --workspace "$BACKLOG_OWNER_WORKSPACE"
docker compose -f deploy/docker-compose.yml up -d --build && sleep 5 && curl -s localhost:8787/v1/health
node scripts/dev/sse-client.mjs --url http://localhost:8787 --origin http://localhost:5173 --scope profile --message "Summarise the profile."
docker compose -f deploy/docker-compose.yml down
version=$(node -p "require('./packages/cli/package.json').version") && docker build -f deploy/Dockerfile -t "askfolio:$version" .
CONVEX_DEPLOY_KEY="$BACKLOG_CONVEX_PROD_DEPLOY_KEY" node packages/cli/dist/bin.js push --target "fly:$BACKLOG_FLY_APP" --workspace "$BACKLOG_OWNER_WORKSPACE"; echo "exit=$?"   # 0
curl -s "$ASKFOLIO_PUBLIC_URL/v1/health"
fly machine list -a "$BACKLOG_FLY_APP"; fly volumes list -a "$BACKLOG_FLY_APP"; fly releases -a "$BACKLOG_FLY_APP" --image
ASKFOLIO_STATE_URL="$BACKLOG_CONVEX_PROD_URL" ASKFOLIO_STATE_SECRET="$BACKLOG_PROD_STATE_SECRET" node packages/cli/dist/bin.js log export --format json | head -c 400
git status --porcelain | grep -E '\.env|fly\.toml|^.. snapshot/' && echo LEAK || echo clean
```
## Notes for the implementer
- The production deploy key is set for the `push` command only, never exported by a file (README "Working rules"). This is the only task that deploys Convex functions to production.
- `docs/07` §2.6 lists "the Convex CLI deploys correctly from an installed `@askfolio/state` package directory" as not verified: this task verifies it; record the result, and fix `push` (task 12 code) if needed.
- `docs/04` §9.1 rule 2: check that Docker's `ADD` of the reproducible tar keeps `0444`/`0555` and root ownership in the owner image (`fly ssh console -C "stat -c '%a %U' /snapshot/index.md /snapshot/projects"`); if not, apply the documented fallback in `push` and record it.
- To verify (first relied on here): `fly secrets set --stage` on an app without any machine (secrets applied at the first deploy); check the installed flyctl help and record what was used. Fallback if staging is unavailable or refused: run the first `push` anyway (the machine starts, fails the production configuration check and exits, so the health check of `push` warns), then `fly secrets set` the values (which restarts the machine with them) and run `push --force` once more; record it.
- S38: production is verified through health, the session refusal with the dummy token, `fly releases`, the machine metadata and `log export` from Convex; browser checks of production belong to the owner's portfolio (task 27 checklist).
- Compose mounts only `../snapshot`, read-only, and nothing needs to be writable by uid 1000 on Linux hosts. The bind mount needs `snapshot/` to exist: create it empty before the first `up` if `push` has not run yet.
- Rollback path if the deployment misbehaves (`docs/07` §3.8): `fly releases -a <app> --image`, then `fly deploy -a <app> -c <workspace>/fly.toml --image registry.fly.io/<app>:<previous pushId> --ha=false`; record what was done. Do not run the region runbook here (it creates a second machine for a while): the owner runs it in the task 27 manual trial.
- Fly costs: one shared-cpu-1x 512 MB machine with suspend, about 1 USD a month (D18), no volume. Convex stays on the Free plan. Do not create additional machines.
- If the session runs out, split the production proof (criteria 4-7) into `25a`.
## Execution notes
