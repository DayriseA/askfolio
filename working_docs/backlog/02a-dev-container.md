# 02a — Development container
**Status:** done
**Depends on:** 01 (done on the task 02 branch, as part of answering S01)
**Human required:** no
**Size:** S
## Goal
Every development command of the backlog (`pnpm install`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, the "Verification" commands of tasks 03 to 27) runs in a Linux container with real POSIX semantics (directory `fsync`, `0444`/`0555` modes, `O_NOFOLLOW`, symlinks, `SIGTERM`, `rg` subprocess), started by one command that works non-interactively from Git Bash and PowerShell on Windows and from bash on Linux and macOS. This implements the owner's answer to S01 (2026-10-21, hybrid model): agents run on the Windows host and execute all development commands in the container; Windows native is used only for the owner-side CLI checks of S02 and for anything that needs the owner's git credentials or workspace (tasks 11 and 27); the service still runs on Linux only (`deploy/Dockerfile`, unchanged).
## Governing documents
- `AGENTS.md` (Tooling and conventions)
- `00-spec-feedback.md` S01 (execution environment, owner answer of 2026-10-21), S02 (owner CLI natively on Windows), S07 (git version)
- `01-monorepo-scaffolding.md` (workspace layout, `.gitattributes`, `deploy/Dockerfile` base image)
- `docs/decisions/D10-typescript-and-vercel-ai-sdk.md`
## Scope
### In
- A development image on the base family of `deploy/Dockerfile` (`node:26-bookworm-slim`) with the pnpm version of `packageManager`, git, ripgrep, curl, procps, bash and coreutils, running as the non-root `node` user (UID 1000).
- A compose file that bind-mounts the repository at `/workspace`, keeps every `node_modules` of the workspace and the pnpm store on named volumes, and gives `/tmp` a tmpfs.
- A wrapper script that builds the image when needed, runs a command in the container, propagates its exit code, works without a TTY, and opens an interactive shell on request.
- The "Development environment" bullet of `AGENTS.md` and the `deploy/dev/` line of its layout.
### Out (explicitly deferred to which task)
- Any change to `deploy/Dockerfile` or `deploy/docker-compose.yml`: 25.
- The S01 answer text in `00-spec-feedback.md` and the "Working rules" Shell bullet of `README.md`: written by the supervising agent (files under parallel edit).
- Running the owner-side Windows checks of S02: the tasks that build the CLI (07, 08, 12, 27).
## Deliverables
- `deploy/dev/Dockerfile`: development image; build context is `deploy/dev/` only, so no repository file, `.env` or secret enters the image.
- `deploy/dev/compose.yml`: project `askfolio-dev-<hash of the repository path>` (set by the wrapper), service `dev`, bind mount `../..:/workspace`, one named volume per `node_modules` (root, `packages/shared`, `packages/service`, `packages/cli`, `packages/widget`, `examples/portfolio-demo`), pnpm store at `/workspace/node_modules/.pnpm-store` (inside the root volume), tmpfs `/tmp`, `init: true`, ports 8787 and 5173 published only on request.
- `scripts/container.mjs`: the wrapper (Node built-ins only).
- `AGENTS.md`: "Development environment" bullet and layout line.
## Acceptance criteria
1. From the Windows host, `node scripts/container.mjs pnpm install --frozen-lockfile`, then `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` through the wrapper all exit 0, from Git Bash and from PowerShell.
2. The wrapper returns the command's exit code (`-c 'exit 7'` gives 7; an unknown command gives 127) and needs no TTY.
3. In the container: `id -u` is 1000 (`node`); a `0444` file in `/tmp` cannot be written (`EACCES`); symlinks, `O_NOFOLLOW` (`ELOOP`), directory `fsync` and `SIGTERM` behave as on Linux; `rg --version` works; `node --version` is 26.x; `os.tmpdir()` is `/tmp`.
4. The host's own `node_modules` is neither used nor modified by the container, and the host's `pnpm lint` still passes afterwards.
5. The repository seen in the container has LF line endings for every tracked file the host has in LF (`git ls-files --eol`).
6. No `.env` in the image; nothing committed by this task contains a secret.
## Verification
```bash
node scripts/container.mjs build; echo "exit=$?"                           # 0
node scripts/container.mjs pnpm install --frozen-lockfile; echo "exit=$?"  # 0
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'; echo "exit=$?"   # 0
node scripts/container.mjs -c 'exit 7'; echo "exit=$?"                     # 7
node scripts/container.mjs -c 'id -un; node --version; rg --version | head -1; git ls-files --eol | grep "w/crlf"'   # node, v26.x, ripgrep; no CRLF file (see Execution notes)
pnpm lint                                                                   # on the host: still passes
```
## Notes for the implementer
- Rule for every later task: tests that need POSIX file semantics create their files under `os.tmpdir()` (`/tmp`, a tmpfs in the container), never in the repository. `/workspace` is a Windows bind mount (9p, every file `root:root 0777`), where modes, symlinks and `fsync` do not behave as on Linux.
- Git Bash rewrites arguments that start with `/` before Node sees them (`/tmp` becomes `C:/Users/.../Temp`): use `-c '...'` or a script on stdin for commands with absolute paths, or set `MSYS_NO_PATHCONV=1`. The wrapper warns when it sees such an argument.
- Environment variables of the host are not forwarded. Load local configuration inside the container: `node scripts/container.mjs -c 'set -a; . ./.env; set +a; <command>'`.
- Adding a workspace project means adding its `node_modules` named volume in `deploy/dev/compose.yml` and its mount point in `deploy/dev/Dockerfile`; the wrapper refuses to run until both exist.
- Run on the host, not in the container: git, the readiness check script, `docker`/`fly` commands, commands that use `$BACKLOG_OWNER_WORKSPACE` or the owner's git credentials, the S02 Windows checks (README "Working rules", Shell); host-side CLI runs need `pnpm install --frozen-lockfile && pnpm build` on the host first.
## Execution notes
Executed 2026-10-21 on the owner's Windows 11 machine (Docker Desktop 29.9.1, Compose v5.6.0, host Node 26.8.1, pnpm 12.11.2), on branch `backlog/02-readiness-and-autonomy`, as a sub-task of 02 requested by the supervising agent after the owner's S01 answer.

