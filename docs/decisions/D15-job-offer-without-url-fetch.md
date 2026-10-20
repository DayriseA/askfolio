# D15 — Job offer without URL fetching in V1

- **Status:** accepted
- **Date:** 2026-10-20

## Context

Job-offer analysis is a first-class feature and a gap in existing projects (research report 01). Visitors could provide an offer as pasted text, a PDF, or a URL. Research report 02 showed that fetching a URL supplied by an anonymous visitor turns the service into an outbound HTTP client: it needs SSRF protection (private and link-local addresses, DNS rebinding), redirect limits, size and time limits, content-type handling, and isolation. Pasted text and PDFs cover the common recruiter workflow without that surface. PDF extraction is done server-side in the service's own code, the most portable option behind an OpenAI-compatible interface.

## Decision

In V1, `POST /v1/job-offer` accepts pasted text or a PDF upload only. PDF text is extracted in a separate worker process with memory and time limits, and the file is discarded. URL fetching is in the backlog, together with its web-security requirements.

## Consequences

### Positive

- The service makes no outbound request on behalf of visitors; its only outbound calls go to the LLM provider, the judge and Turnstile.
- Least privilege holds: there is still no network tool or fetcher.

### Negative

- A recruiter with only a link must copy the text or save the page as a PDF.

### Follow-ups

- `docs/09-job-offer-analysis.md` defines inputs, extraction limits and the report schema.
- `docs/06-security-and-abuse.md` defines PDF handling.
- A future URL feature needs its own decision.
