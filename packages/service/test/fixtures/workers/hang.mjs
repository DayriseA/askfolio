// Stub extractor: receives the request and never answers (a parse that loops forever, without
// blocking the event loop). The parent must kill it at its timeout.
process.once("message", () => {
  setInterval(() => undefined, 60_000);
});
