# D19 — Node.js 26 as the runtime

**Status:** accepted
**Date:** 2026-10-20

## Context

D10 fixed TypeScript end to end and named Node 24 as the runtime, because Node 24 was the active LTS line when the decision was taken. The official Node.js release schedule moves Node 24 into maintenance on 2026-10-20 and makes Node 26 the active LTS line on 2026-10-28, with support until 2029-04-30. The implementation has not started: no code depends on a Node version yet, and the first backlog task creates the workspace files that pin it (`engines`, `.node-version`, the Docker base image).

Starting a new codebase on a line that enters maintenance the same week would mean a forced upgrade within months, during or right after the V1 backlog. The owner's development machine already runs Node 26.

## Decision

The runtime is Node.js 26 everywhere: `"engines": { "node": ">=26 <27" }` in the root `package.json`, `.node-version` set to `26`, the Docker image built on `node:26-bookworm-slim`, and the readiness check of the backlog requiring Node 26. Every mention of Node 24 in `AGENTS.md`, `docs/`, and `working_docs/backlog/` is replaced accordingly. D10 remains valid for everything else and is amended by this record only on the Node version.

## Consequences

- Positive: two years of active support ahead instead of a maintenance line; one runtime version across the owner's machine, the container and the documentation.
- Negative: third-party packages named in the specification (Vercel AI SDK 7, pdfjs-dist, better-sqlite3 with its native build) must be checked against Node 26 at implementation time; a package without a Node 26 build is a blocker to report in `working_docs/backlog/00-spec-feedback.md`, not a reason to lower the version silently.
- Follow-ups: `docs/06-security-and-abuse.md` and backlog task 17 refer to the Node permission-model flags "to be checked against the Node documentation"; the check is now against the Node 26 documentation. Task 01 pins the version; task 20 builds the image on `node:26-bookworm-slim`.
