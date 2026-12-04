# D29 — The ceilings of one question are safety nets, not rations

- **Status:** accepted, amended by D31 (the spend ceiling per visitor exists; the daily budget moves to 4.00 USD)
- **Date:** 2026-12-01
- **Amends:** D7 (extends it from the number of questions to the depth of one question)

## Context

D7 says that abuse limits are generous for humans and hostile to scripts, and that a curious recruiter "must never be cut off". It speaks of the number of questions: quotas, the daily budget, the provider key. It says nothing of how much work one question may take, and the ceilings of a single question (steps, tool results, lines per read, output tokens) were set small, without a record of why.

The owner tried the site as a recruiter would, on 2026-11-06: every interesting question ran into one of these ceilings. The purpose of the project is an agent that does real research in a repository and gives a complete answer; a limit that stops a legitimate question defeats it.

Measurements of 2026-12-01, one question that asks to check four claims of a project's presentation in its code (the owner's snapshot, a project of 773 files):

| Who answers | Steps | Tool calls | Read | Cost | Outcome |
|---|---|---|---|---|---|
| Claude Haiku 5.5 in a coding harness, read and search | 29 | 32 | 164 KiB | | complete |
| Claude Haiku 5.5, read only | 21 | 36 | 482 KiB | | complete |
| The service, ceilings before this decision | 8 (ceiling) | 13 | at most 128 KiB | 0.021 USD | one claim of four checked; the answer says its tool budget ran out |
| The service, 20 steps, tools unchanged | 20 (ceiling) | 35 | | 0.068 USD | four claims checked; the answer says its tool budget ran out |
| The service, 60 steps, reads of 2,000 lines, 50 matches per file | 17 | 31 | | 0.029 USD | complete |

Two facts follow. A complete answer to such a question takes two to four times what the ceilings allowed. And short reads cost more than long ones: a file read in several windows takes several steps, each step sends the whole context again, so the wider tools finished in fewer steps and for less than half the cost.

Rejected alternatives:

- **No forced answer at all.** The owner's first position: an agent that still has files to read should go on. Kept as the rule for every legitimate question, which no longer meets the ceiling. But a turn that does meet a ceiling (a model reading in circles, a timeout) would end with nothing; with the forced answer the visitor receives what was found.
- **The provider key's limit as the only guard.** It bounds the owner's spend, but when it is reached the service stops for every visitor until 00:00 UTC. A single runaway turn must not cost the day.

## Decision

- **The ceilings of one question guard against a runaway loop; they do not ration a legitimate question.** Each is set well above what the most demanding legitimate question measured needed, and its reason is written next to it in the documents.
- **The values.** 60 steps per question; 20 tool calls per step; 1 MiB of tool results per question, twice the most a measured answer read; a read returns 2,000 lines by default, at most 256 KiB, lines cut at 2,000 characters; a search returns up to 50 matches per file and 200 in all; a listing 1,000 entries per page; 8,192 output tokens per step; 300 seconds per question. They are defaults in `@askfolio/shared`, each still a variable or a constant as before.
- **A spend net per question.** Steps and bytes bound the work, not its price: a turn that fills its context early and then loops sends that context again at every step. So a question also has a ceiling in USD, 0.50 by default, several times what a demanding question measured cost (0.03 to 0.12 USD: the question of the table cost 0.029 USD in that run and 0.119 USD in another of the same day). A turn that reaches it answers at once with what it found, as at the other ceilings. This is what gives the worst turn a bound that can be written.
- **The forced answer stays, as the last net.** It applies at the ceiling above, which a legitimate question is not expected to reach.
- **No word about a budget reaches a visitor.** When a ceiling is reached all the same, the answer says what was checked and what was not, and offers to go on in the next message. The system prompt no longer tells the model that its tool budget is limited.
- **The reasoning effort is a stated setting**, not only the provider's default: a variable of its own, unset by default.
- **Cost is controlled above the question.** The daily budget, the provider key's limit and the quotas keep their values and their role (D7). The daily budget stops new turns once it is reached; the turns in flight at that moment can still spend, more than before since one turn can cost more, and the provider key's limit is the ceiling above them. The judge is billed on its own key, under its own budget. A spend ceiling per visitor, which bounds one visitor without bounding a question, is the owner's intent and has its own task.

## Consequences

### Positive

- A question that needs a real investigation gets a complete answer, and costs less than the truncated one did.
- Each ceiling has a stated purpose and a measured basis.

### Negative

- The worst single turn costs more than before: a model that reads in circles is stopped later, at the spend net rather than at 8 steps. The reservation a turn holds against the daily budget is unchanged (0.05 USD, the price of an ordinary turn): raising it would refuse every turn of a deployment with a small budget, and of any deployment in degraded mode with a few turns in flight. A turn can therefore cost more than it reserved, and the turns in flight when the daily budget cuts off can overshoot it; the provider key's limit is the ceiling above, as under D7.
- A long investigation takes longer: 30 to 70 seconds measured, during which the visitor sees progress events and no text.
- Until the spend ceiling per visitor exists, one determined visitor can still spend the daily budget, as under D7.

### Follow-ups

- `docs/05-agent-runtime.md` (the prompt, the tools, the loop), `docs/06-security-and-abuse.md` (T2, the memory budget, the test checklist), `docs/09-job-offer-analysis.md` and `docs/10-configuration-reference.md` carry the values and their reasons.
- Task 62: a spend ceiling per visitor and per day, shown to the visitor as a share used.
