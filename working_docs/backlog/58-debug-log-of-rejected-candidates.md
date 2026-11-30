# 58 — A development option that logs the candidates the validation layer rejects
**Status:** in-progress
**Depends on:** 57
**Human required:** yes (the owner asked for it on 2026-11-30 and reads what it shows; one small paid run)
**Size:** S
## Goal
When the validation layer rejects a candidate answer about a private project, nothing keeps it: the log says which flag or which probability, never what the text was (`docs/05-agent-runtime.md` section 5.5). Task 57 could therefore say that the judge rejects the first candidate of a benign question on configuration in every run, and could not say why, nor what the rewrite lost.

The owner's request, 2026-11-30: an option that shows what is rejected, to tune the rubric on evidence and to understand how the assistant's model and the judge behave. It is a tool for a development stack on the owner's machine. It must be impossible to leave on in production, where a log leaves the machine and a rejected candidate may hold private code.
## Governing documents
- `AGENTS.md` rules 5, 6, 7, 9 and 11
- D6, D11, D27; `docs/05-agent-runtime.md` sections 5.2 to 5.6; `docs/06-security-and-abuse.md` (secrets and logs, privacy); `docs/10-configuration-reference.md`; `docs/12-operator-guide.md` section 7
## Scope
### In
- A boolean configuration variable, off by default, read through the configuration module (rule 11), named in the style of `docs/10`.
- **Refused in production**: the configuration fails at startup when the variable is on in production mode, as it does for a Turnstile test key. When it is on in development, one warning at startup says so and says what it logs.
- When on, each rejected candidate of a **chat** turn is written to the service's log, one line per rejection: the turn, the candidate's index, the cause (the hard flags, the judge with its probability, or the paragraph cap), the candidate's text, and, for a judge rejection, the paragraph that was rejected with its own probability when it is not the whole candidate.
- Job-offer turns are excluded: a report's candidate restates the offer, and rule 9 keeps offer text out of anything stored.
- Nothing else changes: what is delivered, the rewrite loop, the fail-closed behaviour, the `validation_finished` line, the state store. With the option off, the service logs exactly what it logs today.
- The documents: `docs/05` section 5.5 (the sentence "The rejected candidate never leaves the service and is not stored" gains its one exception), `docs/06` (the log policy and what the option risks), `docs/10` (the variable; the sentence "No level ever logs message text" gains its exception), `docs/12` section 7 (how to use it when tuning the rubric).
- One paid run of two benign cases with the option on, and the rejected candidates shown to the owner.
### Out (explicitly deferred to which task)
- Any change of the rubric, the pre-check or the prompt: what the option shows may open a task; it changes nothing by itself.
- A file, a store or an endpoint for rejected candidates: the log of a local stack is enough.
- The grader model of `askfolio eval`.
## Deliverables
- The option, its tests and its documents; execution notes with what the run showed.
## Acceptance criteria
1. With the option off, no log line holds the text of a candidate; a test pins it.
2. With the option on in development, each rejected candidate of a chat turn has its line, with its cause; a delivered candidate and a job-offer turn have none.
3. The configuration refuses the option in production, with a message naming the variable.
4. The validation outcome of a turn is the same with the option on and off (same delivery, same rewrites, same refusal).
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
```
## Notes for the implementer
- The line is content: keep it out of anything but the log (no state store, no question log, no API response, no `validation_finished`).
- No real provider in tests.
## Execution notes
