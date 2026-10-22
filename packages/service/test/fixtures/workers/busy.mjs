// Stub extractor: a synchronous infinite loop once the request arrived (a parse that never yields).
// Only `SIGKILL` from the parent stops it.
process.once("message", () => {
  for (;;) {
    // spin
  }
});
