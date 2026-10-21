# Askfolio development container (task 02a, answer to S01 in working_docs/backlog/00-spec-feedback.md).
# Linux toolchain in which agents and developers run every development command (pnpm install, lint,
# typecheck, test, build, task verification commands) with real POSIX semantics. Not the service
# image: that is deploy/Dockerfile. Run it through `node scripts/container.mjs`, which passes the
# pnpm version of the root `packageManager` field and tags the image by content.
# The build context is this directory only: no repository file, `.env` or secret enters the image;
# the repository is bind-mounted at /workspace at run time (deploy/dev/compose.yml).

FROM node:26-bookworm-slim

ARG PNPM_VERSION
RUN test -n "$PNPM_VERSION" || { echo "build arg PNPM_VERSION is required: use scripts/container.mjs" >&2; exit 1; }

# git and ripgrep for the CLI and agent tools, curl for verification commands against a local
# service, procps for ps/pkill. Bash, coreutils, diffutils and gzip come with the base image.
# safe.directory '*': the bind-mounted repository appears owned by root (Docker Desktop on Windows),
# which git would otherwise refuse, also as a clone source (`git clone . /tmp/x`).
RUN apt-get update \
  && apt-get install --yes --no-install-recommends ca-certificates curl git procps ripgrep \
  && rm -rf /var/lib/apt/lists/* \
  && npm install --global "pnpm@${PNPM_VERSION}" \
  && npm cache clean --force \
  && git config --system --add safe.directory '*'

# Mount points of the named volumes of deploy/dev/compose.yml (node_modules of the workspace root,
# which also holds the pnpm store, and of every workspace project). Created here owned by `node`
# so that Docker initialises each fresh volume with that owner.
RUN mkdir -p \
    /workspace/node_modules \
    /workspace/packages/shared/node_modules \
    /workspace/packages/service/node_modules \
    /workspace/packages/cli/node_modules \
    /workspace/packages/widget/node_modules \
    /workspace/packages/state/node_modules \
    /workspace/examples/portfolio-demo/node_modules \
  && chown -R node:node /workspace

ENV BACKLOG_DEV_CONTAINER=1 \
    TMPDIR=/tmp

# Non-root with the image's fixed UID 1000, whatever the host user: permission tests (0444, 0555)
# are meaningful only when the process does not bypass file modes as root does.
USER node
WORKDIR /workspace
# No node entrypoint: an unknown command fails with 127 instead of being run as a node script.
ENTRYPOINT []
CMD ["bash"]
