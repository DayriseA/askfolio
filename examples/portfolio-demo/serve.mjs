#!/usr/bin/env node
// Static server of the demo page (docs/08-widget.md §15): serves this folder on port 5173, the
// origin the development service allows (`ASKFOLIO_ALLOWED_ORIGINS=http://localhost:5173`). It
// copies the widget build into `assets/` at start and again whenever the build is newer, so a
// running `pnpm --filter @askfolio/widget dev` shows up on reload. Node built-ins only; GET and
// HEAD only; files of this folder only. It listens on localhost; only an explicit
// `--host <address>` changes that, as the container recipe does to publish the port:
// `node scripts/container.mjs --ports pnpm --filter ./examples/portfolio-demo dev --host 0.0.0.0`. Never run it together with the compose `demo` service, which uses the same port
// (S17).
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { copyAssets } from "./prepare-assets.mjs";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PORT = 5173;
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};
/** Only the page, its script and the copied widget are served (not this server or node_modules). */
const SERVED = new Set([
  "index.html",
  "demo.js",
  join("assets", "askfolio-chat.js"),
  join("assets", "askfolio-chat.js.map"),
]);

function hostArgument() {
  const index = process.argv.indexOf("--host");
  if (index !== -1 && process.argv[index + 1] !== undefined) return process.argv[index + 1];
  return "localhost";
}

/** The relative file a request path names, or `null`. */
function resolvePath(url) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(url, "http://localhost").pathname);
  } catch {
    return null;
  }
  const relative = normalize(pathname === "/" ? "index.html" : pathname.slice(1));
  return SERVED.has(relative) ? relative : null;
}

const server = createServer((request, response) => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }
  const relative = resolvePath(request.url ?? "/");
  if (relative?.startsWith("assets")) copyAssets();
  const file = relative === null ? null : join(ROOT, relative);
  if (file === null || !existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found\n");
    return;
  }
  response.writeHead(200, {
    "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
    "Cache-Control": "no-store",
  });
  response.end(request.method === "HEAD" ? undefined : readFileSync(file));
});

if (!copyAssets()) {
  console.warn(
    "packages/widget/dist/askfolio-chat.js is missing: run `pnpm --filter @askfolio/widget build`",
  );
}
const host = hostArgument();
server.listen(PORT, host, () => {
  console.log(`portfolio demo on http://localhost:${PORT}/ (listening on ${host})`);
});
