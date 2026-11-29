# 51 — The CLI after tasks 47 to 50: the previous card kept by `card prepare`, and messages that name the wrong cause
**Status:** in-progress
**Depends on:** 50
**Human required:** no
**Size:** M
## Goal
Small defects of the CLI that tasks 47, 49 and 50 met and left, fixed together. None changes a prompt, so no card becomes stale and no evaluation is needed.

The one that matters: `askfolio card prepare` keeps `previous-card.json` only when it finds a `card.json`. A second prepare before any card is written drops the card the first one had kept. It happened in two of the six sessions of task 50 (an edit of `askfolio.yaml` did not apply, the prepare ran without the notes, and the operator had to prepare again); both operators saw it in time, and the guide now gives the recovery, but the command should not lose an approved card.
## Governing documents
- `AGENTS.md` ("How to make a change")
- `docs/04-snapshot-and-manifest.md` §1.3, §6.4, §6.7; `docs/07-maintainer-cli.md` §2.4, §2.5, §2.9 and the troubleshooting table; `docs/12-operator-guide.md` §4.1
- `00-spec-feedback.md` S102 (a) to (c)
- The follow-ups of tasks 47, 49 and 50, where each item below was first written
## Scope
### In
- **(a) `card prepare` keeps the previous card.** A prepare that finds no `card.json` and finds a `previous-card.json` keeps that file. A prepare that finds both keeps the `card.json` as the new `previous-card.json`, as today. `docs/07` §2.9, `docs/04` §6.7 and `docs/12` §4.1 (which today describes the loss and its recovery) say the new behaviour. Tests: two prepares in a row with no card written between them; a prepare with both files.
- **(b) A project directory written by an older CLI is not "modified by hand"** (task 47). A directory whose `meta.json` fails the current schema is reported with the cause it has (written by another version of the CLI, or damaged), in the style of the `prepare.json` message of task 49; the remedy, `build --force`, stays. `docs/07` troubleshooting row.
- **(c) `source: .` with `card.notes`** (task 49). When a project's local source is the workspace itself, every notes path is inside it, and the message suggests a destination that cannot work. The message for that case says so and what to do (S102 (a)).
- **(d) A workspace the notes rules refuse cannot be repaired by `project remove`** (task 49): every command stops when `askfolio.yaml` is loaded, the one that would remove the conflicting project included. S102 (b).
- **(e) `askfolio build | head` exits 1** (task 49): a reader that closes the pipe ends `build` with an error, where `guide` ends quietly. `build` and the other commands that print long output handle a closed standard output the same way as `guide`, without hiding another stream error.
- **(f) The placeholder of `build --no-cards`** (task 47) still says "Card pending: run askfolio build to generate it", which is no longer how a card is made. S102 (c). Its text is fixed by `docs/04` §6.4 and checked by the snapshot validator: both follow.
### Out (explicitly deferred to which task)
- A removed `scan.allow` entry: 52. The card prompts: 53. The system prompt: 54.
- Hard links to the profile or to a repository file, which the notes rules do not detect (task 49): accepted, nothing to do. An owner would have to make one on purpose, and the file is then one they already publish.
## Deliverables
- The code, tests and documents above, as one change in which lint, type check, tests and build pass.
- Execution notes: the default applied for each S102 sub-question, deviations.
## Acceptance criteria
1. Two prepares in a row, with no `card.json` written between them, leave the `previous-card.json` of the first; the guide no longer describes a loss.
2. A project directory of an older CLI and the `source: .` case each get a message that names their real cause and a remedy that works.
3. `askfolio build | head -1` exits 0 on a build that succeeds.
4. No prompt file changed: the card prompts stay at version 4 and the system prompt at `system-v4` (their digests are recorded in tests).
5. No paid model call; the owner workspace, the local stack and production untouched.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
git diff --stat HEAD -- packages/cli/prompts packages/service/prompts   # prints nothing
```
## Notes for the implementer
- **Frugality.** No paid call.
- The owner's cards must stay current after this task: do not change `prepare.json`'s schema, the card key or anything a card's staleness reads, unless an item cannot be done otherwise; say so first.
## Execution notes
