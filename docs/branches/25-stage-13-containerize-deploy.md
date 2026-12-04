# #25 — Stage 13: containerize and deploy (`25-stage-13-containerize-deploy`)

**Status:** 13.1 (Dockerfile) committed. 13.2 (environment config) built and checked, not committed. 13.3 to 13.5 not started.

Plan: [docs/plans/stage-13-containerize-deploy.md](../plans/stage-13-containerize-deploy.md) — five steps:
13.1 Dockerfile · 13.2 env config · 13.3 gateway with TLS and no SSE buffering · 13.4 CD pipeline ·
13.5 tool versioning policy.

This doc grows as each step is built: what changed, the **New packages** and **New names and terms**
tables, a **Test it yourself** section per step, and a closing **Try it end to end**. To connect a
client to the server, see [docs/connecting-clients.md](../connecting-clients.md).

---

## 13.1 Dockerfile

**What changed.** One image holds both the server and the token issuer; the command picks which one runs.
`compose.image.yml` runs the Stage 11 stack (Redis, issuer, two servers, proxy) from that image instead of
bind-mounting the repo, so what runs is what would ship.

| File | Purpose |
|---|---|
| `Dockerfile` | Two stages. **build** installs, compiles with `tsc` and cuts a production-only folder; **final** copies only `package.json`, `node_modules` and `build/` and runs as `node` |
| `.dockerignore` | Keeps `node_modules`, `build`, `.git`, `.env`, `.auth` and the docs out of the build context |
| `docker/compose.image.yml` | The stack from the image. Same port (4790) as `compose.scale.yml`, so run one at a time |
| `docker/kill-test.mjs` | Two optional env vars, `COMPOSE_FILE` and `ISSUER_CLI`, so the same test runs against the image |

### Checked claims

| Claim from the plan | Result |
|---|---|
| `corepack` installs `pnpm@12.8.1` in the image | Works: `corepack enable` is enough, it downloads the pinned version on first use |
| `pnpm deploy --prod` gives a self-contained folder | Works, but it also copies `src/`, `test/` and `tsconfig.json`, so the final stage copies only the three things it needs. `build/` is not included by it, so the Dockerfile copies it separately |

One thing the install needed: the lockfile lists every workspace package, so the build stage must copy the
`client` and `web` manifests too, even though only the server's dependencies are installed.

### New names and terms

| Name | What it is |
|---|---|
| Multi-stage build | A Dockerfile with several `FROM` lines; only the last becomes the image, so the compiler stays behind |
| `corepack` | Ships with Node; reads `packageManager` in `package.json` and fetches that exact pnpm |
| `pnpm deploy --prod <dir>` | Writes one package and its production dependencies into a standalone folder |
| `HEALTHCHECK` | A command Docker runs inside the container; here `wget` on `/readyz`, so Redis being down makes it unhealthy |
| `--chown=node:node` | Gives the copied files to the non-root user |
| `name:` (Compose) | Names the project `mcp-workbench-image`, so its containers do not mix with `compose.scale.yml`'s |
| `COMPOSE_FILE`, `ISSUER_CLI` | Env vars that point `kill-test.mjs` at another Compose file and issuer path |

### Test it yourself (13.1)

Needs Docker running, nothing else using port 4790. Run these from the repo root.

1. **Build the image.** Expect it to finish with no error.
   ```bash
   docker build -t mcp-workbench:dev .
   ```
2. **Check the user.** Expect `uid=1000(node)`, not root, and only `build node_modules package.json`.
   ```bash
   docker run --rm --entrypoint sh mcp-workbench:dev -c 'id; ls'
   ```
3. **Start the stack.** Expect every container `Healthy`.
   ```bash
   docker compose -f docker/compose.image.yml up -d --wait
   ```
4. **`/readyz` is `200` with Redis up.** Expect `{"status":"ready"}`.
   ```bash
   docker compose -f docker/compose.image.yml exec -T server-a wget -qO- http://127.0.0.1:4771/readyz
   ```
