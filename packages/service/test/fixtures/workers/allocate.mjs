// Stub extractor: fills array buffers (outside the V8 heap, like an inflated decompression bomb),
// 8 MiB every 5 ms, up to 1 GiB, then waits. Only the parent's resident-memory watchdog stops it.
const chunks = [];
process.once("message", async () => {
  for (let i = 0; i < 128; i += 1) {
    chunks.push(Buffer.alloc(8 * 1024 * 1024, 1));
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  setInterval(() => undefined, 60_000);
});
