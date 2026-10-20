# 01 — Monorepo scaffolding
**Status:** todo
**Depends on:** none
**Human required:** no
**Size:** M
## Goal
The pnpm monorepo of `AGENTS.md` and `docs/02-architecture.md` §4 exists with its four packages, the examples and the deploy skeleton, and no business logic. `pnpm install`, `pnpm lint`, `pnpm format`, `pnpm typecheck`, `pnpm test` and `pnpm build` work from a clean clone on an empty codebase. The integration branch `backlog/v1` exists.
## Governing documents
- `AGENTS.md` (Repository layout, Tooling and conventions, dependency direction)
- `docs/02-architecture.md` §4 (layout), §3.1 (widget file name), §12 (naming)
- `docs/10-configuration-reference.md` §5 (`.env.example`, compose excerpt, fly snippet)
- `docs/04-snapshot-and-manifest.md` §1.1 (example manifest)
- `docs/08-widget.md` §1, §15 (widget dist file, demo page on port 5173)
- `docs/11-roadmap.md` §1.5 (workspace tooling items)
- `00-spec-feedback.md` S09 (tool choices), S15 (`.env` and `data/` locations), S17 (demo page), S40 (versions)
## Scope
### In
- Branch `backlog/v1` from `main`.
- Root workspace: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `biome.json`, `.node-version`, `.npmrc`, lockfile.
- Four packages with `package.json`, `tsconfig.json`, `src/index.ts`, one placeholder test each.
- `examples/portfolio-demo/` (static placeholder page, workspace member), `examples/askfolio.example.yaml`.
- `deploy/` skeleton: `Dockerfile`, `docker-compose.yml`, `fly.toml.example`, `.env.example`.
- A dependency-direction check run by `pnpm lint`.
- `.gitignore` additions.
### Out (explicitly deferred to which task)
- Any schema, constant or logic: 03 onwards.
- Prompt files (`packages/service/prompts/*.md`: 14, 15, 17; `packages/cli/prompts/*.md`: 08, 21) and real eval cases: 21.
- Working Dockerfile hardening, compose hardening details, real `fly.toml.example` values: 20.
- Widget size budget check: 18.
## Deliverables
- `package.json` (root, `"private": true`, `"packageManager": "pnpm@<exact version>"`, `"engines": { "node": ">=26 <27" }`, scripts `lint`, `format`, `typecheck`, `test`, `build`, each running across all packages)
- `pnpm-workspace.yaml` (`packages/*`, `examples/portfolio-demo`), `pnpm-lock.yaml`
- `tsconfig.base.json` (`strict: true`, `noUncheckedIndexedAccess: true`, ES2023 target, NodeNext for Node packages), `biome.json` (one root configuration), `.node-version` (`26`), `.npmrc` (`engine-strict=true`)
- `packages/shared/` (`@askfolio/shared`), `packages/service/` (`@askfolio/service`, with `prompts/.gitkeep`), `packages/cli/` (`@askfolio/cli`, `bin: { "askfolio": "dist/bin.js" }`, `prompts/.gitkeep`, `eval/cases.yaml` containing `cases: []`), `packages/widget/` (`@askfolio/widget`, build output `dist/askfolio-chat.js`)
- `examples/portfolio-demo/package.json` (private, `dev` script serving on port 5173), `examples/portfolio-demo/index.html` (placeholder that loads `./assets/askfolio-chat.js`)
- `examples/askfolio.example.yaml` (the annotated example of `docs/04-snapshot-and-manifest.md` §1.1, verbatim)
- `deploy/Dockerfile` (multi-stage skeleton on `node:26-bookworm-slim` that installs and builds the workspace), `deploy/docker-compose.yml` (the excerpt of `docs/10-configuration-reference.md` §5), `deploy/fly.toml.example` (skeleton with the `[env]` block of §5), `deploy/.env.example` (the dotenv block of §5)
- `scripts/check-deps.mjs` (dependency-direction check)
- `.gitignore`: add `data/`, `.askfolio/`, `coverage/`, `*.tsbuildinfo`, `deploy/fly.toml`, `examples/portfolio-demo/assets/askfolio-chat.js`
- `.gitattributes` at the repository root: `* text=auto eol=lf`, plus `*.png binary` and `*.pdf binary`, so line endings are LF in the repository and in every checkout whatever the machine's `core.autocrlf` setting; after adding it, run `git add --renormalize .` and commit the result in this task
- `.editorconfig` at the repository root (`end_of_line = lf`, `insert_final_newline = true`, `charset = utf-8`, 2-space indentation)
## Acceptance criteria
1. `git branch --show-current` prints `backlog/v1`.
2. Root `package.json` has `packageManager` pinned to an exact pnpm version (`pnpm@X.Y.Z`) and the five scripts named in `AGENTS.md`.
3. `pnpm-workspace.yaml` lists exactly `packages/*` and `examples/portfolio-demo`.
4. Every package `package.json` has the name of `AGENTS.md`, `"type": "module"`, and `strict` resolved to `true` in its effective tsconfig (`pnpm exec tsc --showConfig -p packages/<p>` shows `"strict": true`).
5. `service`, `cli` and `widget` depend on `@askfolio/shared` with `workspace:*`; `shared` depends on none of them; `service` and `cli` do not depend on each other; `widget` depends on neither. `node scripts/check-deps.mjs` exits 0, and exits 1 when a forbidden dependency is added (checked by its own test or by a manual mutation recorded in execution notes).
6. `pnpm build` produces `packages/widget/dist/askfolio-chat.js`, `packages/cli/dist/bin.js` and the `dist/` of `shared` and `service`.
7. `pnpm typecheck` succeeds from a clean clone without a prior `pnpm build`.
8. `examples/askfolio.example.yaml` is byte-identical to the YAML block of `docs/04-snapshot-and-manifest.md` §1.1.
9. `deploy/.env.example` contains exactly the variables of the `.env.example` block of `docs/10-configuration-reference.md` §5.
10. Every `package.json` (root, four packages, `examples/portfolio-demo`) has `"license": "MIT"`.
11. No source file contains business logic: each `src/index.ts` exports at most a package name constant.
12. `git check-ignore data/x .askfolio/x .env .env.backlog deploy/fly.toml` prints all five paths.
13. `.gitattributes` exists with `* text=auto eol=lf`; `git ls-files --eol | grep -v "i/lf"` prints nothing except binary files, on Windows as well as on Linux.
## Verification
```bash
git branch --show-current                      # backlog/v1
rm -rf node_modules packages/*/node_modules packages/*/dist
pnpm install --frozen-lockfile
pnpm typecheck                                 # before any build, must pass
pnpm lint && pnpm format && git diff --exit-code   # format leaves no change
pnpm test                                      # 4 placeholder tests pass
pnpm build
ls packages/widget/dist/askfolio-chat.js packages/cli/dist/bin.js
node scripts/check-deps.mjs                    # exit 0
git check-ignore data/x .askfolio/x .env .env.backlog deploy/fly.toml
```
## Notes for the implementer
- Pin pnpm with `corepack use pnpm@<version>` using the version installed on the machine (10.x or later); record it in execution notes. If `corepack` is not on `PATH`, write the `packageManager` field by hand with the output of `pnpm --version`.
- This task may run on a Windows machine with Git Bash; the verification commands are bash and work there. The `.gitattributes` and `.editorconfig` deliverables exist precisely so that `pnpm format && git diff --exit-code` is not disturbed by `core.autocrlf` on such a machine.
- Tool defaults (S09, answered): Hono on `@hono/node-server` for the service (added in task 11, not now); Vitest per package with one root script; Biome at the root only; `tsc` builds for `shared`, `service`, `cli`; Vite in library mode for the widget (single ES module `dist/askfolio-chat.js`) and Vite dev server for `examples/portfolio-demo` (default port 5173, `--strictPort`). If you choose differently, record why.
- `@askfolio/shared` will later expose a Node-only subpath `@askfolio/shared/node` (S08). Prepare `exports` so both `.` and `./node` can be added without restructuring; do not create the subpath content now.
- Typechecking without a prior build (criterion 7) usually needs TypeScript project references or `exports.types` pointing at sources; choose one and document it in the root `package.json` `description` or a comment in `tsconfig.base.json`.
- Package versions: `0.1.0` for all packages (S40).
- `license` field: `"MIT"` in every `package.json` (S39 answer; `LICENSE` is at the repository root).
- Docker may not be installed before task 02; do not make `docker build` part of this task's verification.
- `docs/10` §5 compose uses `env_file: ../.env`: the real `.env` lives at the repository root (S15); keep the template at `deploy/.env.example` as `AGENTS.md` places it.
- Do not create `CLAUDE.md` changes or touch `docs/`.
## Execution notes