5. **`/readyz` is `503` with Redis down.** Expect `HTTP/1.1 503 Service Unavailable`.
   ```bash
   docker compose -f docker/compose.image.yml stop redis && sleep 3
   ```
   ```bash
   docker compose -f docker/compose.image.yml exec -T server-a sh -c 'wget -S -qO- http://127.0.0.1:4771/readyz 2>&1 | head -1'
   ```
   ```bash
   docker compose -f docker/compose.image.yml start redis && sleep 10
   ```
6. **Kill test against the image.** Expect `KILL TEST PASSED`.
   ```bash
   COMPOSE_FILE=./compose.image.yml ISSUER_CLI=build/auth/issuer-cli.js node docker/kill-test.mjs
   ```
7. **Clean up.**
   ```bash
   docker compose -f docker/compose.image.yml down -v
   ```

---

## 13.2 Environment config

**What changed.** The image reads its settings only from environment variables, and a variable that can
hold a password may now come from a file. `REDIS_URL_FILE=/run/secrets/redis_url` supplies `REDIS_URL`;
when both are set the file wins, and a trailing newline is trimmed. `REDIS_URL` is the only server setting
that can hold a password, so it is the only one with a `_FILE` form (the list is `SECRET_FILE_VARIABLES`
in `config.ts`; adding a name there adds its `_FILE` form).

Start-up validation already existed (Stage 10.5): a missing or bad required variable exits `1` and names
the variable, and the message never prints the value. 13.2 adds the file form and checks it in the image.

| File | Change |
|---|---|
| `packages/server/src/config.ts` | `withFileSecrets` reads `<NAME>_FILE` before validation; a file that cannot be read gives `REDIS_URL_FILE: cannot read the file it points to` |
| `packages/server/test/config.test.ts` | 5 new tests: read and trim, file wins, still validated, unreadable file, empty value |
| `packages/server/.env.example` | Documents `REDIS_URL_FILE` |
| `docker/compose.image.yml` | A comment where `REDIS_URL` is set; the stack itself is unchanged |

### Every variable the image reads

A secret is a value that must not appear in logs, `docker inspect` output or an image layer.
`NODE_ENV=production` is set by the image, so a start without `AUTH_REQUIRED=1` exits `1`.

| Variable | Default | Secret | Notes |
|---|---|---|---|
| `MCP_SERVER_PORT` (or `PORT`) | `4768` | no | 1 to 65535 |
| `MCP_SERVER_URL` | `http://localhost:<port>/mcp` | no | The address clients use; the token audience must match it |
| `ISSUER_URL` | `http://localhost:4769` | no | Required when `AUTH_REQUIRED=1` |
| `MCP_MODE` | `stateful` | no | `stateful` or `stateless` |
| `MCP_SESSION_TTL_MS` | `1800000` | no | 1 or more |
| `AUTH_REQUIRED` | `0` | no | Must be `1` when `NODE_ENV=production` |
| `AUTH_SCOPE` | `mcp:tools` | no | |
| `ALLOWED_ORIGINS` | the dashboard | no | Comma list of http(s) origins |
| `MAX_BODY_BYTES` | `1048576` | no | |
| `RATE_LIMIT_PER_MINUTE` | `120` | no | `0` = no limit |
| `SESSION_STORE` | `memory` | no | `memory` or `redis` |
| `REDIS_URL` / `REDIS_URL_FILE` | none | **yes** | Required when `SESSION_STORE=redis`; may contain a password |
| `RESUMABLE_STREAMS` | `0` | no | |
| `EVENT_STORE_MAX_EVENTS` | `500` | no | |
| `EVENT_STORE_TTL_MS` | `300000` | no | |
| `EVENT_STORE_DEBUG` | `0` | no | |
| `LOG_FORMAT` | `text` | no | `text` or `json` |
| `LOG_LEVEL` | `info` | no | |
| `INSTANCE_ID` | host name | no | |
| `ADMIN_PORT` | none (off) | no | Must differ from the MCP port |
| `ADMIN_HOST` | `127.0.0.1` | no | |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | none (off) | no | No user name or password in it |
| `OTEL_EXPORTER_OTLP_HEADERS` | none | **yes** | Read by the exporter itself, not by `config.ts`, so it has no `_FILE` form |
| `OTEL_SERVICE_NAME` | `mcp-workbench-server` | no | |
| `OTEL_BSP_SCHEDULE_DELAY` | `5000` | no | |
| `SHUTDOWN_GRACE_MS` | `8000` | no | |
| `OPEN_METEO_URL`, `WEATHER_FETCH_TIMEOUT_MS`, `WEATHER_RETRY_BASE_DELAY_MS` | Open-Meteo, `8000`, `300` | no | Read by `create-server.ts`, not validated at start-up |
| `REVIEW_ROOT`, `REVIEW_ALLOWED_ROOTS`, `REVIEW_ALLOW_HTTP`, `REVIEW_REQUIRE_ROOT`, `REVIEW_CHECK_TIMEOUT_MS` | see `.env.example` | no | Code-review tools; over HTTP they stay off unless `REVIEW_ALLOW_HTTP=1` |
| `ISSUER_PORT`, `ISSUER_KEY_FILE`, `TOKEN_AUDIENCE`, `TOKEN_TTL_SECONDS` | `4769`, `.auth/issuer-key.json`, server URL, `3600` | the key **file** | Issuer command only. `ISSUER_KEY_FILE` already is a path; the key stays in a volume, not an env var |

