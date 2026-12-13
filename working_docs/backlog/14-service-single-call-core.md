# 14 — Service: one single-call core and composed configuration types

**Status:** todo
**Depends on:** 11
**Human required:** no
**Size:** M

Read `00-overview.md` first.

## Goal

The service makes a "single call" to the main model in two places, the rewrite of the validation layer and
the phases of the job-offer analysis, with the same code written twice and the same 27-key configuration
type declared twice. Give them one core, and compose the configuration types from the ones that already
exist. Behaviour and the bytes sent to the model do not change.

## What is duplicated

- `runRewrite` (`packages/service/src/validation/rewrite.ts`) and `runPhaseCall`
  (`packages/service/src/job-offer/phases.ts`) both: build a `TurnTrace` and mark it exhausted, so that a
  stray tool call reads nothing; build a tool context; call `generateText` with the three tools declared,
  `toolChoice: "none"` and a one-step limit, through `buildProviderOptions`; turn the usage into a call
  record; and on a throw, report provider exhaustion through `onProviderExhausted`, estimate the request
  size from the instructions and the messages, and build a failed-call record.
- They differ in: the shape of the timeout (a total only, or a step and a total); a conversation id (always
  `null` for a phase); what counts as a failure (an empty answer, for the rewrite) and the length suffix
  the rewrite appends; what they return (the phase also returns the duration, the reasoning tokens and
  whether it was aborted).
- `RewriteConfig` and `PhaseConfig` are the same 27-key `Pick` of `ServiceConfig`; `AgentRuntimeConfig`
  (`packages/service/src/agent/loop.ts`) restates most of them by hand, although `CallPricingConfig`
  (`src/agent/cost.ts`) and `ProviderOptionsConfig` (`src/agent/provider-options.ts`) already name its
  parts. Each change of a provider setting has had to edit `loop.ts`, `rewrite.ts` and `phases.ts`
  together.

## Governing documents

- `docs/05-agent-runtime.md` sections 2.2 to 2.6 (provider options, retries, failover, the single calls),
  5.5 (the rewrite), 9 (cost records)
- `docs/09-job-offer-analysis.md` section 4 (the phases)
- `AGENTS.md` rules 2, 10, 12 and 14, "LLM provider"

## Scope

### In

- One function in `packages/service/src/agent/`, next to the loop, that makes the single call: it takes
  the instructions, the messages, the view, the output cap, the timeout, the conversation id and the abort
  signal, and returns either the result with its call record or the error class with the failed-call
  record.
- `runRewrite` and `runPhaseCall` keep only what each adds: its timeout values, its options, and how it
  reads the output (the empty-answer rule and the length suffix for the rewrite; duration, reasoning tokens
  and the abort flag for a phase). If one of them is left with nothing of its own, it disappears.
- One configuration type for the single call, composed from `CallPricingConfig`, `ProviderOptionsConfig`
  and the few keys left; `RewriteConfig`, `PhaseConfig` and `AgentRuntimeConfig` built from the shared
  parts instead of listing the keys again.

### Out

- The agent loop itself (`runLoop`) and its retry, failover and resilient-fetch layers: they are specified
  one by one in `docs/05` and do not overlap.
- The validation layer's input shape and its two "produce the next candidate" branches: not retained
  (`00-overview.md`).
- The end of a turn and the route setup: task 15.
- Any change of a prompt, of a tool, of a provider option or of a timeout value.

## Acceptance criteria

1. One function in the service calls `generateText` for a single call; `rg "generateText\(" packages/service/src`
   shows the loop and that function only.
2. The request each caller sends is byte-identical to before: same instructions (segment 1 first, rule 10),
   same messages, same tools declared, same `toolChoice`, same provider options. The existing tests that
   capture the request (`test/validation/validate.test.ts` "the rewrite request",
   `test/job-offer/structured-phases.test.ts` or its successor, `test/agent/failover.test.ts` "the single
   calls") pass without edit of their expectations.
3. A failed or aborted call still produces its estimated ledger record, with the same estimate (rule 12);
   an exhausted provider still sets the budget flag through the same callback.
4. The list of configuration keys of the single call is written once.
5. The agent still has exactly its three tools and no model id is passed as a bare string (rules 2 and 14).
6. The baseline check passes.

## Verification

```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```

## Notes for the implementer

- Start by writing down, side by side, the two functions' differences from the code as it is now; the list
  above was made at commit `1fa7834`.
- The core takes values, not policies: no callback for "what counts as a failure". Each caller reads the
  result it gets back.
- Declaring the tools on a call that may not use them is deliberate: it keeps the cached prefix of the
  request identical to the agent's.

## Execution notes
