# D1 — Agentic retrieval, no RAG or embeddings

- **Status:** accepted
- **Date:** 2026-10-19

## Context

The agent must answer questions about the owner's profile and about the code of each showcased project. Research report 04 measured that the profile plus a dozen project cards is tiny (roughly 10k to 25k tokens), while raw code is not: about 7 to 10 tokens per line, so 135k to 155k tokens for a 15k-line repository and over a million for ten repositories. Three access strategies were compared: classic RAG (chunking plus embeddings and a vector store), agentic search over files with read-only tools as Claude Code and Codex do, and pre-digested knowledge injected into a cached prompt. The owner's past experience is that RAG solutions degrade answer quality, and vector search adds an embedding model, an index to rebuild and chunking choices to tune, for a corpus that does not need it.

## Decision

Askfolio uses agentic retrieval only. The agent has exactly three read-only tools over the snapshot, `list_files`, `search_files` and `read_file`, and explores it the way a developer would. Pre-digested knowledge enters the prompt as the scope block (`PROFILE.md`, a `CARD.md`, or `index.md`, see D4). There is no embedding model, no vector store and no chunking pipeline.

## Consequences

### Positive

- No index to build, version or keep consistent with the snapshot; the snapshot is plain files.
- Answers can cite the exact files read, which supports the transparency principle.
- The tool contract is small and auditable; it is also the security boundary (no path outside the scope view).

### Negative

- Questions that need exploration cost several tool steps: more tokens and more latency than a single retrieval.
- Quality depends on the model's tool-use ability, which makes the model choice (D2) and evaluation (D8) matter more.
- `search_files` is literal or regex search; conceptual queries rely on the model choosing good search terms.

### Follow-ups

- `docs/05-agent-runtime.md` defines the tool bounds (entry counts, result caps, read windows, time limits) and the maximum number of steps.
- ripgrep must be present in the service image.
- If evaluation ever shows that a large project cannot be explored well, any vector layer requires a new decision superseding this one.