### New names and terms

| Name | What it is |
|---|---|
| `REDIS_URL_FILE` | Path of a file whose text is the Redis URL; wins over `REDIS_URL` |
| `SECRET_FILE_VARIABLES` | The list of settings that accept a `_FILE` form |
| `withFileSecrets` | Reads those files into the environment copy before validation |
| Docker secret | A value mounted into the container as a file under `/run/secrets/` |

### Test it yourself (13.2)

Run from the repo root with Docker running. The image must be rebuilt, since `config.ts` changed.

1. **Tests.** Expect `28 passed` plus 5 new, so `33 passed`.
   ```bash
   pnpm build && pnpm exec vitest run packages/server/test/config.test.ts
   ```
2. **Rebuild the image.**
   ```bash
   docker build -t mcp-workbench:dev .
   ```
3. **A start with no config exits 1 and names the variable.** Expect `AUTH_REQUIRED: must be 1 when NODE_ENV=production` and `exit=1`.
   ```bash
   docker run --rm mcp-workbench:dev; echo "exit=$?"
   ```
4. **A missing Redis URL names it.** Expect `REDIS_URL: is required when SESSION_STORE=redis` and `exit=1`.
   ```bash
   docker run --rm -e AUTH_REQUIRED=1 -e ISSUER_URL=http://issuer:4769 -e SESSION_STORE=redis mcp-workbench:dev; echo "exit=$?"
   ```
5. **An unreadable secret file names the variable, not the path.** Expect `REDIS_URL_FILE: cannot read the file it points to`.
   ```bash
   docker run --rm -e AUTH_REQUIRED=1 -e ISSUER_URL=http://issuer:4769 -e SESSION_STORE=redis -e REDIS_URL_FILE=/nope mcp-workbench:dev; echo "exit=$?"
   ```
6. **The file form works end to end.** Start Redis and put its URL in a file.
   ```bash
   docker network create mcp-t >/dev/null; docker run -d --rm --name mcp-t-redis --network mcp-t redis:7; printf 'redis://mcp-t-redis:6379\n' > /tmp/redis_url
   ```
   Start the server with only the file path set, then read its log. Expect `mcp-demo server running on http://localhost:4768/mcp (stateful)`.
   ```bash
   docker run -d --rm --name mcp-t-server --network mcp-t -v /tmp/redis_url:/run/secrets/redis_url:ro -e AUTH_REQUIRED=1 -e ISSUER_URL=http://issuer:4769 -e SESSION_STORE=redis -e REDIS_URL_FILE=/run/secrets/redis_url mcp-workbench:dev; sleep 4; docker logs mcp-t-server
   ```
   The URL must not appear in the container's environment. Expect `0`.
   ```bash
   docker inspect mcp-t-server --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -c 'redis://'
   ```
