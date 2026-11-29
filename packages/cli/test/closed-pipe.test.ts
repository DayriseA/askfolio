// A reader that closes the pipe early (task 51, item (e)): `askfolio build | head -1` exits with the
// build's own code, 0 for a build that succeeds, as `askfolio guide | head` does; another stream
// error is thrown, as on a stream without a listener. The build runs in-process through `run`, its
// stdout a stream that fails every write after the first with `EPIPE`, as `process.stdout` does
// once `head` has exited.
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { validateSnapshot } from "@askfolio/shared/node";
import { describe, expect, test } from "vitest";
import type { CliContext } from "../src/environment.js";
import { run } from "../src/main.js";
import { guardStream, ownStreamErrors } from "../src/output.js";
import { localWorkspace, T1, type Workspace } from "./cards/local/fixture.js";

/**
 * A pipe whose reader takes the first `accepted` chunks, then closes it: every later write fails,
 * and the stream reports `EPIPE` as an `error` event.
 */
class ClosingReader extends EventEmitter {
  readonly chunks: string[] = [];
  failed = 0;

  constructor(readonly accepted = 1) {
    super();
  }

  write(chunk: string): boolean {
    if (this.chunks.length < this.accepted) {
      this.chunks.push(chunk);
      return true;
    }
    this.failed += 1;
    this.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    return false;
  }
}

async function runWith(
  fx: Workspace,
  argv: string[],
  stdout: CliContext["stdout"],
  stderrSink?: CliContext["stderr"],
) {
  let stderr = "";
  const context: CliContext = {
    env: fx.env,
    cwd: fx.ws,
    stdout,
    stderr: stderrSink ?? { write: (chunk: string) => (stderr += chunk) },
    now: () => T1,
  };
  const code = await run(argv, context);
  return { code, stderr };
}

describe("a reader that closes the pipe (askfolio build | head -1)", () => {
  test("a build that succeeds exits 0, runs to its end and writes its snapshot", async () => {
    const fx = await localWorkspace();
    const stdout = new ClosingReader();
    const result = await runWith(fx, ["build", "--no-cards"], stdout);
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    expect(stdout.chunks).toHaveLength(1);
    expect(existsSync(fx.state("lock.json"))).toBe(true);
    const validation = await validateSnapshot(fx.state("snapshot"));
    expect(validation.ok ? [] : validation.violations).toEqual([]);
  });

  test("a build that fails keeps its exit code", async () => {
    const fx = await localWorkspace();
    const stdout = new ClosingReader();
    // No card is prepared: every project fails with card_missing (exit 6).
    const result = await runWith(fx, ["build"], stdout);
    expect(result.code).toBe(6);
    expect(result.stderr).toContain("card_missing");
  });

  test("card prepare --all ends the same way", async () => {
    const fx = await localWorkspace();
    const stdout = new ClosingReader();
    const prepared = await runWith(fx, ["card", "prepare", "--all"], stdout);
    expect(prepared.code, prepared.stderr).toBe(0);
    expect(stdout.failed).toBeGreaterThan(0);
    expect(existsSync(fx.prepared("demo-summary", "prepare.json"))).toBe(true);
  });

  test("--json: a reader that closes the pipe before the document (head -c 0)", async () => {
    const fx = await localWorkspace();
    const stdout = new ClosingReader(0);
    const result = await runWith(fx, ["--json", "build", "--no-cards"], stdout);
    expect(result.code, result.stderr).toBe(0);
    expect(stdout.failed).toBe(1); // the document, written once at the end
    expect(existsSync(fx.state("lock.json"))).toBe(true);
  });

  test("2>&1: a standard error whose reader left; a failing build keeps its code", async () => {
    const fx = await localWorkspace();
    // Standard output is healthy; standard error is another stream, closed from its first write.
    const stdout = new ClosingReader(Number.POSITIVE_INFINITY);
    const stderr = new ClosingReader(0);
    const failed = await runWith(fx, ["build"], stdout, stderr);
    expect(failed.code).toBe(6);
    expect(stdout.failed).toBe(0);
    expect(stdout.chunks.join("")).toContain("card_missing");
    expect(stderr.failed).toBeGreaterThan(0);
    const built = await runWith(fx, ["--verbose", "build", "--no-cards"], stdout, stderr);
    expect(built.code).toBe(0);
  });
});

describe("the error listener of a stream (guardStream)", () => {
  const error = (code: string) => Object.assign(new Error(`write ${code}`), { code });

  test("EPIPE is quiet, another error is thrown, one listener however many runs", async () => {
    const sink = new ClosingReader();
    guardStream(sink);
    guardStream(sink);
    const context = { env: {}, cwd: "/", stdout: sink, stderr: sink, now: () => T1 };
    expect(await run(["--version"], context)).toBe(0);
    expect(await run(["--version"], context)).toBe(0);
    expect(sink.listenerCount("error")).toBe(1);
    expect(() => sink.emit("error", error("EPIPE"))).not.toThrow();
    expect(() => sink.emit("error", error("ENOSPC"))).toThrow("ENOSPC");
  });

  test("a command that owns the errors of a stream keeps them until the next guardStream", () => {
    const sink = new ClosingReader();
    // Not guarded yet: nothing to own, and no listener is added.
    ownStreamErrors(sink);
    expect(sink.listenerCount("error")).toBe(0);
    guardStream(sink);
    ownStreamErrors(sink);
    expect(() => sink.emit("error", error("ENOSPC"))).not.toThrow();
    guardStream(sink);
    expect(() => sink.emit("error", error("ENOSPC"))).toThrow("ENOSPC");
    expect(sink.listenerCount("error")).toBe(1);
  });

  test("a sink without events is left as it is", () => {
    const sink = { write: () => true };
    expect(() => guardStream(sink)).not.toThrow();
    expect(() => ownStreamErrors(sink)).not.toThrow();
  });
});
