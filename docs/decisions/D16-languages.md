# D16 — Languages

- **Status:** accepted
- **Date:** 2026-10-20

## Context

The owner is French-speaking and targets both French and international recruiters; the portfolio has a French/English toggle. No existing portfolio agent handles multilingual use (research report 01). Three separate language questions arise: the language of the project itself (code, docs, generated cards), the language of the widget's interface, and the language of the agent's answers. Passing the portfolio's toggle language to the agent was considered; it would force answers in the toggle language even when the visitor writes in another one, which current models already handle by mirroring the user's language.

## Decision

- Code, documentation, identifiers and generated cards are in English.
- The widget's chrome (buttons, greeting, suggested questions, limit messages) is available in French and English, selected by the `lang` attribute, aligned with the portfolio's toggle.
- The agent answers in the language of the visitor's message. This is written in the system prompt.
- The widget's `lang` is not sent to the agent or used in the prompt.

## Consequences

### Positive

- A visitor writing in any language gets answers in that language.
- The common system prompt stays byte-identical across languages, which preserves prompt caching.
- One documentation language for contributors.

### Negative

- A French visitor reading English cards gets answers translated by the model on the fly; quality depends on the model.
- Adding a UI language requires a new string set in the widget.

### Follow-ups

- `docs/08-widget.md` defines the string tables and fallback language; `docs/05-agent-runtime.md` contains the language instruction.
- The journal's V1 scope sentence mentioning "answers in the widget language" is superseded by this decision.
