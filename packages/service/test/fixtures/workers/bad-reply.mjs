// Stub extractor: answers a reply of the wrong shape (more pages than allowed).
process.once("message", () => {
  process.send({ ok: true, text: "x", pages: 999, truncated: false }, () => process.exit(0));
});
