# D12 — No canaries

- **Status:** accepted
- **Date:** 2026-10-20

## Context

Research report 07 recommended planting canaries in private repositories: plausible files with uniquely named functions and random tokens, indexed so that any appearance in an answer or a card raises a critical alert and fails the build. A canary only proves literal leakage; it does not detect paraphrase, and it requires modifying the owner's repositories, maintaining a detection index and an alerting path. The projects that would deserve this level of protection are exactly those whose code should not be on the host at all, and the `summary-only` tier (D9) already provides that.

## Decision

Askfolio does not use canaries. Projects whose sensitivity would justify canaries are declared `summary-only`, so no code from them exists at runtime.

## Consequences

### Positive

- No changes to the owner's repositories and no detection index to maintain.
- No alerting infrastructure is required in V1.

### Negative

- There is no tripwire proving that private code leaked; detection relies on the validation layer and on evaluation runs (D8).

### Follow-ups

- `docs/04-snapshot-and-manifest.md` and `docs/07-maintainer-cli.md` should guide the owner to choose `summary-only` for highly sensitive projects.
