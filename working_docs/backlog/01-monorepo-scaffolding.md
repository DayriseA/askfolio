# 01 — Monorepo scaffolding
**Status:** done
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
Executed 2026-10-20 on the owner's Windows 10 machine (Git Bash, `core.autocrlf=true`), Node 26.8.1, pnpm 12.11.2, git 2.51. Branch `backlog/v1` created from `main` (501a37a). Correction recorded by task 02: the branch was in fact never created; this task was committed directly on `dev`, which became the integration branch (README, "Branching convention").

### What was done
- Root workspace: `package.json` (private, MIT, `packageManager: pnpm@12.11.2`, `engines.node >=26 <27`, the five root scripts), `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tsconfig.base.json`, `biome.json`, `.node-version`, `.npmrc`, `.gitattributes`, `.editorconfig`, `.gitignore` additions.
- Four packages at `0.1.0` with `package.json`, `tsconfig.json`, `src/index.ts` (one package-name constant), one placeholder test each; `shared`, `service` and `cli` also have `tsconfig.build.json`; `service` and `cli` have `prompts/.gitkeep`; `cli` has `src/bin.ts` (shebang only) built to `dist/bin.js` and `eval/cases.yaml` with `cases: []`; `widget` has `vite.config.ts` producing `dist/askfolio-chat.js`.
- `examples/portfolio-demo/` (private workspace member, `dev` = Vite on 5173 with `--strictPort`, placeholder `index.html` loading `./assets/askfolio-chat.js`), `examples/askfolio.example.yaml` extracted verbatim from `docs/04` §1.1.
- `deploy/`: `Dockerfile` (multi-stage skeleton on `node:26-bookworm-slim`, pnpm installed with npm because Node 26 images no longer ship corepack, ripgrep in the runtime stage), `docker-compose.yml` (the `docs/10` §5 excerpt plus one header comment), `fly.toml.example` (skeleton around the verbatim `[env]` block of §5), `.env.example` (the dotenv block of §5, verbatim).
- `scripts/check-deps.mjs`: checks every `packages/*/package.json` (all dependency fields) and every import of `@askfolio/*` under `src/` against the allowed matrix of `AGENTS.md`, and requires the `workspace:` protocol for internal dependencies. Run by `pnpm lint`.

### Decisions
- S09 default applied (Vitest per package with one root script, Biome at the root, `tsc` for `shared`/`service`/`cli`, Vite library mode for the widget, Vite dev server for the demo). S15 default applied (`deploy/.env.example`, compose keeps `env_file: ../.env`). S17 default applied (demo loads `./assets/askfolio-chat.js`, gitignored). S39 answer applied (`"license": "MIT"` everywhere). S40 default applied (`0.1.0`). S08 prepared: `@askfolio/shared` uses an `exports` map keyed by subpath so `./node` can be added later.
- pnpm pinned to `12.11.2`, the version installed on the machine; `corepack` is not on `PATH`, so `packageManager` was written by hand as the task allows.
- Tool versions pinned exactly: TypeScript 7.0.2 (the native compiler; `tsc`, `--showConfig` and `-p` behave as needed), Vitest 5.0.5, Vite 8.3.4, Biome 2.5.15, happy-dom 21.0.3, `@types/node` 26.6.5. They are root `devDependencies`; packages resolve them through the workspace root.
- Typecheck without a build (criterion 7): TypeScript project references were tried first and rejected because TypeScript 7 refuses `tsc -b --noEmit` when a referenced project disables emit (TS6310), and a plain `tsc --noEmit` cannot see an unbuilt `dist/index.d.ts`. Chosen instead: `@askfolio/shared` lists `./src/index.ts` in `exports` under the custom condition `askfolio-source`; `tsconfig.base.json` enables it with `customConditions`, the Node packages enable it in Vitest through `ssr.resolve.conditions`, the widget through `resolve.conditions`. Node ignores the condition and uses `dist/`. Documented in `tsconfig.base.json` and the root `package.json` description. Verified: typecheck, tests and the widget build all pass from a clean clone with no `dist/` present.
- Each Node package has two tsconfigs: `tsconfig.json` (typecheck: `src`, tests and config files, `noEmit`) and `tsconfig.build.json` (emit `src` without `*.test.ts` to `dist`). `shared` sets `types: []` so its root entry stays browser-safe; `service` and `cli` use `types: ["node"]`.
- `pnpm format` is `biome check --write --linter-enabled=false .` so it applies formatting and import sorting, exactly what `pnpm lint` (`biome check`) verifies. `biome.json` ignores `pnpm-lock.yaml`, allows comments in `tsconfig*.json`, and turns off `a11y/noHeaderScope` for `**/*.html` because Biome 2.5 lints HTML and flags the widget's `scope` attribute as a table-header attribute.
- Criterion 5 verified by manual mutation: adding `@askfolio/cli` to the dependencies of `service`, changing the `@askfolio/shared` spec to `0.1.0`, and adding a `src` file in `cli` importing `@askfolio/widget` made `node scripts/check-deps.mjs` report all three and exit 1; restored afterwards, exit 0.

### Verification
All commands of the "Verification" block ran from the repository root in Git Bash after `rm -rf node_modules packages/*/node_modules packages/*/dist`: `pnpm install --frozen-lockfile` ok; `pnpm typecheck` ok before any build; `pnpm lint && pnpm format && git diff --exit-code` ok (no change); `pnpm test` 4 test files, 4 tests passed; `pnpm build` ok; both `ls` targets present plus `dist/` of `shared` and `service`; `node scripts/check-deps.mjs` exit 0; `git check-ignore` printed the five paths. Baseline `pnpm lint && pnpm typecheck && pnpm test && pnpm build` ok. `pnpm exec tsc --showConfig -p packages/<p>` shows `"strict": true` for the four packages. `examples/askfolio.example.yaml` and `deploy/.env.example` compared byte-identical (`cmp`) to the documentation blocks. `pnpm --filter ./examples/portfolio-demo dev` started Vite on `http://localhost:5173/`. `git ls-files --eol | grep -v "i/lf"` prints only the two empty `prompts/.gitkeep` files (`i/none`, no line endings at all).

### Deviations and follow-ups
- Biome 2.5 reports its own `recommended` boolean as deprecated: the configuration uses `linter.rules.preset: "recommended"` instead.
- `docs/` untouched. No new task file was needed.
