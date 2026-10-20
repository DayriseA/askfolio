# D5 — No derived static views

- **Status:** accepted
- **Date:** 2026-10-19

## Context

Research reports 04 and 07 proposed generating derived views at build time: a file tree, a repository map of symbol signatures, metrics (languages, line counts, test counts), dependency lists. They would let the agent answer structural questions without reading files, and for private projects they would expose structure without implementation. Each view is another artefact to generate, version, filter and keep consistent with the snapshot, and another tool or prompt section to maintain. Expected traffic is a few hundred conversations a month, so saving tool steps does not justify the extra pipeline.

## Decision

The build produces no derived views: no trees, no signature maps, no metrics files. The card covers basic questions; for anything else the agent explores with `list_files`, `search_files` and `read_file`.

## Consequences

### Positive

- The snapshot contains only the filtered repository content, the cards, the profile, the index and the manifest.
- Fewer build steps and fewer artefacts to keep consistent.
- The tool surface stays at three tools.

### Negative

- Structural questions ("how is the repository organised?", "how many tests?") cost tool steps.
- For `private` projects, structure is learned by reading code, which is why the validation layer (D6) applies whenever private files are touched.

### Follow-ups

- If evaluation (D8) shows recurring expensive structural questions, the remedy is improving the card prompt first; reintroducing views needs a new decision.
