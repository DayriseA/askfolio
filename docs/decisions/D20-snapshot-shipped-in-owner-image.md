# D20 — Snapshot shipped in an owner image

- **Status:** accepted
- **Date:** 2026-10-21

## Context

D3 shipped the snapshot by uploading changed project archives to a Fly volume and running `askfolio snapshot apply` on the host, which built a new version with hard links and swapped a `current` pointer while the service watched it. That transport ties the snapshot to one volume, and a Fly volume lives on one physical host: a machine attached to it cannot start elsewhere when that host lacks capacity or dies (D21). D3 had weighed the alternative, baking the whole snapshot into the container image, and rejected it only because every change rebuilds and ships everything. At the size of a portfolio snapshot (a few to a few tens of MiB) that cost is seconds, while the image route removes the host-side store, the `apply` algorithm, the hot swap, the CLI inside the service image and the volume itself.

## Decision

- The snapshot is still built by the CLI on the owner's machine, with the owner's git credentials, filters, secret scan and card review exactly as in D3. The trust boundary is unchanged: nothing on the host or in the service ever holds a git credential. Building stays incremental per project.
- The transport changes. `askfolio push` packages the validated snapshot as a reproducible archive and builds an **owner image** `FROM` the generic Askfolio service image, with the snapshot copied in read-only, root-owned, at `ASKFOLIO_SNAPSHOT_DIR` (default `/snapshot`). For the Fly target it builds the image with the local Docker daemon and deploys it with `fly deploy --local-only`; the image is pushed only to the app's private Fly registry, never to a public registry.
- The **generic image** (open source, publishable) never contains owner content and no longer ships the CLI.
- The service loads the snapshot once at startup from that read-only directory. There is no hot swap, no `snapshot apply`, no versions directory, no hard links and no `current` pointer. A new snapshot means a new image and a restart.
- Rollback is redeploying the previous owner image (Fly keeps the image of each release).
- The local target stays Fly-agnostic: `push --target local:<dir>` writes the snapshot into a directory that docker compose mounts read-only into the generic image at `/snapshot`; restarting the service loads it.
- Principle 8 and the matching rule now read: the only Fly-specific code path is the image deploy step of `askfolio push --target fly`.

This record supersedes the transport, `apply` and rollback parts of D3 and amends D13 (the image no longer ships the CLI) and D14 (no hot swap any more).

## Consequences

### Positive

- No host-side store, no `apply` algorithm, no swap logic, no pruning rules: less code on the service side and nothing to corrupt at runtime.
- The machine holds no snapshot data of its own, so it can be moved freely (D21).
- Rollback uses the platform's release history; every deployed snapshot is an immutable image.

### Negative

- Every push rebuilds one image layer with the whole snapshot and restarts the service; only the build remains incremental.
- The owner's machine needs a running Docker engine for the Fly target.
- A snapshot change now costs a restart: in-flight turns are cut at deploy time (the platform's kill timeout lets them finish when it can).

### Follow-ups

- `docs/02-architecture.md` sections 3, 5 and 10, `docs/04-snapshot-and-manifest.md` section 9 (owner image) and `docs/07-maintainer-cli.md` (`push`, rollback) are rewritten accordingly; `snapshot apply`, `snapshot list` and `snapshot rollback` are removed.
- `ASKFOLIO_DATA_DIR`, `ASKFOLIO_SNAPSHOT_KEEP_VERSIONS` and `ASKFOLIO_SNAPSHOT_POLL_MS` disappear; `ASKFOLIO_SNAPSHOT_DIR` is added (`docs/10-configuration-reference.md`).