7. **Clean up.**
   ```bash
   docker compose -f docker/compose.image.yml down -v
   ```

---

## 13.2 Environment config

**What changed.** The image reads its settings only from environment variables, and a variable that can
hold a password may now come from a file. `REDIS_URL_FILE=/run/secrets/redis_url` supplies `REDIS_URL`;
when both are set the file wins, and a trailing newline is trimmed. `REDIS_URL` is the only server setting
that can hold a password, so it is the only one with a `_FILE` form (the list is `SECRET_FILE_VARIABLES`
in `config.ts`; adding a name there adds its `_FILE` form).

Start-up validation already existed (Stage 10.5): a missing or bad required variable exits `1` and names
the variable, and the message never prints the value. 13.2 adds the file form and checks it in the image.

| File | Change |
|---|---|
| `packages/server/src/config.ts` | `withFileSecrets` reads `<NAME>_FILE` before validation; a file that cannot be read gives `REDIS_URL_FILE: cannot read the file it points to` |
| `packages/server/test/config.test.ts` | 5 new tests: read and trim, file wins, still validated, unreadable file, empty value |
| `packages/server/.env.example` | Documents `REDIS_URL_FILE` |
| `docker/compose.image.yml` | A comment where `REDIS_URL` is set; the stack itself is unchanged |

### Every variable the image reads

A secret is a value that must not appear in logs, `docker inspect` output or an image layer.
`NODE_ENV=production` is set by the image, so a start without `AUTH_REQUIRED=1` exits `1`.

| Variable | Default | Secret | Notes |
|---|---|---|---|
| `MCP_SERVER_PORT` (or `PORT`) | `4768` | no | 1 to 65535 |
| `MCP_SERVER_URL` | `http://localhost:<port>/mcp` | no | The address clients use; the token audience must match it |
| `ISSUER_URL` | `http://localhost:4769` | no | Required when `AUTH_REQUIRED=1` |
| `MCP_MODE` | `stateful` | no | `stateful` or `stateless` |
| `MCP_SESSION_TTL_MS` | `1800000` | no | 1 or more |
| `AUTH_REQUIRED` | `0` | no | Must be `1` when `NODE_ENV=production` |
| `AUTH_SCOPE` | `mcp:tools` | no | |
| `ALLOWED_ORIGINS` | the dashboard | no | Comma list of http(s) origins |
| `MAX_BODY_BYTES` | `1048576` | no | |
| `RATE_LIMIT_PER_MINUTE` | `120` | no | `0` = no limit |
| `SESSION_STORE` | `memory` | no | `memory` or `redis` |
| `REDIS_URL` / `REDIS_URL_FILE` | none | **yes** | Required when `SESSION_STORE=redis`; may contain a password |
| `RESUMABLE_STREAMS` | `0` | no | |
| `EVENT_STORE_MAX_EVENTS` | `500` | no | |
| `EVENT_STORE_TTL_MS` | `300000` | no | |
| `EVENT_STORE_DEBUG` | `0` | no | |
| `LOG_FORMAT` | `text` | no | `text` or `json` |
| `LOG_LEVEL` | `info` | no | |
| `INSTANCE_ID` | host name | no | |
| `ADMIN_PORT` | none (off) | no | Must differ from the MCP port |
| `ADMIN_HOST` | `127.0.0.1` | no | |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | none (off) | no | No user name or password in it |
| `OTEL_EXPORTER_OTLP_HEADERS` | none | **yes** | Read by the exporter itself, not by `config.ts`, so it has no `_FILE` form |
| `OTEL_SERVICE_NAME` | `mcp-workbench-server` | no | |
| `OTEL_BSP_SCHEDULE_DELAY` | `5000` | no | |
| `SHUTDOWN_GRACE_MS` | `8000` | no | |
| `OPEN_METEO_URL`, `WEATHER_FETCH_TIMEOUT_MS`, `WEATHER_RETRY_BASE_DELAY_MS` | Open-Meteo, `8000`, `300` | no | Read by `create-server.ts`, not validated at start-up |
| `REVIEW_ROOT`, `REVIEW_ALLOWED_ROOTS`, `REVIEW_ALLOW_HTTP`, `REVIEW_REQUIRE_ROOT`, `REVIEW_CHECK_TIMEOUT_MS` | see `.env.example` | no | Code-review tools; over HTTP they stay off unless `REVIEW_ALLOW_HTTP=1` |
| `ISSUER_PORT`, `ISSUER_KEY_FILE`, `TOKEN_AUDIENCE`, `TOKEN_TTL_SECONDS` | `4769`, `.auth/issuer-key.json`, server URL, `3600` | the key **file** | Issuer command only. `ISSUER_KEY_FILE` already is a path; the key stays in a volume, not an env var |

