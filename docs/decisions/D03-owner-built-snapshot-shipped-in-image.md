# D3 — Snapshot built on the owner's machine, incremental per project, shipped in an owner image

- **Status:** accepted
- **Date:** 2026-10-19

## Context

The agent explores a snapshot of the owner's content, including private repositories. Building that snapshot needs git credentials and an LLM key for card generation. Research report 09 was explicit that the internet-facing service, which runs an LLM agent with file tools, must never hold a git token: a prompt injection or a remote code execution on the host would expose every repository the token can read. Building on the owner's machine also means the secret scan runs before anything leaves it. Building in CI was deferred.

Two transports to the host were weighed (journal open point O4). The first uploads one archive per changed project to a volume on the host, where a host-side command assembles a new version with hard links and swaps a pointer while the service watches it. It ships little per change, but it needs a volume, and a Fly volume lives on one physical host: a machine attached to it cannot start elsewhere when that host lacks capacity or fails (D18). It also needs a host-side store, an apply algorithm, swap logic and the CLI inside the service image. The second bakes the whole snapshot into a container image and redeploys it. It ships everything on every change, but at the size of a portfolio snapshot (a few to a few tens of MiB) that costs seconds, and the host keeps no snapshot data of its own.

## Decision

- The snapshot is built by the `askfolio` CLI on the owner's machine with the owner's normal git credentials, filters, secret scan and card review. The manifest (`askfolio.yaml`) lists the projects, their tier and the ref to pin; `lock.json` records the pinned commit. Commands add, update or remove one project without touching the others, and the build is incremental per project. Immutability applies per project directory: a project's directory is regenerated, never edited by hand.
- `askfolio push` packages the validated snapshot as a reproducible archive and builds an **owner image** `FROM` the generic Askfolio service image, with the snapshot copied in read-only, root-owned, at `ASKFOLIO_SNAPSHOT_DIR` (default `/snapshot`). For the Fly target it builds the image with the local Docker daemon and deploys it with `fly deploy --local-only`; the image is pushed only to the app's private Fly registry, never to a public registry.
- The **generic image** (open source, publishable) contains the service only: no owner content and no CLI.
- The service loads the snapshot once at startup from that read-only directory and serves it until the process ends. A new snapshot is a new image and a restart.
- Rollback is redeploying the previous owner image (Fly keeps the image of each release).
- The local target is Fly-agnostic: `push --target local:<dir>` writes the snapshot into a directory that docker compose mounts read-only into the generic image at `/snapshot`; restarting the service loads it.
- The only Fly-specific code path is the image deploy step of `askfolio push --target fly` (principle 8).

## Consequences

### Positive

- The host never sees a git credential; the trust boundary is one-way.
- Secrets are caught before upload, and the owner reviews generated cards before pushing.
- Updating one project costs one clone and one card generation.
- No host-side store, apply algorithm or swap logic: less code on the service side and nothing to corrupt at runtime.
- The machine holds no snapshot data of its own, so it can be moved freely (D18).
- Rollback uses the platform's release history; every deployed snapshot is an immutable image.

### Negative

- Updates require the owner's machine; there is no automatic refresh when a repository changes.
- The incremental logic (what counts as unchanged) must be correct, or stale content is served.
- Every push rebuilds one image layer with the whole snapshot and restarts the service; only the build is incremental.
- The owner's machine needs a running Docker engine for the Fly target.
- A snapshot change costs a restart: in-flight turns are cut at deploy time (the platform's kill timeout lets them finish when it can).

### Follow-ups

- `docs/04-snapshot-and-manifest.md` defines the schemas, filters, secret scan and the owner image (section 9); `docs/07-maintainer-cli.md` defines the commands, `push` and rollback; `docs/10-configuration-reference.md` defines `ASKFOLIO_SNAPSHOT_DIR`.
- Automated builds belong to the backlog CI item.
