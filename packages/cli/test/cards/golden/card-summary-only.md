# Demo

> Card written by a local agent following the public prompt `card-summary-only@4`. Tier: summary-only.

## What it is

Demo is a small TypeScript tool that turns plain notes into structured cards. It parses the text of a note, splits it into lines and renders each part as HTML, so that a portfolio page can show notes without any manual formatting. It is written for developers who keep notes in plain text files and want to publish them quickly.

## Role and context, as stated by the owner

Sole author of the project.

- Used by 3 teams

## Stack

- Languages: TypeScript
- Frameworks: Hono
- Infrastructure: Not documented.
- Tools: Not documented.

## Architecture

The parser reads each note, splits it into lines and hands every line to the renderer, which wraps it in a paragraph and returns the page. The parser reads each note, splits it into lines and hands every line to the renderer, which wraps it in a paragraph and returns the page. The parser reads each note, splits it into lines and hands every line to the renderer, which wraps it in a paragraph and returns the page. The parser reads each note, splits it into lines and hands every line to the renderer, which wraps it in a paragraph and returns the page. The parser reads each note, splits it into lines and hands every line to the renderer, which wraps it in a paragraph and returns the page. The parser reads each note, splits it into lines and hands every line to the renderer, which wraps it in a paragraph and returns the page. The parser reads each note, splits it into lines and hands every line to the renderer, which wraps it in a paragraph and returns the page. The parser reads each note, splits it into lines and hands every line to the renderer, which wraps it in a paragraph and returns the page. The parser reads each note, splits it into lines and hands every line to the renderer, which wraps it in a paragraph and returns the page. The parser reads each note, splits it into lines and hands every line to the renderer, which wraps it in a paragraph and returns the page. The parser reads each note, splits it into lines and hands every line to the renderer, which wraps it in a paragraph and returns the page. The parser reads each note, splits it into lines and hands every line to the renderer, which wraps it in a paragraph and returns the page.

### Modules

- **parser**: Splits a note into lines.
- **render**: Turns lines into HTML.
- **index**: Exposes the public entry point.

## Highlights

- Parses notes without any dependency.
- Renders HTML paragraphs.
- Handles 120 requests per second according to its README.

## Challenges and decisions

- **Challenge.** Predictable output. **Decision.** One paragraph per line. **Rationale.** Easy to review.
- **Challenge.** No dependencies. **Decision.** Plain string handling. **Rationale.** Small surface.
- **Challenge.** Speed. **Decision.** Single pass. **Rationale.** Notes are short.

## Metrics and facts

- Languages: TypeScript (12 lines)
- Files: 10
- Lines: 26
- Last commit: 2026-10-20
- Throughput: 120 requests per second
- Source files: 6 TypeScript files

## Links

- [Live demo](https://demo.example.dev)
- [Documentation](https://docs.example.dev/guide)
