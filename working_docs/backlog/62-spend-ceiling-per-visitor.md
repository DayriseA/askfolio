# 62 — A spend ceiling per visitor, shown as a share used
**Status:** todo
**Depends on:** 43
**Human required:** yes: the task starts with a short discussion with the owner (the values, what the visitor sees, the key limit), and any production push needs the owner's explicit approval.
**Size:** L
## Goal
The owner's idea of 2026-12-01, during the discussion of task 43 (D29). The cost guard that fits the product is a budget per visitor and per day, in USD: one visitor can spend up to it and no more, whatever the depth of each question. The visitor does not see dollars: the widget shows the share used, as a percentage or a bar (the form is to decide). With it, the provider key's daily limit can rise (the owner's figures: 4 or 6 USD, with 2 USD per visitor), so that a second visitor of the same day is still served.

## What exists
- The service records the cost of every turn (the spend ledger) and knows a visitor by the hash of the IP address, salted per day (`docs/05-agent-runtime.md` section 8, `docs/06-security-and-abuse.md` section 4).
- Quotas count messages, per session and per IP hash; none counts money.
- AGENTS.md rule 12: a cost ceiling is never weakened without the owner's decision and its written reason. Raising the daily budget and the key limit is such a decision; D29 records the intent.
## To decide with the owner first
1. The ceiling's value, and whether it is per IP hash, per session or both. Two visitors behind one address share an IP hash; a visitor who changes address gets a new one, so the daily budget and the key limit stay the last ceilings.
2. What the visitor sees: a percentage, a bar, from which share on, and the message at 100 percent (with the contact link, as for the other limits).
3. The daily budget and the key limit that go with it.
4. Whether a job-offer analysis counts against the same budget.
## Scope
### In
- A spend counter per visitor and per day in the state store (both implementations and the conformance suite), checked before a turn and updated with the turn's cost; the degraded mode's behaviour.
- The API: the share used, in the responses the widget and the headless client read; a specific error at the ceiling.
- The widget and the headless client: the gauge and the message.
- A decision record, the documents, the tests, an eval case.
### Out (explicitly deferred to which task)
- Nothing yet.
## Deliverables
- To be written after the discussion.
## Acceptance criteria
- To be written after the discussion.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```
## Notes for the implementer
- `docs/03-api-contract.md` is a contract: a new field and a new error code are additive changes to write there first.
## Execution notes