### What was done
- `deploy/dev/Dockerfile`: `node:26-bookworm-slim`, `ca-certificates curl git procps ripgrep` from Debian (git 2.39.5, ripgrep 13.0.0, the same packages as the production runtime stage), pnpm installed with npm from the `PNPM_VERSION` build argument (the wrapper passes the version of `packageManager`), `safe.directory '*'` in the system git configuration (the bind mount appears owned by root, and `git clone . /tmp/x` must work), mount points of the volumes created owned by `node` so that Docker initialises fresh volumes with that owner, `ENTRYPOINT []` (the node image's entrypoint would run an unknown command as a node script), `USER node`, `WORKDIR /workspace`, `BACKLOG_DEV_CONTAINER=1`, `TMPDIR=/tmp`.
- `deploy/dev/compose.yml`: as listed under "Deliverables". Located under `deploy/` next to the service image, in its own directory so that its build context holds nothing but the Dockerfile.
- `scripts/container.mjs`: argv form, `-c '<script>'`, script on stdin, `shell`, `build`, `reset` (removes the volumes), options `--ports` (publishes 8787 and 5173) and `--build`. The image tag is a hash of the Dockerfile and the pnpm version, so a change of either rebuilds on the next run; build output goes to stderr so stdout carries only the command's output; `docker compose --progress quiet run --rm`, with `-T` unless both stdin and stdout are terminals; exit code of the command (128 + n on a signal). Inside the container (`BACKLOG_DEV_CONTAINER=1`) it runs the command directly, so the same invocation works in both places.
- `AGENTS.md`: "Development environment" bullet (Decision (this document), answer to S01) and the `deploy/dev/` layout line.

### Decisions
- `node_modules` strategy: one named volume per `node_modules` directory of the workspace (root and the five workspace projects) mounted over the bind mount. pnpm's `modules-dir` cannot be used (Node resolves only `node_modules`), and `virtual-store-dir` alone would leave the per-package symlink directories on the bind mount. The volumes hide the host's Windows `node_modules` from the container and the container never writes to them; Docker creates the missing mount points as empty directories on the host (`packages/shared/node_modules`, `examples/portfolio-demo/node_modules`), which are gitignored and harmless to the host's pnpm.
- pnpm store: `pnpm_config_store_dir=/workspace/node_modules/.pnpm-store`, inside the root `node_modules` volume. A separate store volume was tried first: hard links cannot cross mount points (pnpm itself then defaulted to the root of the `node_modules` mount), so the store lives on the same volume and pnpm hard-links. Installs in a fresh clone under `/tmp` reuse it by copy.
- User: `node` (UID 1000, fixed by the image, independent of the host user), so `0444`/`0555` are enforced. The host's files appear as `root:root 0777` through the Docker Desktop bind mount, so `node` can write `dist/` in the repository.
- Temporary directory: tmpfs `/tmp` (`exec,mode=1777,size=1g`), `TMPDIR=/tmp`, so `os.tmpdir()` and `mktemp -d` stay inside the container.
- `.env`: never in the image (build context `deploy/dev/` only); readable through the bind mount for the live verification commands with `set -a; . ./.env; set +a` inside the container. No compose `env_file`, so lint, typecheck, test and build run without secrets.
- Line endings: `.gitattributes` keeps the index in LF, but files checked out before it existed were still CRLF in the host's working tree (the owner's git has `core.autocrlf=true`), and the container sees the working tree as is. Every clean tracked file in CRLF was rewritten from the index (`rm <file> && git checkout -- <file>`, no content change for git); `00-spec-feedback.md` and `02-readiness-and-autonomy.md` were left alone because another agent was editing them. Check: `git ls-files --eol | grep w/crlf`.

