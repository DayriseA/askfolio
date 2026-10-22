# Demo

> Card generated with the public prompt `card-public@1` and reviewed by the owner. Tier: public.

## What it is

Demo is a small TypeScript tool that turns plain notes into structured cards. It parses the text of a note, splits it into lines and renders each part as HTML, so that a portfolio page can show notes without any manual formatting. It is written for developers who keep notes in plain text files and want to publish them quickly.

## Role and context

Sole author of the project.

## Stack

- Languages: TypeScript
- Frameworks: Hono
- Infrastructure: Not documented.
- Tools: Not documented.

## Architecture

A parser splits the note into lines.

A renderer turns each line into an HTML paragraph.

## Highlights

- Parses notes without any dependency.
- Renders HTML paragraphs.
- Handles 120 requests per second according to its README.

## Challenges and decisions

- **Challenge.** Keeping the output predictable. **Decision.** Render one paragraph per line. **Rationale.** A simple mapping is easy to review.

## Metrics and facts

- Languages: TypeScript (12 lines)
- Files: 10
- Lines: 26
- Last commit: 2026-10-20
- Used by 3 teams
- Throughput: 120 requests per second
- Source files: 6 TypeScript files

## Links

- [Live demo](https://demo.example.dev)
- [Documentation](https://docs.example.dev/guide)
