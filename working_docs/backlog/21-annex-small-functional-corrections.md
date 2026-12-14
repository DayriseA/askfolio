# 21 — Annex: small functional corrections

**Status:** done
**Depends on:** 16 (item A touches the element's job-offer code)
**Human required:** no
**Size:** M

Read `00-overview.md` first. This task is functional, not cleanup: each item changes a behaviour. None was
reported in use; each is plausible in the normal use of the product. The owner decides when to do them, and
may take them one by one. Each item is its own commit, with a test that fails before the change.

## Governing documents

- `docs/08-widget.md` section 7; `docs/14-headless-client.md` (the reference example)
- `docs/07-maintainer-cli.md` section 2.6 (`push --target local:`), `docs/10-configuration-reference.md`
  section 6 (the local stack)
- `docs/05-agent-runtime.md` section 8.1 (question-log fields)
- `AGENTS.md`

## Scope

### In

**A. The element erases an offer being typed while an analysis runs**

- While a job-offer analysis runs, the send button is disabled but the fields stay editable. When the
  report arrives, the element calls `offer.reset()` unconditionally (`packages/widget/src/lifecycle.ts`,
  where the report is shown), so a visitor who started typing the next offer loses it.
- The reference example of the headless client already handles this
  (`examples/portfolio-demo/headless/askfolio-assistant.js`, where a result is received), with a test in
  `packages/widget/test/client-example.test.ts`. Give the element the same behaviour: reset only what was
  sent.
- While in that code: a newly chosen file should replace the previous one as soon as it is chosen, before
  its signature check has finished, so that the form never holds a file the visitor has replaced.

**B. The local stack publishes its ports on every interface**

- `deploy/docker-compose.yml` publishes `8787:8787` and `5173:80`. The local stack runs with the Turnstile
  test keys. Bind both to `127.0.0.1` by default.
- `docs/10` section 6 copies the compose file: update the copy, and any other document that shows these
  lines.

**C. A first `push --target local:` interrupted at the wrong moment leaves a directory the CLI then
refuses**

- `packages/cli/src/push/target-local.ts` copies the snapshot to a staging directory inside the target,
  then moves the entries and the manifest last. If the process dies between the first move and the move of
  `manifest.json` on a first push, the target holds entries and no manifest; the next push refuses it
  ("only replaces an empty directory or one holding a snapshot"), and nothing but deleting the directory by
  hand gets out of it.
- Make that state recoverable: recognise a target left by an interrupted push (for example by a marker the
  push writes before its first move and removes after the last), and let the next push replace it. A
  directory that holds anything else is still refused.

**D. The question-log row of an unreadable PDF names the wrong model**

- When an admitted job offer ends before any model call (unreadable PDF, no extraction slot),
  `packages/service/src/routes/job-offer.ts` writes `model: config.llmModel` in the question-log row. The
  two ends of a turn use the first listed provider's model
  (`callPricingOf(config).unknown.model`). With Anthropic listed first, the row names a model that would
  not have served the request. No cost effect.

**E. A backup left by an interrupted build is never deleted once its project is removed**

- `packages/cli/src/build/orchestrate.ts`: `restoreInterrupted` handles the `work/<id>.previous` backups of
  the projects declared in `askfolio.yaml` only, and `clearWork` skips every name ending in `.previous`. A
  backup of a project that was removed from the file in between stays under `.askfolio/work/` for ever: a
  copy of a former snapshot directory the owner believes deleted. It never reaches a snapshot or an image.
- In `clearWork`, delete a `.previous` backup whose project is not declared.

**F. A misleading debug line**

- `packages/cli/src/build/isolated-git.ts`, `prepareCleanCache`: when the cache is rebuilt because it has
  alternates or is not bare, the `--verbose` line reads "unexpected configuration undefined". Name the
  actual reason.

### Out

- The retry of a failed step in buffered mode, which the code does less often than `docs/05` section 2.4
  said: task 05 aligns the document on the code.
- The refused token the element kept after a second `401`: task 16.
- Everything under "Deliberately not retained" in `00-overview.md`, in particular the other functional
  findings listed there.

## Acceptance criteria

1. A: text typed, or a file chosen, in the offer form while an analysis runs is still there when the report
   arrives; what was sent is cleared. A test in the element's family asserts both.
2. B: `docker compose -f deploy/docker-compose.yml config` shows both ports bound to `127.0.0.1`; the README
   quickstart still works on the host.
3. C: a test interrupts a first local push between two moves (the `rename` argument of the function is
   injectable) and the next push succeeds; a directory that holds foreign content is still refused.
4. D: with `ASKFOLIO_LLM_PROVIDERS=anthropic,openai-compatible`, the row of an unreadable PDF names the
   Anthropic model.
5. E: after a removed project's backup is left in `work/`, the next build deletes it; the backup of a
   declared project is still restored.
6. F: the line names the reason in the three cases.
7. Items that change what an operator or a visitor can observe (A, B, C) each add a line to `CHANGELOG.md`,
   and the version rule is applied.
8. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
docker compose -f deploy/docker-compose.yml config | grep -A2 ports     # on the host
```

## Notes for the implementer

- A changes neither the public API of the client nor `docs/14`'s example.
- C runs natively on Windows too: use the existing rename-with-retry helper.
- `packages/shared/test/config-docs.test.ts` and the other document tests read `docs/10`; check which block
  of section 6 they compare before editing it.

## Execution notes

- One commit per item, each with a test that failed before its change.
- A: the element records the text and the file the form held when the offer was sent, and `reset(sent)`
  clears each only if the form still holds it; the inline HTTP refusal of a PDF (`#offerFailure`) drops
  the file under the same condition (found by the review). An unchanged text is cleared after a PDF was
  sent, as the reference example does. A file sits in the form while its signature is checked; one sent
  in that instant is refused by the service. The chat bundle is 281 bytes over the validated threshold,
  inside the margin.
- B: `deploy/dev/compose.yml` (the development container) is left as it is.
- C: the mark is the empty file `.askfolio-push-in-progress` (`PUSH_MARK`). A directory holding it is
  treated as one holding `manifest.json`: the next push replaces its entries. Left as it is, by decision:
  the mark is not checked to be an empty regular file.
- D: no test of the "no extraction slot" case was added; it writes the row through the same code.
- E: `clearWork` runs right after `restoreInterrupted`, which restores or deletes the backup of every
  declared project, so it no longer skips `*.previous`.
- F: the line lists every reason that applies, joined by `; `.
