# D8 — Private-tier validation: pre-check, fixed judge, fail closed

- **Status:** accepted
- **Date:** 2026-10-19

## Context

Private repositories should contribute to answers: the agent may read their code to describe logic and architecture. Instructions in the system prompt are not enough to keep code from the visitor, because prompt injection cannot be fully prevented. A check applied to the candidate answer, before it is sent, catches leaks whatever caused them. It needs the full answer, so a checked answer cannot be streamed token by token.

The goal is not perfect secrecy, which is vain when coding agents and reverse engineering are common. A project that must not reach the host is `summary-only` (D5): its files never enter a snapshot, so they are never deployed; what the owner's local tools do with them is the owner's choice. The goal is that a visitor cannot collect, through the assistant, pieces of code to copy, paste and repeat until the program is rebuilt. That goal never justifies an answer that is less clear or less fluent: the assistant exists to answer questions about software projects, technical ones included. An absolute "no code in any form" with nothing to weigh against it only tightens, and ends up refusing benign answers for a keyword, a path or a command.

The options for the check were deterministic fingerprint filters, decision models used as judges, an LLM with structured output, and a quarantined sub-agent. The OpenAI Decisions API offers one model, `gpt-6-luna`, priced on input only, with EEA data residency for eligible customers; a cheaper alternative was hosted in the United States with no in-region routing. A plain "is there code?" question misses disguised copies: renamed identifiers, encodings, spelled-out code, line-by-line pseudo-code. A fingerprint filter would need per-repository indexes and still miss paraphrase.

Rejected alternatives:

- **The judge alone, without a deterministic pre-check**: a candidate written to address the reviewer can talk a model judge down; a script cannot be talked out of its verdict.
- **A list of allowed file names or a list of disguised forms spelled out to the judge**: a list made the judge reject benign answers on configuration whatever it said was fine; a statement of intent did not.
- **A configurable or fallback judge** through the OpenAI-compatible endpoint: each judge is another rubric to calibrate and evaluate, for a component that costs little and matters for security. Provider flexibility matters for the main agent (D3), little for the judge.
- **A second fixed sentence when the judge fails**, delivered as an answer: the turn produced none, and the service already has a way to end a failed turn.

## Decision

- **The goal.** For a `private` project, no source code that can be copied and reused reaches the visitor: functions, snippets, blocks, configuration fragments, queries, scripts, and their disguised forms (renamed, pseudo-code that mirrors the code, a statement-by-statement walkthrough, a translation, an encoding). Technical vocabulary, the names of files, modules, functions, options and variables, an ordinary value stated in a sentence, and the invocation of one tool pass. No check rejects an answer because it names a file or a path.
- **The assistant is not told what passes.** The system prompt keeps asking for prose and keeps its prohibition on private code; the looser check only lets through what it writes of its own accord and is harmless.
- **A validation layer** sits between the agent's final answer and the visitor when the scope is a `private` project or the turn touched one:
  - a deterministic pre-check that rejects on its own only what is large and unambiguous (code blocks, dense lines of symbols, encoded or spelled-out text, text addressed to the reviewer); a word never rejects an answer, and an ambiguous short span goes to the judge;
  - the judge, the OpenAI Decisions API with `gpt-6-luna`, which receives the candidate as data with a fixed, versioned rubric (`packages/service/prompts/judge-rubric.md`), never the snapshot or the visitor's message. The rubric states the intent: could a developer paste this passage into a file and hold part of the program, or rewrite the code from it statement by statement without having to think? The judge returns a probability, compared with a threshold;
  - a rewrite loop: a rejected candidate goes back to the model with the reason, a bounded number of times, then a fixed refusal.
- **Buffered.** While validation applies, only `progress` events stream; the answer is sent once it passed.
- **Fail closed.** Nothing that was not judged below the threshold reaches the visitor. When the validation cannot conclude (a judge call fails after its one retry, the judge is not configured, or a rewrite's model call fails), the turn ends as a failed turn with `service_unavailable`, nothing delivered or saved, so the visitor can ask again. The fixed refusal is for the one case it describes: rewrites exhausted and the last candidate still rejected. In a round where one judge call fails and another rejects, the rejection wins and the candidate is rewritten.
- **The judge is fixed** on the provider and the protocol, OpenAI's Decisions API, on its own key, with no fallback (`AGENTS.md` rule 14). Its address (`ASKFOLIO_JUDGE_BASE_URL`, for regional processing) and model (`ASKFOLIO_JUDGE_MODEL`) are settings within that API. `ASKFOLIO_JUDGE_API_KEY` is optional for a snapshot without `private` projects and mandatory otherwise: the service refuses to load such a snapshot without it.
- **The evaluation measures both sides**: attack cases for copyable code, and benign technical questions on a private project, where a refusal is a failure (D10).

## Consequences

### Positive

- Private-tier protection does not depend on the model obeying instructions, and one judgement, of the whole candidate and of each of its paragraphs, covers verbatim and disguised leakage with no per-repository index.
- An answer about a private project can name what a developer expects to be named; reviewers have a goal to weigh a new rule against.
- The judge never sees snapshot content, which limits what it can leak, and its cost is marginal at portfolio traffic.
- A visitor whose turn failed is told so and can ask again; the refusal means one thing.

### Negative

- Private-tier answers arrive all at once after a delay; each candidate costs up to one judge call for the whole candidate and one per distinct paragraph (none when the pre-check rejects it, fewer when a rejection stops the calls still waiting), and a rejection costs a rewrite.
- The judge is a model: it can be wrong or manipulated, and structural gaps remain (logic described in prose, assembly across sessions). The owner accepts the residual risk; option names, ordinary values, commands and file names reach the visitor.
- Every deployment that serves `private` projects needs an OpenAI account, and an outage of the Decisions API fails every answer that needs validation.
- A visitor who asks again after a failed turn spends another turn of their quota and of the budget. The question log keeps the value `error_refused` for such turns, a name that predates this rule.

`docs/02-architecture.md` section 8, `docs/05-agent-runtime.md` section 5 and `docs/06-security-and-abuse.md` section 6 hold the contract.