### Verification
All from the Windows host through the wrapper. First image build about 37 s (pull of the base image included), later runs about 2 s of container start overhead. After `reset` (empty volumes): `pnpm install --frozen-lockfile` exit 0 in 6.4 s (48 packages, Linux Biome binary `@biomejs/cli-linux-x64`); `pnpm lint` exit 0 in 2.2 s; `pnpm typecheck` exit 0 in 2.2 s; `pnpm test` exit 0 in 3.1 s (4 files, 4 tests); `pnpm build` exit 0 in 2.2 s; the baseline chain with `-c` exit 0 in 4.5 s. The same commands work from PowerShell (`node scripts/container.mjs pnpm --version` gives 12.11.2, `-c 'exit 5'` gives 5). Exit codes: `-c 'exit 7'` 7, `bash -c 'exit 3'` 3, unknown command 127, a stdin script ending with `exit 4` 4; `shell` without a terminal exits 2 with a hint. A fresh `git clone -b dev . "$(mktemp -d)/askfolio"` followed by install, lint, typecheck, test and build in the container exits 0. Throwaway POSIX check (not committed), run as a stdin script: `node` UID 1000, Node v26.12.1, ripgrep 13.0.0, `os.tmpdir()` `/tmp`; writing a `0444` file gives `EACCES`, creating a file in a `0555` directory gives `EACCES`, symlink created, opening it with `O_NOFOLLOW` gives `ELOOP`, directory `fsync` succeeds, `kill -TERM` then `wait` gives 143, `rg` finds the file. Host afterwards: `pnpm lint` exit 0 (Windows Biome), host `node_modules/.modules.yaml` still dated 2026-10-20, only `@biomejs/cli-win32-x64` in the host store.

### Independent review fixes
- Host-only commands listed explicitly (README "Working rules" Shell bullet, `AGENTS.md` "Development environment", S01 answer): git; `node working_docs/backlog/readiness/check.mjs` (02, 24); every `docker`, `docker compose` and `fly` command (25-27); every command using `$BACKLOG_OWNER_WORKSPACE` or the owner's git credentials (11, 12, 21, 25, 26, 27, found by grepping the task files); the S02 Windows CLI checks. Host-side CLI runs need their own `pnpm install --frozen-lockfile && pnpm build` on the host.
- The in-container marker is `BACKLOG_DEV_CONTAINER=1` (and the compose variables `BACKLOG_DEV_PNPM_VERSION`, `BACKLOG_DEV_IMAGE_TAG`): an `ASKFOLIO_*` name would trigger the unknown-variable warning of the configuration schema (`docs/10`). `env | grep -c '^ASKFOLIO_'` in the container gives 0.
- The wrapper reads the globs of `pnpm-workspace.yaml` (`dir` or `dir/*`; other patterns are refused) and exits 2 when a workspace project has no `node_modules` volume in `compose.yml` or no mount point in the Dockerfile. Checked with a throwaway `packages/zz-probe/package.json` (exit 2 with the message), removed afterwards.
- Compose project name: `askfolio-dev-<first 8 hex of sha256 of the lower-cased repository path>`, set through `COMPOSE_PROJECT_NAME` by the wrapper (no fixed `name:` in `compose.yml`), so clones and worktrees never share `node_modules` volumes; chosen over a "no worktrees" rule because it costs one line and removes the sharing. Git on the repository still fails inside the container in a worktree (its `.git` file holds a host path): the wrapper warns, and git runs on the host anyway. The old `askfolio-dev_*` volumes were removed.
- After the fixes: image rebuilt, `pnpm install --frozen-lockfile` exit 0 (6 s, fresh volumes `askfolio-dev-68808f85_*`), `pnpm lint && pnpm typecheck && pnpm test && pnpm build` in the container exit 0 (4 s), `-c 'exit 7'` gives 7, host `pnpm lint` exit 0, host `node_modules` unchanged.

### Deviations and follow-ups
- The supervising agent adds the S01 answer to `00-spec-feedback.md` and the Shell rule to the README "Working rules" (files under parallel edit).
- `00-spec-feedback.md` and `02-readiness-and-autonomy.md` are still CRLF in the host working tree; rewrite them from the index once they are committed.
- Bind-mount I/O (9p) is slower than a Linux file system; harmless at this size, to watch when the test suites grow (tests already work in `/tmp`).
- The npm global install reports that pnpm's install scripts were not run (npm `allowScripts`); pnpm 12.11.2 works without them, in this image and in `deploy/Dockerfile` (task 25 may want to look at it).
- git in the image is 2.39.5 (Debian bookworm): above the documented 2.30 minimum, below the 2.40 that S07 recommends; S07's default (internal attribute matcher) does not need 2.40.
