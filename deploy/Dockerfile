# Askfolio service image: skeleton. Task 20 hardens it (non-root user, entrypoint, pruning).
# Includes ripgrep and the CLI for the host-side commands (docs/02-architecture.md section 4).

FROM node:26-bookworm-slim AS build
WORKDIR /app
RUN npm install --global pnpm@12.11.2
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/service/package.json packages/service/
COPY packages/cli/package.json packages/cli/
COPY packages/widget/package.json packages/widget/
COPY examples/portfolio-demo/package.json examples/portfolio-demo/
RUN pnpm install --frozen-lockfile
COPY packages ./packages
COPY scripts ./scripts
RUN pnpm build

FROM node:26-bookworm-slim AS runtime
ENV NODE_ENV=production
RUN apt-get update \
  && apt-get install --yes --no-install-recommends ripgrep \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app /app
EXPOSE 8787
CMD ["node", "packages/service/dist/index.js"]
