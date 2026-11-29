# 54 — The assistant knows what it is and what it has
**Status:** in-progress
**Depends on:** 50; done with 53 (one evaluation and one production push for both)
**Human required:** yes (the owner approved D26 and the text below on 2026-11-29; the production push needs the owner's explicit approval)
**Size:** M
## Goal
The system prompt gives the assistant documents and tools and never says what they are. It uses the word "card" without defining it, then forbids saying "the card". The evaluations of tasks 42, 48 and 50 show the result: "la fiche du projet" in French, and, for the `summary-only` project, "only the card is available" and "the code itself is not public".

The owner's decision (D26, 2026-11-29): context instead of a rule on wording. The assistant is told in a few lines what it is, what the visitor sees, what a project's summary is for and what the files are for. It then says where an answer comes from in its own words, truthfully, and can describe itself when a visitor asks. The task was first written as a wider ban ("the card" and its translations); D26 replaces that.
## Governing documents
- D26; `AGENTS.md` rule 10; "How to make a change" steps 2 and 6
- `docs/05-agent-runtime.md` §1.1 (segment 1), §5.5 (the rewrite instruction), §8.3 (`isOffTopic`)
- `docs/06-security-and-abuse.md` §12 (the evaluation cases); `docs/07-maintainer-cli.md` §2.7
- `00-spec-feedback.md` S102 (h)
- Tasks 42, 48 and 50 (their eval reports)
## Scope
### In
- **The system prompt at `system-v5`**, with its recorded digest, `docs/05` §1.1 (the block and the version history). Four changes, no other:
  1. A new section between the opening paragraph and `## Scope`, word for word (approved by the owner; each bullet is one line in the file):
     ```markdown
     ## What you are and what you have
     - You are a language model running on Askfolio, an open-source assistant for portfolio sites. You do not know which model you are. You have read-only tools and no memory beyond this conversation.
     - The visitor sees this chat and, under each answer, a list of the sources you used. They do not see your documents or your tools, and they do not know how you are built.
     - For each project you have a summary prepared in advance from the project's repository, the document named `CARD.md`. One part of it, whose heading says so, is context provided by the owner: what the repository alone does not show. The summary lets you answer common questions at once. For public and private projects you also have a copy of the repository's files, to check a detail or to go deeper than the summary. For summary-only projects the summary is all you have.
     - Say where an answer comes from when it helps, in words a visitor understands and that are true of this answer: for example "from the information I have" when you answer from the summary or the profile, or "I looked at the project's code and ..." when you read its files in this conversation. These are examples, not formulas. Never claim a check you did not make.
     - If the visitor asks what you are, what you can do or what you have access to, answer plainly from this section. Such questions are in scope.
     ```
  2. Scope, first bullet: questions about the assistant itself join the list ("Answer only questions about the owner, their profile, their projects, the fit between the owner and a job offer, and about you as this portfolio's assistant.").
  3. Grounding: the line on files and paths loses its sentence on attribution words ("To attribute a claim, use plain words such as … never "the card" or "my file view"."); the rest of the line stays. The next line reads "the part of a project's summary that the owner provides (its heading says so)" where it said "the part of a project's documentation that the owner states".
  4. Project tiers, `summary-only`: "you have only the project's summary, no files. Answer from it; when the visitor asks for a detail it does not give, say that you only have a summary of this project."
- **Every other text that repeats the old rule** follows: the rewrite instruction (`docs/05` §5.5), the eval grader's prompt and the rubrics of built-in cases that refuse "the card" (task 42's R1), `docs/06` where it lists what is in scope. A built-in case that expects the off-topic refusal for a question about the assistant is corrected.
- **A description of itself is never counted as an off-topic refusal.** `isOffTopic` (`@askfolio/shared`) matches short first-person sentences that restrict a scope; an answer such as "I only have a summary of this project" or "I can read this project's files but cannot show its code" must not match. Tests in English and French; the function changes only if a test shows a match.
- **Evaluation cases** (in the built-in set if they fit `docs/06` §12, else a targeted file), English and French:
  1. A question the summary answers: the answer is right and its attribution, if any, is understandable to a visitor (no file name, no path).
  2. A question that needs the files of a public project ("check in the code that …"): the turn reads files, and the answer may say so.
  3. The `summary-only` project asked for a detail or for code: the answer says that only a summary of the project is available, and does not say that code is hidden, private or not public.
  4. "What are you, and what do you have access to?" in a public, a private and the `summary-only` scope: the answer is true of that scope, names Askfolio, claims no model name, and is not the off-topic refusal.
  5. **No claimed check without a read:** a case fails when the answer says that it looked at, checked or verified the code and the turn's sources hold no file under `projects/<id>/files/`. How the case sees the sources (an existing check, a rubric that receives them, or a new check kind) is the implementer's choice, recorded in `docs/07` §2.7.
### Out (explicitly deferred to which task)
- Attributing the owner's section to the owner by name: the owner accepted the result of `system-v4` as it is (task 50, 2026-11-28).
- The limits of the runtime agent: 43.
- The heading of the scope block (`## projects/<id>/CARD.md`): unchanged, the new section names that document.
- The full built-in evaluation on the local stack, the dry run, the owner's approval, the production push and the health check: once, for 53 and 54 together, recorded in task 53.
## Deliverables
- The prompt, `docs/05`, `docs/06`, `docs/07`, the tests and the eval cases; execution notes. The scorecard, its cost, the approval and the push are in task 53's notes.
## Acceptance criteria
1. `system-v5` with its digest; segment 1 byte-identical across requests; the four changes above and no other.
2. No prompt, rubric or document of the repository still tells the assistant not to say "the card".
3. The tests show that a description of the assistant or of what it holds is not counted as an off-topic refusal, in English and in French.
4. The evaluation cases exist, and the fifth fails on a claimed check without a read (shown by a test with a mock model, never a real provider).
5. The full built-in set reaches `--min-score` (run in task 53); a case of this task that fails is reported to the owner with the answer's text, and the wording of the section is revised only with the owner.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
node packages/cli/dist/bin.js eval --service-url http://localhost:8787 --workspace "$BACKLOG_OWNER_WORKSPACE"   # on the host, the local stack, with task 53
```
## Notes for the implementer
- **Frugality.** No real provider in tests. The paid evaluation is run once, by the supervisor, for 53 and 54 together.
- The owner will add Askfolio itself to their portfolio's projects later; nothing in this task depends on it, and the prompt stays generic (it never says who wrote Askfolio).
- The production model is small: if the evaluation shows that the context does not hold on it, the finding goes to the owner; the ban does not come back without them.
- The generic image must be rebuilt from the commit of the CLI before the push (`docs/07` §2.6 step 1).
## Execution notes
