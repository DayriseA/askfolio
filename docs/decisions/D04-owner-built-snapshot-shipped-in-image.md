# D4 — Snapshot built on the owner's machine, shipped in the owner image

- **Status:** accepted
- **Date:** 2026-10-19

## Context

The agent explores a snapshot of the owner's content, including private repositories, and building it needs git credentials. The internet-facing service runs an LLM agent with file tools: it must never hold a git token, since a prompt injection or a remote code execution on the host would expose every repository the token can read. Building on the owner's machine also means the secret scan runs before anything leaves it.

Two transports to the host were weighed:

- **One archive per changed project, uploaded to a volume** where a host-side command assembles a new version and swaps a pointer. It ships little per change, but it needs a volume, which ties the machine to one physical host (D15), plus a host-side store, an apply algorithm, swap logic and the CLI inside the service image.
- **The whole snapshot baked into a container image.** It ships everything on every change, but at the size of a portfolio snapshot (a few to a few tens of MiB) that costs seconds, and the host keeps no snapshot data of its own.

## Decision

- The snapshot is built by the `askfolio` CLI on the owner's machine, with the owner's normal git credentials, the filters, the secret scan and the card checks. The manifest (`askfolio.yaml`) lists the projects, their tier and the ref to pin; `lock.json` records the pinned commit.
- Commands add, update or remove one project without touching the others, and the build is incremental per project. A project's directory is regenerated, never edited by hand.
- `askfolio push` packages the validated snapshot as a reproducible archive and builds an **owner image** `FROM` the generic service image, with the snapshot copied in read-only, root-owned, at `ASKFOLIO_SNAPSHOT_DIR` (default `/snapshot`). For the Fly target it builds the image with the local Docker daemon and deploys it with `fly deploy --local-only`; the image goes only to the app's private Fly registry.
- The **generic image** contains the service only: no owner content and no CLI.
- The service loads the snapshot once at startup and serves it until the process ends. A new snapshot is a new image and a restart. Rollback is redeploying the previous owner image.
- The local target is Fly-agnostic: `push --target local:<dir>` writes the snapshot into a directory that docker compose mounts read-only into the generic image.
- The only Fly-specific code path is the image deploy step of `askfolio push --target fly` (principle 8).

## Consequences

### Positive

- The host never sees a git credential; the trust boundary is one-way.
- Secrets are caught before anything leaves the owner's machine, and the owner reviews cards before pushing.
- No host-side store, apply algorithm or swap logic: nothing to corrupt at runtime.
- The machine holds no snapshot data of its own, so it can be moved freely (D15).
- Every deployed snapshot is an immutable image; rollback uses the platform's release history.

### Negative

- Updates need the owner's machine; there is no automatic refresh when a repository changes.
- The incremental logic (what counts as unchanged) must be correct, or stale content is served.
- Every push rebuilds one image layer with the whole snapshot and restarts the service; only the build is incremental. In-flight turns get the platform's kill timeout to finish.
- The owner's machine needs a running Docker engine for the Fly target.
- Automated snapshot builds in CI are not part of this decision; they are not planned (`docs/11-scope.md` section 2).

`docs/04-snapshot-and-manifest.md` (schemas, filters, scan, owner image) and `docs/07-maintainer-cli.md` (commands, push, rollback) hold the contract.
