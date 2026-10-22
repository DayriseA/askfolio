# PDF fixtures of the job-offer tests

Every file here is written by `scripts/dev/make-pdf-fixtures.mjs` (task 21), a development-only script with no dependency: a minimal PDF writer over `node:crypto` and `node:zlib`. Regenerate them all, byte for byte, with:

```bash
node scripts/container.mjs -c 'node scripts/dev/make-pdf-fixtures.mjs'
```

The offer text is synthetic. `ZEBRAQUILL7731` is a marker the tests look for in the extracted text and make sure never reaches a log line or the state store.

| File | What it is | How it is made | Expected |
|---|---|---|---|
| `offer.pdf` | A two-page job offer with a text layer (Helvetica, WinAnsi), one text line per `Tj` | Text pages, uncompressed content streams | Text extracted, 2 pages |
| `pages-21.pdf` | 21 pages of one short line each | Text pages | `too_many_pages` under the default 20-page limit |
| `encrypted-user-password.pdf` | `offer.pdf` encrypted with a user password | Standard security handler revision 2 (RC4, 40-bit key, ISO 32000-1 §7.6.3 algorithms 2, 3 and 4), user `user-secret`, owner `owner-secret` | `encrypted` (pdf.js asks for a password) |
| `encrypted-owner-only.pdf` | `offer.pdf` encrypted with an owner password only | Same handler, empty user password | `encrypted` (pdf.js opens it, the service still refuses it) |
| `scanned.pdf` | One page holding only an 8 × 8 grey image, no text layer | Image XObject, Flate-compressed | No text: `422` at the route (below `ASKFOLIO_JOB_OFFER_MIN_CHARS`) |
| `huge-image.pdf` | The first page of the offer next to an image declared 60 000 × 60 000 RGB (10.8 GB decoded) with 4 KiB of data | Image XObject, Flate-compressed | Text extracted: text extraction never decodes images |
| `flate-bomb.pdf` | One page whose content stream inflates from about 256 KiB to 256 MiB of spaces | `deflateSync` level 9 of 256 MiB of `0x20` | The child is killed by the memory watchdog (`memory`) |
| `deep-nesting.pdf` | The first page of the offer with 60 000 nested arrays in its page dictionary | `[` × 60 000 then `]` × 60 000 | `parse_error`, without harm to the service |
| `truncated.pdf` | The first third of `offer.pdf`: no cross-reference table, no trailer | `offer.pdf` cut | `parse_error` |

A non-PDF uploaded with a `.pdf` name, an oversized upload and other multipart cases are built by the tests themselves (`test/job-offer/helpers.ts`, `multipartBody`).

The stub extractors of `../workers/` replace the real extractor in the worker tests; each file says what it does: `hang.mjs` (never answers), `busy.mjs` (a synchronous infinite loop), `allocate.mjs` (fills array buffers), `heap.mjs` (exhausts the V8 heap), `exit.mjs` (exits without answering), `bad-reply.mjs` (a reply of the wrong shape) and `probe.mjs` (reports what its sandbox allows).
