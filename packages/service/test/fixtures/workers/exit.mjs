// Stub extractor: exits without answering (a crash).
process.once("message", () => process.exit(3));
