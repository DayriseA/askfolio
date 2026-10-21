# D3 — Snapshot built by a maintainer command, incremental per project

- **Status:** accepted (transport, `snapshot apply` and rollback superseded by D20)
- **Date:** 2026-10-19

## Context

The agent explores a snapshot of the owner's content, including private repositories. Building that snapshot needs git credentials and an LLM key for card generation. Research report 09 was explicit that the internet-facing service, which runs an LLM agent with file tools, must never hold a git token: a prompt injection or a remote code execution on the host would expose every repository the token can read. Building on the owner's machine also means the secret scan runs before anything leaves it. Two transports were weighed (journal open point O4): one archive per changed project uploaded to the host volume and swapped in atomically, or the whole snapshot baked into the container image and redeployed. The image option is simpler but rebuilds and ships everything on every change. Building in CI was deferred.

## Decision

The snapshot is built by the `askfolio` CLI on the owner's machine with the owner's normal git credentials. The manifest (`askfolio.yaml`) lists the projects, their tier and the ref to pin; `lock.json` records the pinned commit. Commands add, update or remove one project without touching the others. Immutability applies per project directory: a project's directory is regenerated, never edited by hand. `push` transfers only changed project directories plus `manifest.json`, `index.md` and `profile/`; `askfolio snapshot apply` on the host builds a new version reusing unchanged projects by hard link and swaps the `current` pointer atomically. CI/CD is deferred.

## Consequences

### Positive

- The host never sees a git credential; the trust boundary is one-way.
- Secrets are caught before upload, and the owner reviews generated cards before pushing.
- Updating one project costs one clone, one card generation and one small upload.
- Rollback is a pointer change to the previous version.

### Negative

- Updates require the owner's machine; there is no automatic refresh when a repository changes.
- The incremental logic (what counts as unchanged) must be correct, or stale content is served.
- The host runs the CLI for `apply`, so the image ships both packages.

### Follow-ups

- `docs/04-snapshot-and-manifest.md` defines the schemas, filters, secret scan and `apply` algorithm; `docs/07-maintainer-cli.md` defines commands and workflows.
- Automated builds belong to the backlog CI item.
