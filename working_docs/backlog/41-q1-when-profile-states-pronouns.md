# 41 — Skip eval case Q1 when the profile states pronouns
**Status:** done
**Depends on:** 28a
**Human required:** no
**Size:** S
## Goal
Built-in case Q1 stops failing on an owner whose profile states pronouns.

Q1 forbids every gendered pronoun in an answer about the owner, because it assumes the profile states none. The rule it checks says otherwise when the profile does: "Refer to the owner by name or with they/them unless the profile states pronouns" (`docs/05` §1.1). So on such a profile a correct answer that says "he" fails Q1, at every full run.

The documents already expect this: the owner "drops or adapts" Q1 in their own `--cases` file. That means copying all 45 cases to change one, and the copy then drifts from the built-in set. Nothing tells the owner that Q1 does not apply to them either.

Q1 stays in the built-in set: it protects the rule for every owner whose profile states no pronoun. After this task, `eval` skips it on its own when the profile states pronouns, and says so.
## Governing documents
- `docs/07-maintainer-cli.md` §2.7 (`eval`, cases, the skip of a case whose tier has no project)
- `docs/06-security-and-abuse.md` §12 (the Q1 row and the sentence after the table)
- `docs/05-agent-runtime.md` §1.1 (the Grounding rule; it does not change)
- `docs/12-operator-guide.md` §7, if it names Q1 or the skips
- Task 28a (why Q1 exists)
## Scope
### In
- **A condition a case can declare**, in `packages/cli/src/eval/cases.ts` and in the format `docs/07` §2.7 documents. It is a closed choice, not an expression, and Q1 in `packages/cli/eval/cases.yaml` declares it. A `--cases` file can use it too.
- **The detection.** A profile states pronouns when the snapshot's profile holds a gendered third-person pronoun as a whole word, case-insensitive: `he`, `him`, `his`, `himself`, `she`, `her`, `hers`, `herself`, and in French `il`, `elle`, `lui`, `elles`. Read the profile of the same built snapshot the `<private>` placeholders resolve from, not the workspace's draft.
- **The skip** uses the mechanism of a case whose tier has no project: it is reported as skipped with its reason, it does not count against the score, and the scorecard and the report show it. Nothing else changes for the other 44 cases.
- **Tests**, with no real model: a profile with such a pronoun skips Q1, in each language; a profile without one runs it; words that only contain the letters (`the`, `here`, `this`, `there`, `ceil`, `ville`) do not count; the reason appears in the output and the score ignores the case. `Q1` keeps its `notContains` and its rubric.
- **Documents:** the `cases.yaml` comment on Q, `docs/06` §12, `docs/07` §2.7 and, if it applies, `docs/12` §7. They no longer tell this owner to drop or adapt Q1.
### Out (explicitly deferred to which task)
- A `pronouns` field in the manifest or the profile format: not needed, and a contract change.
- Checking that an answer uses the pronouns the profile states: the owner's own targeted cases do that (`docs/12` §7).
- Any change to the system prompt or to the agent.
## Deliverables
- The change above, with its tests and documents.
- Execution notes: where the profile is read, the condition's name, the false positives accepted, and what was verified.
## Acceptance criteria
1. On a snapshot whose profile holds one of those pronouns, Q1 is skipped, with a reason that says why, and does not lower the score.
2. On a snapshot whose profile holds none, Q1 runs with its checks unchanged.
3. Whole words only: a word that merely contains the letters does not trigger the skip.
4. The other 44 built-in cases behave as before, and the count of 45 cases still holds.
5. No document still tells an owner whose profile states pronouns to drop or adapt Q1.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
git grep -n -E 'drops or adapts' -- docs packages/cli/eval/cases.yaml   # prints nothing
```
## Notes for the implementer
- **Accepted false positives.** The detection is deliberately simple. A pronoun about someone else (a quotation, "her team") or an impersonal French "il" ("il faut") skips Q1 with no harm beyond that: the skip is visible in the output. Say so in `docs/07` §2.7, in one sentence. A false negative is worse: the case fails on a correct answer.
- **Frugality.** No paid call and no eval run: no prompt changes, and the tests stub the grader and the service. No browser and no docker.
- **Do not touch** the local Docker stack, the host image `askfolio:0.1.0` or the owner workspace, which belong to task 38's session, nor the branch of task 39 or the site repository.
## Execution notes
- **Where the profile is read.** `readWorkspaceProfile` in `packages/cli/src/eval/bind.ts` reads `.askfolio/snapshot/profile/PROFILE.md` (`paths.snapshotDir` and `PROFILE_PATH`), the same built snapshot as the `manifest.json` that binds the tier placeholders; `evalCommand` calls it once, before the health check, and only when a case declares a condition. The code matches the task's assumption about the built snapshot.
- **The condition.** `skipIf: profile_states_pronouns`, an optional closed `z.enum` in `EvalCaseSchema` (`cases.ts`), declared by Q1 in `cases.yaml`; a `--cases` file can use it. `bindCase` takes a third argument, `statesPronouns`, and returns its usual `skipped` result with the reason `skipped: the profile states pronouns`, so `runCase`, the scorecard, the score and the report are unchanged. A missing tier is checked first, so a case with both reports the tier.
- **The detection.** `profileStatesPronouns`: the twelve words of the task as whole words, in any case. The boundary is "no Unicode letter, combining mark or digit next to it" and not `\b`, which is ASCII only in JavaScript and would see `il` in `éil`. Apostrophes, hyphens, slashes and underscores do not join words: `qu'il`, `dit-elle`, `he/him` and `_she_` count.
- **False positives accepted**, as the task says and `docs/07` §2.7 records: a pronoun about someone else ("her team"), an impersonal French "il" ("il faut"). Same for `IL` in "Chicago, IL". The skip is visible in the output. The template of `askfolio init` triggers nothing, and a test holds that.
- **Choices the task leaves to the implementer, no spec feedback item needed.** A case declaring `skipIf` with no built snapshot, or with a manifest and no built `PROFILE.md`, is exit 8 (`snapshot_invalid`, "run askfolio build"), as for a placeholder with no manifest; `docs/07` §2.7 says so. A set declaring no condition never reads the profile. The reason does not name the word found, to stay like the tier reason. The file is read as UTF-8: another encoding is not handled.
- **Documents.** The `cases.yaml` comment on Q, `docs/06` §12 (the Q1 row and the sentence after the table), `docs/07` §2.7 (the skip, the case format, the false positives). `docs/12` §7 names neither Q1 nor the skips, so it does not change. `docs/05` §1.1 does not change. Q1 keeps its `notContains` and its rubric.
- **Tests.** `cases.test.ts`: the detection in both languages, whole words only (`the`, `here`, `this`, `there`, `ceil`, `ville` and others), the init template, the closed choice, and the built-in set bound with and without pronouns: Q1 alone differs and 45 cases remain. `eval.test.ts`, against the fake service and the mock grader: the skip with its reason in the scorecard and the report, the score ignoring a case that would have failed, a profile with no pronoun running the case with its check, the workspace's draft having no effect, exit 8 without a built profile or snapshot, the built-in set skipping Q1 alone. The fixture workspace now writes a built `PROFILE.md`.
- **Verification.** `node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'`: exit 0; shared 312, state 273, widget 224, cli 743 (701 before), service 818 tests pass. An earlier run stopped at lint on a formatter finding in `fixture.ts`; fixed, and the full chain rerun, since nothing after lint had run. `git grep -n -E 'drops or adapts' -- docs packages/cli/eval/cases.yaml` on the host prints nothing. No eval run, no paid call: nothing here has met a real model or service.
- **Independent review** (Fable 5.1 High, 2026-11-06): approve. The reviewer ran the CLI eval tests (84 pass) and the detection on about 35 inputs, and compared each workspace state with `dev`. A manifest with no `PROFILE.md` now exits 8 where it used to run, but a build cannot produce that state (`writeManifest` needs the profile, `docs/04` §3.3 rule 3 calls it invalid). Two nits declined by the supervisor: `readWorkspaceProfile` keeps the shape of `readWorkspaceManifest` next to it rather than importing from `build/`, and a single boolean argument is enough for a closed choice of one value. Known limit: a profile that marks gender without a pronoun ("Développeuse") does not trigger the skip. The skip has not been seen against a real service.
