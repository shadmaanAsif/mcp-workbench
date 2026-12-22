# Stage 13.1: one image for the server and the token issuer.
#   docker build -t mcp-workbench .
#   docker run --rm mcp-workbench                                   # the server (default command)
#   docker run --rm mcp-workbench node build/auth/issuer-cli.js serve   # the token issuer

# ---- build: install everything, compile TypeScript, and cut a production-only folder ----
FROM node:24.22.2-alpine AS build
WORKDIR /repo

# Use the pnpm version the repo pins in package.json ("packageManager").
RUN corepack enable

# Manifests first, so the install layer is cached until a dependency changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# The lockfile lists every workspace package, so all manifests must be present (only the server's
# dependencies are installed, because of the --filter below).
COPY packages/server/package.json packages/server/
COPY packages/client/package.json packages/client/
COPY packages/web/package.json packages/web/
RUN pnpm install --frozen-lockfile --filter @mcp-workbench/server... --workspace-root

COPY tsconfig.base.json ./
COPY packages/server packages/server
RUN pnpm --filter @mcp-workbench/server build

# A self-contained copy of the server: its package.json, production node_modules and build/.
RUN pnpm --filter @mcp-workbench/server deploy --prod /out \
 && cp -r packages/server/build /out/build

# ---- final: no compiler, no dev dependencies, not root ----
FROM node:24.22.2-alpine
ENV NODE_ENV=production
WORKDIR /app
# Only what runs: pnpm deploy also copies src/, test/ and tsconfig.json, which the image does not need.
COPY --from=build --chown=node:node /out/package.json ./package.json
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /out/build ./build
# The issuer writes its signing key under /keys. Creating the folder here, owned by node, means a
# named volume mounted on it starts out writable by node instead of root.
RUN mkdir /keys && chown node:node /keys
USER node

# The admin port answers on 127.0.0.1 only, so the probe has to run inside the container.
# wget exits non-zero on a 503, so Redis being away makes the container unhealthy.
HEALTHCHECK --interval=5s --timeout=2s --start-period=30s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${ADMIN_PORT:-4771}/readyz || exit 1

EXPOSE 4768
CMD ["node", "build/http.js"]
