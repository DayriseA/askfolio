# D6 — Validation layer before sending

- **Status:** accepted, amended by D27 (the goal: code that can be copied, not technical words) and by D28 (a judge failure ends the turn with an error; the fixed refusal is for rewrites exhausted)
- **Date:** 2026-10-19

## Context

The owner wants private repositories to contribute to answers: the agent may read their code to describe logic and architecture, but no code may reach the visitor. Instructions in the system prompt are not enough, because prompt injection cannot be fully prevented. Research report 07 reviewed the options: deterministic fingerprint filters, decision models used as judges (OpenAI Decisions API, Jev), an LLM with structured output, a quarantined sub-agent, and build-time cards. A check applied to the candidate answer, before it is sent, catches leaks whatever caused them. Checking requires the full answer, so a checked answer cannot be streamed token by token.

## Decision

A validation layer sits between the agent's final answer and the visitor. For a request that involves a private project, a judge answers the question "does this answer contain code?". If it does, the answer goes back to the model with the rejection reason, and the model rewrites it. The layer comprises:

- a deterministic pre-check (code blocks, syntax heuristics) that can reject obvious cases without calling the judge;
- the judge call;
- a rewrite loop with a bounded number of attempts, then a fixed refusal message.

When validation applies, the answer is buffered and only progress is streamed; otherwise the answer streams normally. The judge choice is D11; its exact applicability rule is fixed in `docs/02-architecture.md` section 8.

## Consequences

### Positive

- Private-tier protection does not depend on the model obeying instructions.
- Logic and architecture can still be described, which is what recruiters need.

### Negative

- Private-tier answers arrive all at once after a delay, with progress events only.
- Each checked answer costs a judge call, and a rejection costs a rewrite.
- The judge is an LLM and can in theory be manipulated; the owner accepts this residual risk.

### Follow-ups

- `docs/05-agent-runtime.md` defines the pre-check heuristics, the retry bound, the refusal text and the streaming or buffering decision point.
- `docs/06-security-and-abuse.md` documents the residual risk.
