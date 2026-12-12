# D7 — What the assistant knows about itself; languages

- **Status:** accepted
- **Date:** 2026-10-20

## Context

The system prompt gives the runtime assistant documents and three tools. An assistant framed only by rules on its wording, without knowing what those documents are, gives less natural and sometimes false answers: told never to say "the card", it says the same word in another language; for a `summary-only` project it may claim that "the code itself is not public", which nothing it holds establishes. An assistant that knows what it is, what it holds and why can say something true in its own words.

A question about the assistant itself ("what can you do?", "what do you have access to?") is a question about the owner's site. Nothing about the assistant's construction is secret: the project is open source and its prompts are public. Refusing such a question reads as evasion.

Languages raise three separate questions: the language of the project itself (code, documents, cards), of the widget's interface, and of the agent's answers. The owner targets French and international recruiters, and the portfolio has a French and English toggle. Passing the toggle's language to the agent was considered; it would force answers in that language even when the visitor writes in another one, which current models already handle by mirroring the user.

Rejected alternatives:

- **Lists of banned words**, extended language by language: they treat a symptom, one language at a time.
- **A fixed formula for attribution**: the right words depend on the question.
- **Keeping questions about the assistant out of scope.**

## Decision

- **A section of segment 1 says what the assistant is and what it has**, in a few lines: what it runs on, and that it does not know which model it is; what the visitor sees and does not see; what a project's summary is and what it is for, with the part of it that is context provided by the owner (D6); that the files of `public` and `private` projects are there to check a detail and go deeper; that a `summary-only` project has a summary and nothing else.
- **Attribution follows what the answer used.** The assistant says where an answer comes from in words a visitor understands, and only what is true of that answer. It never claims a check it did not make.
- **Questions about the assistant are in scope**, answered from that section. The section holds the minimal context, not how a card is produced: a curious visitor can read the open-source project.
- **The rules that protect something stay rules**: the tier rules, the commitments, and no file names or paths in prose unless the visitor asks about a file or the path is itself the answer, which is about clarity (the sources are listed under each answer), not secrecy.
- **Languages.** Code, documentation, identifiers and cards are in English. The widget's chrome (buttons, greeting, limit messages) exists in French and English, selected by its `lang` attribute. The agent answers in the language of the visitor's latest message, as segment 1 says. The widget's `lang` is never sent to the agent or used in the prompt.
- **Measured, not assumed.** The evaluation has cases for answers from the summary alone, answers that needed the files, a `summary-only` project asked for a detail it lacks, and the assistant asked about itself; a case fails when an answer claims a check of the code and, in the conversation so far, no file of the project was read and no search covered it (D10).

## Consequences

### Positive

- Attribution in the visitor's language without a list of banned words per language.
- For a `summary-only` project, "I only have a summary of this project" is true and says nothing of hidden code.
- The assistant can explain itself, which shows what the owner built.
- A visitor writing in any language gets answers in that language, and segment 1 stays byte-identical across languages, which preserves prompt caching.

### Negative

- A new false statement is possible: "I checked the code" when no file was read. The evaluation looks for it; no runtime check does.
- Segment 1 is longer by about a hundred words in every request, cached with the rest of the prefix.
- A French visitor reading English cards gets answers translated by the model on the fly.
- Adding a UI language means a new string set in the widget.

`docs/05-agent-runtime.md` section 1.1 holds the system prompt; `docs/08-widget.md` the string tables.