### New names and terms

| Name | What it is |
|---|---|
| `REDIS_URL_FILE` | Path of a file whose text is the Redis URL; wins over `REDIS_URL` |
| `SECRET_FILE_VARIABLES` | The list of settings that accept a `_FILE` form |
| `withFileSecrets` | Reads those files into the environment copy before validation |
| Docker secret | A value mounted into the container as a file under `/run/secrets/` |

### Test it yourself (13.2)

Run from the repo root with Docker running. The image must be rebuilt, since `config.ts` changed.

1. **Tests.** Expect `28 passed` plus 5 new, so `33 passed`.
   ```bash
   pnpm build && pnpm exec vitest run packages/server/test/config.test.ts
   ```
2. **Rebuild the image.**
   ```bash
   docker build -t mcp-workbench:dev .
   ```
3. **A start with no config exits 1 and names the variable.** Expect `AUTH_REQUIRED: must be 1 when NODE_ENV=production` and `exit=1`.
   ```bash
   docker run --rm mcp-workbench:dev; echo "exit=$?"
   ```
4. **A missing Redis URL names it.** Expect `REDIS_URL: is required when SESSION_STORE=redis` and `exit=1`.
   ```bash
   docker run --rm -e AUTH_REQUIRED=1 -e ISSUER_URL=http://issuer:4769 -e SESSION_STORE=redis mcp-workbench:dev; echo "exit=$?"
   ```
5. **An unreadable secret file names the variable, not the path.** Expect `REDIS_URL_FILE: cannot read the file it points to`.
   ```bash
   docker run --rm -e AUTH_REQUIRED=1 -e ISSUER_URL=http://issuer:4769 -e SESSION_STORE=redis -e REDIS_URL_FILE=/nope mcp-workbench:dev; echo "exit=$?"
   ```
6. **The file form works end to end.** Start Redis, put its URL in a file, mount it, and expect the server to log that it is listening.
   ```bash
   docker network create mcp-t >/dev/null; docker run -d --rm --name mcp-t-redis --network mcp-t redis:7
   ```
   ```bash
   printf 'redis://mcp-t-redis:6379\n' > /tmp/redis_url && docker run --rm --network mcp-t -v /tmp/redis_url:/run/secrets/redis_url:ro -e AUTH_REQUIRED=1 -e ISSUER_URL=http://issuer:4769 -e SESSION_STORE=redis -e REDIS_URL_FILE=/run/secrets/redis_url --stop-timeout 2 mcp-workbench:dev & sleep 6; kill %1 2>/dev/null
   ```
7. **Clean up.**
   ```bash
   docker rm -f mcp-t-server mcp-t-redis; docker network rm mcp-t; rm -f /tmp/redis_url
   ```
