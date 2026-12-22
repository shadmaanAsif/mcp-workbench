# Plan: Stage 13, containerize and deploy

**Phase 2, stage 5 of 5.** Branch: `25-stage-13-containerize-deploy`. Status: all five steps built, not merged.

## Goal

Today the server runs only as `node build/http.js` on your Mac, or inside the stock `node:24.22.2-alpine`
image with the repo bind-mounted (`docker/compose.scale.yml`). There is no image you can hand to someone
else, the proxy has no TLS, nothing builds or publishes anything, and nothing says what a tool change may
break. Stage 13 makes the server something you can *ship*: an image, configured only by environment, behind
a TLS gateway, built and checked by a pipeline, with a rule for changing tools without breaking callers.

## You can do this when it's done

1. `docker build` produces one small image that runs as a non-root user and answers `/readyz`.
2. Start the stack from that image (no bind-mounted repo) and call a tool through `https://` with a token.
3. Push a commit and see a pipeline build the image, start the Compose stack and run the end-to-end check.
4. Roll back by starting the previous image tag, and see the same stack answer.
5. Change a tool's schema and see a test fail until the change is declared as breaking or additive.

## Decisions made

| Decision | Choice | Why |
|---|---|---|
| One image, two commands | The server and the token issuer share one image; the command picks `build/http.js` or `build/auth/issuer-cli.js` | Both are in `packages/server`; one build, one tag to roll back |
| Base image | `node:24.22.2-alpine`, the one Compose already uses | No new runtime to learn |
| Multi-stage build | Build stage compiles TypeScript; final stage holds only production dependencies and `build/` | Small image, no compiler in production |
| Run as | The non-root `node` user | A container escape starts with fewer rights |
| Config | Environment variables only; no `.env` baked into the image | Stage 10.5 already validates env at start-up |
| Health | `HEALTHCHECK` on `/readyz` of the admin port (already `127.0.0.1`) | Reuses 12.2, no new endpoint |
| Not in the image | The Next.js dashboard (`packages/web`) | It is a separate program with a separate lifecycle |
| Gateway | Caddy | Automatic certificates (a local self-signed mode for testing), a short config, and it does not buffer SSE by default. nginx stays the fallback if Caddy fails the SSE check in 13.3 |
| Registry and deploy target | GitHub Container Registry for the image, a Compose stack for the run | No cloud account in this project, and the same image can move to a real host later. A real cloud target is out of scope |
| Secrets | Support both env and `*_FILE`; the file wins when both are set | About 10 lines in `config.ts`, keeps secrets out of `docker inspect`, and avoids a rewrite when a secrets manager arrives. Nothing in `packages/server/src` reads `*_FILE` today |

## Decisions still open

None. The three that were open are in the table above. They can be reversed if a check below fails.

## Unverified (each has a check and a fallback; run in the step named)

| Claim | Check | Fallback | Step |
|---|---|---|---|
| `corepack` can install `pnpm@12.8.1` (the `packageManager` pin) inside the image | `corepack enable && corepack prepare pnpm@12.8.1 --activate` in the build stage | `npm i -g pnpm@12.8.1` | 13.1 |
| `pnpm deploy` gives a self-contained folder with pnpm 12 and this workspace | `pnpm --filter @mcp-workbench/server deploy --prod <dir>`, then start it with `node` | Copy `build/` plus a production-only `node_modules` | 13.1 |
| The server honours `X-Forwarded-Proto` and `Host` from the gateway. This matters for the token audience (`MCP_SERVER_URL` must become the `https://` address) and the `Origin` check (10.2). No code reads `X-Forwarded-*` today | Send `curl -H 'X-Forwarded-Proto: https'` through the gateway and read the audience and Origin results | Add a `PUBLIC_URL` env var and use it instead of request headers | 13.3 |
| SSE streams correctly over TLS and HTTP/2 through Caddy | Call a progress-streaming tool through the gateway; events must arrive one at a time | Set `flush_interval -1` in Caddy; if still buffered, switch to nginx with `proxy_buffering off` and a long read timeout | 13.3 |

