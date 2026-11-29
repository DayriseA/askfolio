# D26 — The assistant knows what it is and what it has

- **Status:** accepted
- **Date:** 2026-11-29
- **Amends:** D4 (what the runtime agent is told about a card)

## Context

The system prompt tells the runtime assistant who its visitors are and gives it documents and three tools. It does not tell it what those documents are. The word "card" appears in it without a definition, the document arrives under the heading `CARD.md`, and one rule forbids saying "the card". The evaluations of tasks 42, 48 and 50 show what a rule without a reason gives: the assistant says "la fiche du projet" in French, and, for a `summary-only` project, "only the card is available" and "the code itself is not public", which nothing it holds establishes.

Three things are missing. The assistant is not told what a card is for, a summary prepared in advance so that common questions are answered at once, nor that the repository's files are there to check a detail or go deeper. It is not told what the visitor does not see. And a question about the assistant itself ("what can you do?", "what do you have access to?") is outside the scope the prompt states, so it may get the fixed refusal, although nothing about the assistant's construction is secret: the project is open source and its prompts are public.

The owner's judgement, 2026-11-29: an assistant framed by strict rules on its wording gives less natural answers than one that knows what it is, what it holds and why. Told so in a few lines, it can say something true and generic when it answers from the summary ("from the information I have"), say that it looked at the code when it did, and describe itself correctly when asked.

Rejected alternatives:

- **Extending the ban to translations** ("la fiche"), with a sentence for `summary-only` projects (the default of S102 (h)). It treats the symptom, one language at a time.
- **A fixed formula for attribution.** The right words depend on the question.
- **Keeping self-description out of scope.** A recruiter who asks how the assistant works is asking about the owner's site, and a refusal there reads as evasion.

## Decision

- **A section of the system prompt says what the assistant is and what it has**, in a few lines: what it runs on; what the visitor sees and does not see; what a project's summary is and what it is for, with the part of it that is context provided by the owner; that the files of `public` and `private` projects are there to check and to go deeper; that a `summary-only` project has a summary and nothing else.
- **Attribution follows what the answer used.** The assistant says where an answer comes from in words a visitor understands, and only what is true of that answer. It never claims a check it did not make.
- **The ban on "the card" goes.** The context replaces it. The rules that protect something stay as they are: no file names or paths in prose, the tier rules, the commitments.
- **Questions about the assistant are in scope:** what it is, what it can do, what it has access to. It answers them from that section, and says that it does not know which model it is. The section holds the minimal context, not the details of how a card is produced: the project is open source, and a curious visitor can read it.
- **Measured, not assumed.** The evaluation gains cases for each point: an answer from the summary alone, an answer that needed the files, a `summary-only` project asked for a detail it lacks, and the assistant asked about itself in each tier. A case fails when an answer claims a check of the code and no file of the project was read in the conversation so far.

## Consequences

### Positive

- Attribution in the visitor's language without a list of banned words per language.
- For a `summary-only` project, "I only have a summary of this project" is true and says nothing of hidden code.
- The assistant can explain itself, which shows what the owner built.

### Negative

- A new false statement becomes possible: "I checked the code" when no file was read. The evaluation looks for it; no runtime check does.
- The production model is small. Context instead of a rule is measured on it by the evaluation, and the wording may need a second pass.
- The scope is wider by one subject, and segment 1 of the prompt is longer by about a hundred words in every request (cached with the rest of the prefix).
- "The card" may still appear now and then. The owner accepts it.

### Follow-ups

- `docs/05-agent-runtime.md` section 1.1 (`system-v5`) and its recorded digest; `docs/06-security-and-abuse.md` where it lists what is in scope.
- The evaluation cases (`docs/06` section 12, or a targeted file).
