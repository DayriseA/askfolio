# Changelog

What each version of Askfolio changes for an integrator (the widget, the headless client) and for an operator (the service, the CLI, the deployment). It is not a list of commits: the git history is.

A version is released when its GitHub release, on the tag `v<version>`, carries its files; 0.1.0, closed before D30, is the one version its tag alone closes. The version the repository states and that has no release yet is the one in progress: the version rule and the release procedure are in `docs/12-operator-guide.md` section 8.1 (D30). The entry of a version is the notes of its GitHub release, so each entry starts with a heading `## <version>` and holds no other heading of that level.

## 0.2.0

- **Distribution.** The widget and the headless client are distributed by GitHub release (D30): from `v0.2.0` on, the release of each version carries `askfolio-chat.js`, `askfolio-client.js`, `askfolio-markdown.js`, the two type declarations and the source maps. There is no npm package. A commit without a release is still obtained by a build of the repository (`docs/13-integration-guide.md` and `docs/14-headless-client.md`, section 2).
- **The version rule.** The version written in the repository is the version of the next release, and it moves right after each release, so `askfolio:<version>` and the `version` of `GET /v1/health` name one commit for a released version.
- No change of behaviour of the service, the widget or the client so far.

## 0.1.0

The first production line, from the first deployment on 2026-11-02, closed on 2026-12-02: the tag `v0.1.0` marks commit `d94ea73`, from which production was built that day. It has no release files; the widget, the client, the CLI and the generic image come from a build at that tag.

An operator who runs this version must have:

- **`kill_timeout = 300`** in the workspace's `fly.toml` (`deploy/fly.toml.example`), with `kill_signal = "SIGTERM"`: a deploy lets a turn in flight finish, up to the turn's 300 s. An older copy of the example says 30, which cuts a long answer.
- **The per-question ceilings of D29**, the defaults of `docs/10-configuration-reference.md`: 60 steps, 20 tool calls per step, 1 MiB of tool results, 2,000 lines per read, 8,192 output tokens, 180 s per model step and 300 s per turn, and the spend net of one question, `ASKFOLIO_MAX_TURN_COST_USD` (0.50 USD). An override written for the former, smaller values brings back the limits a legitimate question ran into: remove it. `ASKFOLIO_LLM_REASONING_EFFORT` is unset by default.
- **The Convex functions of the same commit**, deployed by `askfolio push --target fly` before the image. They hold the admission rule of task 63: when the reservations of other turns in flight make the day's spend reach the daily budget while one more turn alone would still fit, a request is refused with `429 rate_limited` and `Retry-After: 5`, and the day is not closed; the day closes (`503 budget_exhausted` until 00:00 UTC) only when one more turn cannot fit in the budget.
- **The prompts of that commit**: `system-v7`, `rubric-v4`, `job-offer-v3`, card prompts version 5. After a new version of the card prompts, a card whose project files and owner's inputs did not change is put back unchanged, then checked and reviewed, and amended only where the check or the review asks for it; the others are written again (`docs/12-operator-guide.md` section 4.7).

What a visitor and an integrator see in this version:

- The private tier keeps copyable code from the visitor, not technical words (D27): names, options, a single ordinary value and the invocation of one tool pass the validation layer.
- When the validation cannot conclude (a judge call fails after its retry, or a rewrite's model call fails), the turn ends with the error `service_unavailable`, not with the private-code refusal (D28).
- A refusal `429 rate_limited` with `Retry-After: 5` now also covers other turns in flight that hold the rest of the day's budget. It is a short wait, after which the visitor can send again. The end of the day is `503 budget_exhausted`, and `budget: "exhausted"` in health.
