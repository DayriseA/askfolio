# D25 — What an owner does not want a card to name

- **Status:** accepted
- **Date:** 2026-11-29
- **Amends:** D24 (third parties are the owner's call)

## Context

D24 leaves the naming of people and organisations to the owner: the operating agent lists the names a card would hold, and the owner approves them. It gives the opposite decision no home. For a client project the owner decided that the card names no company, brand or domain of the product, its publisher or the client. That decision lives in a comment of `askfolio.yaml`, which no card writer reads. The operator carried it in the writer's brief and searched the card by hand after each write (`docs/12-operator-guide.md` section 4.3), against the guide's own rule that a brief is not a source: nothing keeps a brief, so the next writer of the card does not know the limit, and no check knows it either.

The same work showed two smaller things. The card prompts disagree on one date: rule 9 tells the writer not to repeat the date of the last commit in the owner's section, and rule 8 lets that section state the dates of the owner's inputs, where a period the owner states often ends on that day. And a new version of the card prompts makes every card stale at once, including those whose text has no reason to change; tasks 48 and 50 each put such cards back from their task file, since the guide does not say how.

Rejected alternatives:

- **The limit in the owner notes.** The notes are what a card may say. A list of what it must not say, inside the document the writer draws from, mixes the two, and a program cannot check a sentence of the notes.
- **Sentences only, no check.** The writer follows them, but a name that slips through is found by a reader or not at all.
- **Terms only, no sentence.** The check catches what the owner listed; the writer never learns the general rule, so a name the owner did not think of passes.
- **Patterns (regular expressions).** More ways to write a pattern that matches nothing; plain strings cover names, brands and domains.
- **Giving the limit to the runtime assistant.** The terms would sit in the prompt of a public service.

## Decision

- **Two optional keys of a project's `card` in `askfolio.yaml`.** `card.restrictions`: sentences in the owner's words, on what the card must not name or state. `card.forbiddenTerms`: strings the card must not hold.
- **The writer follows the limit.** `card prepare` copies both into `input.json`. The three card prompts tell the writer to follow them in every field, the owner's section included, where they prevail over what the notes or the files name, and never to say that something is withheld.
- **The CLI checks what a program can check.** `card check` and `build` refuse a card when its rendered text, or the project's line of `index.md`, holds a forbidden term, compared without case. The message names the term's key and the part of the card, never the term. The owner's own `card.facts` and `card.links` are part of the rendered card, so a term there is refused too.
- **This is not the check on names D24 rejected.** The program does not guess what a name is: the owner declares the terms. The sentences state the general rule, the terms catch what the owner knows of, and the independent review of D24 reads the rest.
- **The terms are private.** They exist in `askfolio.yaml` and in the prepared directory. No snapshot file, report, log line or lock field holds one. Both keys are inputs of the card's key, as hashes.
- **The date rule.** The owner's section states the dates the owner's inputs state, the day of the last commit included. The ban on repeating the commit date holds for the card's metrics and facts only.
- **Card prompts at version 5.** The guide gains the routine for cards whose text does not change after a new prompt version: prepare, put the kept card back, check, independent review; the owner sees only the cards a new rule made the writer change. The routine does not apply when the project's files or the owner's inputs changed since the card was written.

## Consequences

### Positive

- An owner's limit survives the next writer and the next prompt version, and the brief goes back to carrying no content.
- A forbidden term cannot reach a card or the index unnoticed.
- The two date rules agree, and unchanged cards have a written routine.

### Negative

- The limit covers the card and the index only. For a `public` or `private` project, the files of the snapshot may hold a term, and the runtime assistant can read them: a project whose files name what the owner wants unnamed needs `summary-only` or an exclusion rule.
- Terms are compared as substrings: a term that is also a common word, or part of one, refuses cards that never meant it. The owner chooses terms that are specific.
- The check catches declared terms only; a sentence of `card.restrictions` is followed by the writer and read by the reviewer, not proved.
- Every card is stale once under version 5.

### Follow-ups

- `docs/04-snapshot-and-manifest.md` sections 1 and 6; `docs/07-maintainer-cli.md` (`card prepare`, `card check`, `build`); `docs/12-operator-guide.md` sections 4.3, 4.5 and 4.6.
- The three card prompts and their recorded digests.