The last two fail at run time, not build time, so they get a test, not just a manual look.

## Steps

### 13.1 Dockerfile

- **What changes:** a multi-stage `Dockerfile` and `.dockerignore`; a Compose file that runs the stack from
  the image instead of bind-mounting the repo.
- **Files touched:** `Dockerfile`, `.dockerignore`, `docker/compose.image.yml` (new); `docker/compose.scale.yml` unchanged.
- **Done when:** `docker build .` succeeds; the container runs as the `node` user; `/readyz` answers `200`
  with Redis up and `503` with Redis down; the existing `docker/kill-test.mjs` passes against it.

### 13.2 Environment config

- **What changes:** every variable the image reads is documented in one table and validated at start-up;
  `.env.example` and the Compose file match it. The secrets decision (env and `*_FILE`) is implemented and tested here.
- **Files touched:** `packages/server/src/config.ts`, `packages/server/test/config.test.ts`,
  `packages/server/.env.example`, the Compose file, the branch doc.
- **Done when:** starting the image with a missing required variable exits non-zero with a message naming
  the variable; a table in the branch doc lists every variable, its default and whether it is secret.

### 13.3 Gateway, TLS, no SSE buffering

- **What changes:** the proxy terminates TLS and keeps SSE unbuffered; `MCP_SERVER_URL` and the issuer
  audience become `https://`. The gateway is Caddy, with nginx as the fallback.
- **Files touched:** `docker/Caddyfile`, the Compose file, possibly `http.ts` if the
  forwarded headers need handling (see unverified list).
- **Done when:** `curl https://…/mcp` with a token returns `200`; without one, `401`; a progress-streaming
  tool shows events arriving one at a time, not all at the end; plain `http://` is refused or redirected.

### 13.4 CD pipeline

- **What changes:** a workflow builds the image on every push, tags it with the commit, pushes it from
  `main`, then starts the Compose stack and runs an end-to-end check against it.
- **Files touched:** `.github/workflows/` (a new file next to `ci.yml`), an end-to-end script in `docker/`.
- **Done when:** a pull request shows the stack check passing; a push to `main` publishes the image; the
  previous tag can be started to roll back, and the same check passes on it.

### 13.5 Tool versioning policy

- **What changes:** a written rule for which tool changes are safe (add an optional argument, add a tool)
  and which break callers (rename, remove, tighten a schema), plus a test that snapshots `tools/list` so a
  breaking change cannot slip in unnoticed.
- **Files touched:** `docs/tool-versioning.md` (new), a snapshot test in `packages/server/test/`.
- **Done when:** changing a tool's input schema fails the snapshot test until the snapshot is updated on
  purpose; the doc says how a breaking change is announced and how long the old tool stays.

## How we will know it works

| Check | Expected |
|---|---|
| Image runs as non-root | `docker run --rm <image> id` shows the `node` user |
| Readiness through the image | `/readyz` `200` with Redis, `503` without |
| No `.env` in the image | `docker run --rm <image> ls -a /app` shows none |
| TLS gateway | `https` works with a token; `401` without; SSE events arrive one by one |
| Pipeline | PR check passes; `main` publishes a tagged image |
| Rollback | Starting the previous tag passes the same end-to-end check |
| Tool contract | A schema change fails the snapshot test |

## Risks

- **SSE through TLS** is where proxies most often misbehave; 13.3 tests it with a streaming tool first.
- **Token audience mismatch:** moving to `https://` changes `MCP_SERVER_URL`; tokens issued for the old
  address stop validating. The issuer and servers must change together.
- **Image size and pnpm 12:** if `pnpm deploy` does not work as expected, the fallback is slower to build.
- **Secrets in the pipeline:** the registry token is the first real secret in CI; it must not appear in logs.

## Out of scope

A real cloud target (Kubernetes, ECS, Fly), a real identity provider, multi-region, autoscaling, and
containerizing the dashboard. These are noted, not planned.
