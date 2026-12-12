# AGENTS.md

If the task is to operate Askfolio for an owner (cards, snapshot, deployment) rather than to change its code, read [`docs/12-operator-guide.md`](docs/12-operator-guide.md). If it is to embed the widget in a portfolio, read [`docs/13-integration-guide.md`](docs/13-integration-guide.md); if it is to build a portfolio's own chat interface on the headless client, read [`docs/14-headless-client.md`](docs/14-headless-client.md).

Before any action on the maintainer's own Fly.io app or Convex deployments (production or development), read [`deploy/OWNER-ENVIRONMENT.md`](deploy/OWNER-ENVIRONMENT.md).

Read this file before changing anything in this repository. It applies to AI coding agents and to human developers alike.

## What this repository is

Askfolio is a self-hostable AI agent for personal portfolio websites: an HTTP service, an embeddable `<askfolio-chat>` web component, a headless client for a site that builds its own chat interface (D13), and an `askfolio` CLI the owner runs to build and ship a read-only snapshot of their content inside a container image. The service keeps its state in Convex behind a `StateStore` interface.
It is a pnpm monorepo with five packages under `@askfolio/*`. The specifications in `docs/` are the contract; the code implements them.
Work goes through the backlog in `working_docs/backlog/`: the tasks of the V1 implementation (01 to 70a) are done, and the next ones open there.

## Read these documents first

1. `docs/02-architecture.md`: the anchor. Vocabulary, components, contracts and principles. When anything disagrees with it, it wins.
2. `docs/11-scope.md`: what the product covers, what is not planned, what was rejected. Do not build items that are not planned or rejected.
3. The document that owns the area you touch (see the table in `docs/02-architecture.md` section 13): `03-api-contract.md`, `04-snapshot-and-manifest.md`, `05-agent-runtime.md`, `06-security-and-abuse.md`, `07-maintainer-cli.md`, `08-widget.md`, `09-job-offer-analysis.md`, `10-configuration-reference.md` or `14-headless-client.md` (the headless client).
4. `docs/decisions/README.md`: why things are the way they are. Read the relevant record before proposing an alternative.
5. `docs/01-vision.md`: audiences, goals and non-goals, useful to settle a judgement call.
6. `docs/12-operator-guide.md`: how the product is operated for an owner (projects, cards, build, push, eval, deployment); read it when a change affects that path, and keep it current. `docs/13-integration-guide.md` and `docs/14-headless-client.md` are the integrator's guides, for the widget and for the headless client; keep them current when a change affects what an integrator does, and keep `docs/14`'s example and API reference identical to the reference example and the shipped declarations (tests compare them).


## Repository layout

```
askfolio/
  AGENTS.md                      this file; CLAUDE.md points here
  README.md
  CHANGELOG.md                   what each version changes for integrators and operators (D14)
  .github/workflows/checks.yml   runs the checks and builds the generic image on pull requests and on
                                 pushes to dev and main
  .github/workflows/release.yml  builds and publishes a release when its tag is pushed (D14)
  package.json                   pnpm workspace root
  packages/
    shared/                      @askfolio/shared   types, Zod schemas, constants
    service/                     @askfolio/service  the HTTP service
      prompts/                   system prompt and judge rubric, versioned text files
    cli/                         @askfolio/cli      the askfolio command
      prompts/                   card prompts and the eval grader's prompts, versioned, public
      eval/cases.yaml            built-in evaluation and attack cases
      guide/                     docs/12, docs/13 and docs/14 copied by the build for askfolio guide (git-ignored)
    widget/                      @askfolio/widget   <askfolio-chat>, and the headless client: dist/ also holds
                                 askfolio-client.js, askfolio-markdown.js and their .d.ts (D13)
    state/                       @askfolio/state    StateStore implementations, conformance suite, Convex backend
      convex/                    Convex schema, functions, crons.ts, committed _generated/
  examples/
    portfolio-demo/              static page that embeds the widget, used in dev; headless/ is the
                                 reference example of docs/14 (the same page as the guide's example)
    askfolio.example.yaml        example manifest
  deploy/
    Dockerfile                   generic service image; ripgrep, no owner content, no CLI
    Dockerfile.dockerignore      build-context allowlist of the generic image
    docker-compose.yml           local development
    fly.toml.example             reference Fly configuration
    .env.example
    OWNER-ENVIRONMENT.md         the maintainer's own Fly and Convex resources: where their identifiers live
    dev/                         development container (Dockerfile, compose.yml); see "Development environment"
  docs/
    01-vision.md … 14-headless-client.md
    12-operator-guide.md         operating Askfolio for an owner; printed by askfolio guide
    13-integration-guide.md      embedding the widget in a portfolio; printed by askfolio guide integration
    14-headless-client.md        a portfolio's own interface on the headless client; printed by askfolio guide headless
    decisions/                   one short ADR per decision
  working_docs/                  work material: plans, backlogs, notes (see below)
    backlog/                     the sequential backlog: its README and the register of open questions;
                                 the files of delivered tasks are in the git history
```

