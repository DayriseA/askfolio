# D11 — Job-offer analysis without URL fetching

- **Status:** accepted
- **Date:** 2026-10-20

## Context

Job-offer analysis is a first-class feature and a gap in existing portfolio assistants. Visitors could provide an offer as pasted text, a PDF or a URL. Fetching a URL supplied by an anonymous visitor turns the service into an outbound HTTP client: it needs SSRF protection (private and link-local addresses, DNS rebinding), redirect limits, size and time limits, content-type handling and isolation. Pasted text and PDFs cover the common recruiter workflow without that surface. PDF extraction runs in the service's own code, the most portable option whatever the model provider.

## Decision

- `POST /v1/job-offer` accepts pasted text or a PDF upload only.
- PDF text is extracted in a separate worker process with memory and time limits, and the file is discarded. Neither the PDF nor the offer's text is stored (`AGENTS.md` rule 9).
- URL fetching is not planned (`docs/11-scope.md` section 2); it would need its own decision, with its web-security requirements.

## Consequences

### Positive

- The service makes no outbound request on behalf of visitors; its outbound calls go only to the model providers, the judge, Turnstile and the state store.
- Least privilege holds: there is no network tool or fetcher.

### Negative

- A recruiter with only a link must copy the text or save the page as a PDF.

`docs/09-job-offer-analysis.md` defines the inputs, the extraction limits and the report; `docs/06-security-and-abuse.md` the PDF handling.
