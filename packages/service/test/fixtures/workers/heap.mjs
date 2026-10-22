// Stub extractor: grows the JavaScript heap until V8 aborts at the --max-old-space-size ceiling.
const kept = [];
process.once("message", () => {
  for (;;) kept.push({ index: kept.length, text: `item ${kept.length} ${Math.random()}` });
});