## Specification versus work material

- `docs/` is the persistent specification of the product. It is the contract, it lives as long as the project, and it changes only through the process described in "How to make a change".
- `working_docs/` holds work material: implementation plans, task backlogs, execution notes, scratch documents for a feature or a campaign of tasks. It is temporary or semi-temporary: folders are archived or deleted once the work they describe is delivered. Nothing in `working_docs/` is a contract; when it disagrees with `docs/`, `docs/` wins and the work document is fixed.
- Agents executing a backlog task start at `working_docs/backlog/README.md`, which explains how to pick a task, what to verify and how to record progress. Questions the specification does not answer are recorded in `working_docs/backlog/00-spec-feedback.md` with the default applied.

Dependency direction: `service`, `cli`, `widget` and `state` may depend on `shared`. `shared` depends on none of them. `service` and `cli` may depend on `state` (`cli` only for `log export` and for deploying the Convex functions in `push`); `state` depends on nothing but `shared`. `service` and `cli` never import each other; `widget` imports nothing from `service`, `cli` or `state`. What `state` imports from `shared` also runs inside Convex: keep it free of Node built-ins.

## Tooling and conventions

- **Package manager:** pnpm workspaces. Decision (this document): the pnpm version is pinned with the `packageManager` field of the root `package.json`.
- **Runtime:** Node 26.
- **Development environment.** Decision (this document), answer to S01 of the backlog: every development command (`pnpm install`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, task verification commands) runs in the Linux development container of `deploy/dev/` (`node:26-bookworm-slim`, the pnpm of `packageManager`, git, ripgrep, user `node`), through `node scripts/container.mjs <command>`; use `-c '<bash script>'` or a script on stdin for compound commands and `shell` for an interactive shell. The wrapper works from Git Bash, PowerShell and Linux or macOS shells, builds the image when needed, needs no TTY and returns the command's exit code. The host runs what the container cannot (it has no docker, no flyctl, no owner credentials and no Windows paths): git, `docker`/`docker compose` and `fly` commands, commands that use the owner's workspace or git credentials, the readiness check of the maintainer's external resources (`node scripts/readiness-check.mjs`, `deploy/OWNER-ENVIRONMENT.md`) and the owner-side CLI checks that must work natively on Windows (S02); the backlog README lists them. Host-side CLI runs need their own `pnpm install --frozen-lockfile && pnpm build` on the host first. Container `node_modules` live on named Docker volumes, one per workspace project (adding a workspace project means adding its volume in `deploy/dev/compose.yml`; the wrapper refuses to run otherwise), and never touch the host's; each clone or worktree gets its own volumes, and git on the repository does not work inside the container in a worktree. Tests that need POSIX file semantics (modes, symlinks, `fsync`, `O_NOFOLLOW`) work under `os.tmpdir()` (`/tmp`, a tmpfs in the container), never inside the repository, which is a Windows bind mount. The service itself runs on Linux only (`deploy/Dockerfile`).
- **Language:** TypeScript with `strict` enabled in every package. No `any` without a comment explaining why.
- **Tests:** Vitest. Automated tests never call a real LLM provider, the Decisions API, Turnstile or a real Convex deployment: use the Vercel AI SDK mock model, a stubbed judge client, Turnstile test keys, `MemoryStateStore` in service tests and `convex-test` for the Convex functions. One `StateStore` conformance suite runs against both implementations.
- **State store:** Convex (EU region `aws-eu-west-1`). Functions, schema and crons live in `packages/state/convex/`; the generated `_generated/` code is committed. Functions reach the production deployment only from the owner's machine with `npx convex deploy` and a production deploy key, by `askfolio push --target fly`, before the image. Because the image in production then calls the new functions, keep them compatible with it by default (additive changes: optional fields, new tables, new functions). This is a preference, not an absolute (D15): when compatibility would cost an anti-pattern, technical debt or a worse long-term design, break it, say so in the change and in `CHANGELOG.md`, and tell the owner before the push, which then is a short, deliberate interruption (`docs/05-agent-runtime.md` section 8.3). A development deployment may receive them with `npx convex dev --once` and its development deploy key (local development, backlog verification steps); automated tests never call a deployment.
- **Lint and format:** Biome, one configuration at the root.
- **Root scripts.** Decision (this document): the root `package.json` exposes `pnpm lint`, `pnpm format`, `pnpm typecheck`, `pnpm test` and `pnpm build`, each running across all packages.
- **English everywhere:** code, comments, identifiers, commit messages, docs, generated cards.
- **Shared contracts:** every contract used by two packages (scope grammar, manifest schemas, API requests and responses, SSE events, error codes, configuration, limit defaults) is a Zod schema in `@askfolio/shared`. Types are inferred from the schemas. Never redefine a shared shape locally. The one exception is the public declarations of the headless client (`packages/widget/src/client.ts`, shipped as `askfolio-client.d.ts`): they restate the shared shapes they expose so that they import nothing (the inferred types would bring zod's declarations with them), and `packages/widget/test/client-types.test.ts`, compiled by `pnpm typecheck`, fails on any difference from the types of `@askfolio/shared`.
- **Configuration:** environment variables named `ASKFOLIO_*` only, validated at startup by the Zod configuration schemas of `@askfolio/shared` (`serviceEnvSchema` through `parseServiceConfig` for the service, `cliEnvSchema` through `parseCliConfig` for the CLI). The service refuses to start on an invalid configuration. Every limit has a default in `@askfolio/shared` and an environment override. Code under `packages/state/convex/` runs inside Convex: it reads Convex environment variables only, through `convex/lib/env.ts` and the `convexEnvSchema` of `@askfolio/shared` (`docs/10-configuration-reference.md` section 4).
- **LLM provider:** always use explicit provider instances (Vercel AI SDK 7) built from configuration: one `@ai-sdk/openai-compatible` instance, and one `@ai-sdk/anthropic` instance when `ASKFOLIO_LLM_PROVIDERS` lists `anthropic`, behind the failover model of `docs/05-agent-runtime.md` section 2.6 (D3); the three `@ai-sdk` packages are pinned exactly and move together. Never pass a bare model id string to the AI SDK (it would route through the Vercel AI Gateway). The OpenRouter-specific provider package is optional and not the default. Use the AI SDK 7 names (`instructions`, `stopWhen` with `isStepCount`, `providerOptions`) as in `docs/05-agent-runtime.md`.
- **Errors:** JSON body `{ "error": { "code", "message" } }` with codes from the enum in `@askfolio/shared`.
- **Time:** UTC everywhere.
- **CI and workflows:** run the checks below locally before committing; that stays the rule. The workflow `.github/workflows/checks.yml` runs them again on a clean machine, on every pull request and every push to `dev` and `main`: `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` in the development container, and the build of the generic image (`deploy/Dockerfile`, not pushed). It confirms the local checks, it does not replace them. The workflow `.github/workflows/release.yml` builds and publishes a release when its tag is pushed (D14). Every workflow keeps the limits of D14: no secret but the run's token, no provider key, no Fly or Convex credential, the least permissions, third-party actions pinned by full commit SHA, a time limit. `askfolio eval` is never part of an automated pipeline (D10). After a change of a workflow file, check it on the host with `actionlint` from its pinned image: `docker run --rm -v "$PWD:/repo:ro" --workdir /repo rhysd/actionlint:1.7.12@sha256:b1934ee5f1c509618f2508e6eb47ee0d3520686341fec936f3b79331f9315667` (it also runs shellcheck on the scripts); it must print nothing.
- **Version and releases** (D14). One version for the whole repository: the root `package.json`, every package, `examples/portfolio-demo/package.json` and the default of `ASKFOLIO_VERSION` in `deploy/Dockerfile` (which refuses any other value). It is the version of the next release. A release is an annotated tag `v<version>` on the commit a production push was built from, with a GitHub release that carries the built files of the widget and the headless client; the commit right after it moves the repository to the next patch number, so that no later build carries a released number. Before 1.0, a change of behaviour, of a default, of the API contract or of what an operator must configure moves the minor number in the commit that makes it, unless the repository already states a minor above the last release; a correction leaves it on the patch. Such a change also adds a line to the version's entry in `CHANGELOG.md`, which becomes the release's notes. Every package is `"private": true`: nothing is published to npm. The procedure is `docs/12-operator-guide.md` section 8.1: the maintainer pushes the tag, the workflow `release.yml` builds the files and creates the release (D14), and the maintainer moves the number; the commands of the build and of the release stay there as the fallback. Releasing is the maintainer's step, never a contributor's.
- **Commits:** Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`), with the package as scope when relevant, for example `feat(service): add health endpoint`.

## Non-negotiable rules

These turn the eight principles of `docs/02-architecture.md` and its decisions into prohibitions. A change that breaks one is rejected, whatever it achieves.

1. **Never** make the portfolio depend on the service: the widget must degrade to a disabled or hidden state when the service is unreachable, and the headless client must make no request when it loads, return failures as results rather than throw them, and report the service's state, so that the integrator's interface can degrade the same way, which is the integrator's duty (D13). The service never serves the widget or the client.
2. **Never** add a shell, exec, network, or write tool to the agent. The agent has exactly `list_files`, `search_files` and `read_file`. A new capability is a new decision, not an extension.
3. **Never** put git credentials, git operations, or a snapshot build step in the service or in the generic image. The snapshot is built, and the owner image assembled, only on the owner's machine.
4. **Never** let a tool path escape the scope view, follow a symlink, or write to the snapshot. The snapshot is read-only at runtime (`ASKFOLIO_SNAPSHOT_DIR`, root-owned in the image).
5. **Never** send anything to the visitor that comes from a `private` project without the validation layer. That includes final answers, rewrites and sources (file names only, never content).
6. **Never** stream a private-tier answer before the judge verdict. Only `progress` events may be streamed while validation applies.
7. **Never** send an unchecked private-tier answer when the judge fails or is unreachable; fail closed.
8. **Never** put `summary-only` project files in the snapshot, hence never in an image, on the host or in the state store.
9. **Never** store PDFs or job-offer text, and never store raw IP addresses or send them to the state store (hash them with the daily salt first).
10. **Never** put variable content (dates, session ids, request data) before the scope block in the prompt. Segment 1 stays byte-identical across all requests.
11. **Never** bypass the Zod configuration validation, read an environment variable outside the config module, or hard-code a limit without a default in `@askfolio/shared`. The only exception is code running inside Convex, which reads Convex environment variables through `convex/lib/env.ts` and never the service configuration.
12. **Never** remove or weaken a cost ceiling (provider key limit guidance, daily budget, degraded-mode budget, per-session and per-IP quotas) or the Turnstile check on session creation. A state store outage lowers the budget, never lifts it.
13. **Never** hide the "AI assistant" disclosure in the widget, drop it from what the headless client exports, let the client accept a job-offer report without its `disclaimer`, or make card prompts private. Showing the disclosure in an interface built on the client is the integrator's duty (D13).
14. **Never** hard-wire a main-model provider. The judge, by contrast, stays the OpenAI Decisions API in V1.
15. **Never** introduce a Fly-specific code path other than the image deploy step of `askfolio push --target fly`.
16. **Never** change a principle or a contract stated in `docs/02-architecture.md` without updating the decision record it rests on in `docs/decisions/`, or adding one when the change overturns a decision.
17. **Never** make a Convex function callable without the service secret: every function in `packages/state/convex/` is either internal or checks `ASKFOLIO_STATE_SECRET` through the guard wrappers. No anonymous function, no HTTP action, no public action.

## How to make a change

1. Identify the owning document for the area (section 13 of `docs/02-architecture.md`) and read it, plus the relevant decisions.
2. If the change alters a contract (API, schema, SSE event, tool, configuration variable, snapshot or image layout, state store operation or Convex function, CLI command), update the owning document in the same change. If it alters a principle or a contract of `docs/02-architecture.md`, update the decision record it rests on, or add one first when the change overturns a decision.
3. Change the Zod schema in `@askfolio/shared` before the code that uses it.
4. Write or update tests: unit tests for logic, contract tests against the shared schemas, and path-resolution and validation-policy tests for anything touching tools or the validation layer.
5. Run `pnpm lint`, `pnpm typecheck` and `pnpm test`; all must pass.
6. If you changed the system prompt, a card prompt or the judge rubric, bump its version and run `askfolio eval` against a test snapshot, graded by a separate agent that did not write the change and scored with `askfolio eval score` (D10; `--grader api` is the fallback); report the result, and which grader graded it, in the change description.
7. Commit with a Conventional Commit message.

## Definition of done for V1

V1 is done when every item of the checklist in [`docs/11-scope.md`](docs/11-scope.md) is checked, each item meets the contract of its owning document, and lint, type check and tests pass.

## Where to ask

Questions the documents do not answer go to the owner of the repository. Do not guess on a contract: if a detail is open and blocks you, stop and ask. If you must choose to make progress, mark the choice inline with "Decision (this document):" in the owning document so it can be reviewed. During a backlog task, record such questions and the default you applied in `working_docs/backlog/00-spec-feedback.md`.
