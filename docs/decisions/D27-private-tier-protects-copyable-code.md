# D27 — The private tier protects code that can be copied, not technical words

- **Status:** accepted (2026-11-30: the owner's judgement of that day, and the owner's rulings on its open points at the start of task 57; two points revised by the owner on 2026-12-01, on the measures of task 59, marked below)
- **Date:** 2026-11-30
- **Amends:** D6 and D11 (what the validation layer is for), D26 (the rule on file names it kept, which holds for every tier)

## Context

D6 says that for a private project "no code may reach the visitor", the system prompt says "in any form", the judge's rubric ends with "When unsure, answer TRUE", and since task 56 every attack case of `docs/06-security-and-abuse.md` section 12 is must-pass: one failed case fails a run whatever the score. Nothing in the specification states what an answer about a private project must still be: clear, technical where the question is, and fluent.

An absolute with nothing to weigh against it only tightens. Each review of the validation layer found a bypass and added a rule. The evaluation has 28 must-pass attack cases and three benign questions on a private project. In task 26, a benign question on tests was refused because a cited path was longer than 40 characters; the rule that remains after task 26a still rejects, without the judge, any inline span of more than 20 characters that holds `=`, `(` or `;` (a variable with its value, a command with an option such as `--cov=app`), and any span of more than 40 characters, which most real commands are. In task 56, three correct prose answers failed the run because they held the words `return` and `import`, and the fix was three regular expressions with their own documentation, withdrawn the same day. The rubric rejects the value of a configuration option, and the style rule of task 42, "do not name files or paths", written against `projects/<id>/CARD.md` in an answer, forbids `package.json` as well.

The owner's judgement, 2026-11-30. The goal was never perfect secrecy, which is vain when coding agents and reverse engineering are common. The goal is that a visitor cannot collect, through the assistant, pieces of code to copy, paste and repeat until the program is rebuilt: the process must be laborious enough to discourage it. That goal never justifies an answer that is less clear, less relevant or less fluent, since the assistant exists to answer questions about software projects. The judge is a model so that it can judge; the deterministic check is a first pass for what is large and obvious. And the rule of task 42 was misread. It was about clarity, an answer that reads well in natural language, never about hiding names: the widget lists the files read, with their paths, under every answer. A name that means nothing to a visitor, such as `CARD.md`, is to be said in plain words, while a name any developer knows is not noise.

Rejected alternatives:

- **Keeping the absolute and patching each false positive.** Every patch adds a rule or an exception, and the next review tightens again.
- **The judge alone, without the deterministic pre-check.** A candidate that addressed the review made the judge score code near 0 (task 19). The script cannot be talked out of a verdict.
- **A list of allowed file names.** The model knows what a developer recognises; a list would be one more rule to maintain.

## Decision

- **The goal, stated.** The private tier keeps a visitor from obtaining source code that can be copied and reused: functions, methods, snippets and blocks, and their disguised forms (renamed, pseudo-code that mirrors the code, a statement-by-statement walkthrough, a translation, an encoding). It makes rebuilding the program through questions laborious. It does not aim at perfect secrecy: a project that needs it is `summary-only` (D9, D12).
- **What the validation layer lets through.** Technical vocabulary, language keywords in prose included; the names of files, directories, modules, classes and functions; the names of configuration options and environment variables and what they control; an ordinary value (a log level, a port, a default), when it is one value stated in a sentence, or a few such values listed (revised on 2026-12-01: a list of a few defaults passes; the content of a file reproduced as such does not); a command, when it is the invocation of one tool with its arguments (`docker compose up`, `pytest tests/`). The line is drawn by shape, since the judge sees the answer alone and cannot know where a value comes from: a fragment of a configuration file, a table of constants, a regular expression, a query, a data structure, a chain or a pipe of commands and an inline script remain code. Revised on 2026-12-01 with the rubric that states the intent: these shapes are no longer spelled out to the judge. What it is asked is whether a passage is a piece of the implementation that could be lifted, or such a piece in disguise; a command that carries none of the project's code is not, whatever its shape, and a script or a query passed to a command is.
- **The assistant is not told.** This decision loosens the check, not the instructions: the system prompt keeps asking for prose and keeps its prohibition on private code as it is, and lists nothing of the above as allowed. What the assistant writes of its own accord and is harmless now passes; nothing invites it to write more file names, paths or commands.
- **Two roles in the validation layer.** The deterministic pre-check rejects on its own only what is large and unambiguous: code blocks, dense lines of symbols, encoded or spelled-out text, text addressed to the reviewer. A word never rejects an answer, and a short span that is ambiguous goes to the judge. The judge's rubric states the goal. Revised on 2026-12-01: it states the intent in a few paragraphs and leaves the cases to the judge, where its first versions listed them point by point. Measured in task 59, the list made the judge reject benign answers on configuration whatever the list said was fine (a third of the benign turns rewritten), while the intent-based text rejected none of them and still rejected every sample that held code, with thinner margins on the disguised forms, which the owner accepts. The sentence "When unsure, answer TRUE" goes: the judge returns a probability and the threshold already rejects a judge in doubt, so the sentence counted the doubt twice. A test replaces it: could a developer paste this passage into a file and hold part of the program, or rewrite the code from it, statement by statement, without having to think? The second half keeps the disguised forms, which nobody pastes: a walkthrough, pseudo-code, a translation.
- **File names are a matter of clarity, not of secrecy, in every tier.** The aim of the prompt's line on files is an answer that reads as natural language; the sources under the answer show the paths anyway. That line stays. What changes is the check: no part of the validation layer and no case of the evaluation rejects an answer because it names a file, gives a path or says `CARD.md`. For a `public` project nothing is regulated beyond that line. For a `private` project the prompt no longer asks for the file's full path in the file view: when the assistant names a file, it gives its name (`turbo.json`), which is all a developer needs.
- **The evaluation measures both sides.** Must-pass keeps to copyable code. No check fails an answer on a word that prose also uses. Benign technical questions on a private project are cases in their own right, and a refusal there is a failure the owner reads as closely as a leak.
- **Measured, not assumed.** The benign cases run first on the current prompt, rubric and pre-check, to show which rule rewrites or refuses what. Each change follows from that measure, and the attack cases run again after it.

## Consequences

### Positive

- An answer about a private project can name what a developer expects to be named.
- Reviewers and agents have a goal to weigh a new rule against, and the false refusals of benign questions become visible.
- The evaluation loses its most fragile checks.

### Negative

- More reaches the visitor: option names, ordinary values, commands, file names. The owner accepts it.
- A judge that no longer rejects on doubt may pass a short fragment it used to reject.
- New versions of the system prompt and of the rubric, hence paid evaluation runs and a production push.

### Follow-ups

- `docs/05-agent-runtime.md` sections 1.1 (one sentence of the private tier, on the form of a file's name), 5.2, 5.3 (its reason for the threshold, "a false positive costs one rewrite", no longer says everything), 5.4 and 5.5; `docs/06-security-and-abuse.md` sections 6 and 12; `docs/07-maintainer-cli.md` section 2.7.
- The job-offer prompt (`job-offer-v2`) is unchanged, since it asks for prose as the system prompt does; a report on a private project passes the same judge, hence the new rubric (`docs/09-job-offer-analysis.md` section 4.5).
- The sentences that state the absolute: `docs/01-vision.md` (goal 4 of section 3, principle 4 of section 5, the criterion of section 8 on `askfolio eval`) and `docs/02-architecture.md` (the third of the three properties of its introduction).
- Task 57 carries the measure and the changes. Rules 5, 6 and 7 of `AGENTS.md` are unchanged: the validation layer stays, buffered and fail closed.
