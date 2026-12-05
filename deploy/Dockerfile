# syntax=docker/dockerfile:1
# Askfolio generic service image (docs/06-security-and-abuse.md section 7, docs/02-architecture.md
# section 4). It holds the service and its production dependencies only: no owner content, no
# CLI, no git, no curl, no compiler (AGENTS.md rules 3 and 15). The owner image adds the snapshot
# on top of it at /snapshot (`askfolio push --target fly`, docs/04-snapshot-and-manifest.md
# section 9.1); local development bind-mounts it there read-only (deploy/docker-compose.yml).
#
#   docker build -f deploy/Dockerfile --build-arg REVISION="$(git rev-parse HEAD)" -t askfolio:<version> .
#
# The build context is the repository root, narrowed by deploy/Dockerfile.dockerignore to the
# workspace manifests and the package sources: `.env*`, `snapshot/`, `.git` and `working_docs/`
# never enter it. packages/service/test/image.test.ts checks the rules of this file statically.

# The version label must equal the CLI version: `askfolio push` reads it and deploys the Convex
# functions of the CLI's own version (docs/07-maintainer-cli.md section 2.6 step 1). The default is
# the version of the workspace's package.json files; the build stage refuses any other value.
# The revision label must equal the git commit the CLI was built from (`REVISION`, the same
# section): the build passes it, since `.git` never enters the build context and nothing in the
# image runs git (AGENTS.md rule 3). Without it the label is empty and `push` refuses the image.
ARG ASKFOLIO_VERSION=0.2.0
# The pnpm of the root `packageManager` field (checked by the build stage and by image.test.ts).
ARG PNPM_VERSION=12.11.2

FROM node:26-bookworm-slim AS build
ARG ASKFOLIO_VERSION
ARG PNPM_VERSION
WORKDIR /src
RUN npm install --global "pnpm@${PNPM_VERSION}" && npm cache clean --force
# Every workspace manifest of pnpm-workspace.yaml first, so the install layer is cached until a
# manifest or the lockfile changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/state/package.json packages/state/
COPY packages/service/package.json packages/service/
COPY packages/cli/package.json packages/cli/
COPY packages/widget/package.json packages/widget/
COPY examples/portfolio-demo/package.json examples/portfolio-demo/
RUN node -e ' \
    const fs = require("node:fs"); \
    const read = (p) => JSON.parse(fs.readFileSync(p, "utf8")); \
    const want = process.env.ASKFOLIO_VERSION; \
    const pm = read("package.json").packageManager; \
    if (pm !== `pnpm@${process.env.PNPM_VERSION}`) { console.error(`PNPM_VERSION does not match packageManager ${pm}`); process.exit(1); } \
    for (const p of [".", "packages/cli", "packages/service", "packages/state", "packages/shared", "packages/widget", "examples/portfolio-demo"]) { \
      const v = read(`${p}/package.json`).version; \
      if (v !== want) { console.error(`ASKFOLIO_VERSION ${want} differs from ${p} version ${v}`); process.exit(1); } \
    }' \
  && pnpm install --frozen-lockfile
COPY packages ./packages
# The service and the workspace packages it depends on (@askfolio/state, @askfolio/shared), then
# a standalone copy of the service with its production dependencies only, in /out/app so that
# the final stage gets /app itself with its mode too. Directories 0555 and files 0444 (symbolic
# links of node_modules are left as they are), owned by root: the final stage copies them as is.
RUN pnpm --filter "@askfolio/service..." run build \
  && pnpm --filter @askfolio/service deploy --prod /out/app \
  && find /out/app -type d -exec chmod 0555 {} + \
  && find /out/app -type f -exec chmod 0444 {} + \
  && chown -R -h 0:0 /out/app

FROM node:26-bookworm-slim AS runtime
ARG ASKFOLIO_VERSION
LABEL org.opencontainers.image.title="askfolio" \
      org.opencontainers.image.description="Askfolio HTTP service" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${ASKFOLIO_VERSION}"
# ripgrep from Debian for `search_files` (spawned without a shell and with an empty environment,
# found at /usr/bin/rg). The package managers of the base image (npm, npx, corepack, yarn) and its
# entrypoint script are removed: nothing at run time installs or runs packages. /snapshot is the
# snapshot mount point, empty, root-owned, mode 0555: the owner image's `ADD snapshot.tar
# /snapshot/` keeps an existing directory's mode and owner (the archive has no root entry, and
# BuildKit would otherwise create the directory 0755), and the compose bind mount covers it.
# On Fly the root file system is writable: the only directory uid 1000 may write is /tmp (the
# service writes nothing to disk), so the home of `node` (empty, kept as HOME) and the other
# world-writable directories of the base image, /var/tmp and /run/lock, become root-owned 0555.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends ripgrep \
  && rm -rf /var/lib/apt/lists/* \
  && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
     /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* \
     /usr/local/bin/docker-entrypoint.sh \
  && mkdir -m 0555 /snapshot \
  && rm -rf /home/node && mkdir -m 0555 /home/node \
  && chmod 0555 /var/tmp /run/lock
# Memory (docs/06 section 7): the service's V8 heap ceiling, old space 160 MiB plus a young
# generation of 3 x 8 MiB (184 MiB in all), the PDF worker at its kill ceiling (about 200 MiB) and
# Node's memory outside the heap fit the 512 MB VM; the arithmetic is in docs/06 section 7.
ENV NODE_ENV=production \
    NODE_OPTIONS="--max-old-space-size=160 --max-semi-space-size=8"
COPY --from=build /out/ /
WORKDIR /app
EXPOSE 8787
USER node
ENTRYPOINT []
# The `start` script of @askfolio/service: the entry point built by task 14.
CMD ["node", "dist/main.js"]
# Last, so a new commit rebuilds no layer: a label is metadata only.
ARG REVISION=""
LABEL org.opencontainers.image.revision="${REVISION}"
