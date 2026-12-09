# D35 — Compatibility of the Convex functions with the running image is preferred, not required

- **Status:** accepted
- **Date:** 2026-12-09
- **Amends:** D19 (its line "stay backward compatible with the image currently running")

## Context

`askfolio push --target fly` deploys the Convex functions before the owner image, so the image in production calls the new functions until the new image replaces it, and keeps calling them if the image deploy fails. D19 therefore required every function deployment to stay compatible with the running image, and `docs/05-agent-runtime.md` section 8.3 extended it to the release before, so that an image could also be rolled back by one release.

Stated as an absolute, the rule can push a change toward a worse design: two shapes kept side by side, a field that cannot be renamed, a function kept for a caller that no longer matters. What it protects is small: the product is the assistant of a portfolio, its state is not critical (D19), and a short interruption that is decided, announced and kept minimal costs nothing. The owner's decision of 2026-12-09.

Rejected alternative: deploying the image before the functions. The new image would then call functions that do not exist yet, which fails every time rather than in some changes.

## Decision

- Compatibility of a function deployment with the image currently running is **the default**: a change that can be additive (a new optional field, a new table, a new function) is made additive, as before.
- It is **not required** when it would harm the code: an anti-pattern, technical debt, or a worse long-term design kept only for the image that is about to be replaced. The change may then break compatibility.
- A change that breaks it **says so**: in its task or change description, in the entry of `CHANGELOG.md`, and to the owner before the production push. The push is then a short, deliberate interruption: the functions and the image are deployed one right after the other, and the service is checked afterwards.
- Compatibility with the release before the running one, for a rollback of the image, follows the same rule: kept when it is free, stated when it is not.

## Consequences

### Positive

- A change of the state store is designed for the code that stays, not for the image that leaves.
- An incompatibility is a stated choice, seen by the owner before the push, rather than an accident or a forbidden design.

### Negative

- A push of an incompatible change can fail turns for the time between the two deploys, and a failed image deploy after it leaves the service down until the image is deployed or the functions are restored.
- After such a change, rolling the image back by one release needs the former functions too.

### Follow-ups

- `AGENTS.md` ("State store"), `docs/02-architecture.md` section 10, `docs/05-agent-runtime.md` section 8.3. D19 gets only its status line.
