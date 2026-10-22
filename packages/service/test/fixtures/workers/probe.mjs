// Stub extractor: reports what its sandbox allows, in a `probe` field the parent ignores (it only
// reads `ok` and `reason`): the environment it sees, and whether it can write a file, start a
// process or open a socket. Nothing is written when the permission model holds.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

function attempt(run) {
  try {
    run();
    return "allowed";
  } catch (error) {
    return error?.code ?? error?.name ?? "error";
  }
}

/** The outcome of opening a socket to a closed local port: denied, or allowed (refused). */
function connectOutcome() {
  return new Promise((resolve) => {
    try {
      const socket = connect({ host: "127.0.0.1", port: 1 });
      socket.on("error", (error) =>
        resolve(error?.code === "ECONNREFUSED" ? "allowed" : (error?.code ?? "error")),
      );
      socket.on("connect", () => {
        socket.destroy();
        resolve("allowed");
      });
    } catch (error) {
      resolve(error?.code ?? "error");
    }
  });
}

process.once("message", async (message) => {
  const probe = {
    env: Object.keys(process.env),
    bytes: message?.bytes?.byteLength ?? null,
    write: attempt(() => writeFileSync(join(tmpdir(), `askfolio-probe-${process.pid}.txt`), "x")),
    writeOwnDir: attempt(() => writeFileSync(new URL("./probe-output.txt", import.meta.url), "x")),
    spawn: attempt(() => {
      const result = spawnSync("true");
      if (result.error) throw result.error;
    }),
    net: await connectOutcome(),
    netPermission: process.permission?.has("net") ?? null,
    fsWrite: process.permission?.has("fs.write") ?? null,
    childProcess: process.permission?.has("child") ?? null,
    worker: process.permission?.has("worker") ?? null,
  };
  process.send({ ok: false, reason: "parse_error", probe }, () => process.exit(0));
});
