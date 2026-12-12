# D1 — Agentic retrieval with three read-only tools; no RAG, no derived static views

- **Status:** accepted
- **Date:** 2026-10-19

## Context

The agent must answer questions about the owner's profile and about the code of each showcased project. The profile plus a dozen project cards is small (roughly 10k to 25k tokens); raw code is not: about 7 to 10 tokens per line, so 135k to 155k tokens for a 15k-line repository and over a million for ten repositories.

Three access strategies were compared:

- classic RAG: chunking, embeddings and a vector store;
- agentic search over files with read-only tools, as coding agents do;
- pre-digested knowledge injected into a cached prompt.

RAG tends to degrade answer quality, and vector search adds an embedding model, an index to rebuild and chunking choices to tune, for a corpus that does not need them.

Derived views generated at build time were also considered: a file tree, a map of symbol signatures, metrics (languages, line counts, test counts), dependency lists. They would let the agent answer structural questions without reading files. Each is another artefact to generate, version, filter and keep consistent with the snapshot, and another tool or prompt section to maintain. At a few hundred conversations a month, saving tool steps does not justify that pipeline.

## Decision

- Askfolio uses agentic retrieval only. The agent has exactly three read-only tools over the snapshot, `list_files`, `search_files` and `read_file`, and explores it the way a developer would.
- Pre-digested knowledge enters the prompt as the scope block: `PROFILE.md`, a project's `CARD.md`, or `index.md` (D6).
- There is no embedding model, no vector store and no chunking pipeline.
- The build produces no derived views: no trees, no signature maps, no metrics files. The card covers basic questions; for anything else the agent explores with its tools.
- A new capability for the agent (a fourth tool, a vector layer, a derived view) is a new decision, not an extension (`AGENTS.md` rule 2).

## Consequences

### Positive

- No index to build, version or keep consistent with the snapshot: the snapshot is plain files, the filtered repository content, the cards, the profile, the index and the manifest.
- Answers can cite the exact files read, which supports the transparency principle.
- The tool contract is small and auditable; it is also the security boundary (no path outside the scope view).

### Negative

- Questions that need exploration, structural ones included ("how is the repository organised?", "how many tests?"), cost several tool steps: more tokens and more latency than a single retrieval.
- Quality depends on the model's tool use, which makes the model choice (D3) and evaluation (D10) matter more.
- `search_files` is literal or regex search; conceptual queries rely on the model choosing good search terms.
- For `private` projects, structure is learned by reading code, which is why the validation layer (D8) applies whenever private files are touched.

`docs/05-agent-runtime.md` sections 3 and 4 define the tools, their bounds and the loop; ripgrep is part of the service image.
