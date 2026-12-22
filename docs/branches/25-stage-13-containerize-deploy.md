# #25 — Stage 13: containerize and deploy (`25-stage-13-containerize-deploy`)

**Status:** 13.1 (Dockerfile) and 13.2 (environment config) committed. 13.3 (TLS gateway) and 13.4 (CD pipeline) committed. 13.5 (tool versioning) built and checked, not committed.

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
   docker rm -f mcp-t-server mcp-t-redis; docker network rm mcp-t; rm -f /tmp/redis_url
   ```

---

## 13.3 Gateway, TLS, no SSE buffering

**What changed.** A Caddy gateway now terminates TLS in front of the two servers. `docker/compose.tls.yml`
is an overlay on `compose.image.yml`: it adds the `gateway`, moves the nginx proxy to a profile that does not
start, and changes `MCP_SERVER_URL` and the issuer's `TOKEN_AUDIENCE` to `https://localhost:4443/mcp`. No
server code changed.

**The two plan claims for this step, now checked:**
- **`X-Forwarded-*`:** the server never reads those headers, and does not need to. The token audience and the
  resource metadata come from `MCP_SERVER_URL`, so setting it to the `https://` address is the whole fix. The
  `Origin` check compares the browser's `Origin` header with `ALLOWED_ORIGINS`, which the gateway leaves
  alone. So the `PUBLIC_URL` fallback was not needed.
- **SSE through TLS and HTTP/2:** progress events arrive one per second (`+1.0s`, `+2.0s`, `+3.1s`) through
  Caddy over HTTP/2 with `flush_interval -1`. The nginx fallback was not needed.

**Two things that did not work first time:**
- Caddy's own `http` to `https` redirect dropped the port and sent clients to `https://localhost/mcp`, where
  nothing listens. The `Caddyfile` turns the automatic redirect off and writes it out with the port.
- A token minted for `http://localhost:4790/mcp` is refused behind the gateway, because the audience no
  longer matches. That is why the overlay changes `TOKEN_AUDIENCE` too.

### New names and terms

| Name | What it is |
|---|---|
| `docker/Caddyfile` | The gateway's config: TLS for `localhost:4443`, a redirect from port 80, and the proxy rules |
| `local_certs` / `tls internal` | Caddy signs the certificate with its own local certificate authority, since a laptop has no public name. On a real host, remove both and Caddy fetches a public certificate |
| `dynamic a` | Looks up every address behind `mcp-servers` in Docker DNS and repeats every `refresh` (2 s). It does the job of the `resolver` plus variable trick in `proxy.conf` |
| `flush_interval -1` | Send each response chunk to the client at once. Without it a proxy may hold SSE events back |
| `lb_try_duration` / `lb_try_interval` | Retry a failed request on another server for up to 5 s, every 250 ms. This is what keeps a request alive while a server dies |
| `auto_https disable_redirects` | Turns off Caddy's automatic redirect, because it dropped the non-standard port |
| `profiles: ["plain"]` | A Compose profile: a service in one only starts when that profile is asked for, so the nginx proxy stays off |
| `caddy-data` volume | Holds Caddy's local certificate authority, so the certificate stays the same across restarts |
| `docker/slow-weather-stub.mjs` | A stand-in for Open-Meteo that answers after 1 s, so a batch call takes seconds and events are easy to time. Test-only |

### Test it yourself (13.3)

Use Node 24 and Docker. Run these from the repo root.

1. **Start the stub.** In its own terminal tab. Expect `slow weather stub on :4799`.
   ```bash
   node docker/slow-weather-stub.mjs
   ```
2. **Build and start the stack behind the gateway.** Expect all services `Healthy`.
   ```bash
   docker build -t mcp-workbench:dev .
   ```
   ```bash
   OPEN_METEO_URL=http://host.docker.internal:4799/ docker compose -f docker/compose.image.yml -f docker/compose.tls.yml up -d --wait
   ```
3. **Trust the gateway's certificate and get a token.**
   ```bash
   docker compose -f docker/compose.image.yml -f docker/compose.tls.yml cp gateway:/data/caddy/pki/authorities/local/root.crt /tmp/caddy-root.crt
   ```
   ```bash
   TOKEN=$(docker compose -f docker/compose.image.yml -f docker/compose.tls.yml exec -T issuer node build/auth/issuer-cli.js token --sub alice --scope 'mcp:tools weather:use'); echo ${#TOKEN}
   ```
4. **With a token: 200 over HTTP/2. Without: 401.**
   ```bash
   INIT='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}'
   curl -s --cacert /tmp/caddy-root.crt -o /dev/null -w '%{http_code} http=%{http_version}\n' -X POST https://localhost:4443/mcp -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -H "Authorization: Bearer $TOKEN" -d "$INIT"
   curl -s --cacert /tmp/caddy-root.crt -o /dev/null -w '%{http_code}\n' -X POST https://localhost:4443/mcp -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -d "$INIT"
   ```
   Expect `200 http=2`, then `401`.
5. **The audience is `https`.** Expect `"resource":"https://localhost:4443/mcp"`.
   ```bash
   curl -s --cacert /tmp/caddy-root.crt https://localhost:4443/.well-known/oauth-protected-resource/mcp
   ```
6. **Plain `http` is redirected, with the port.** Expect `308 -> https://localhost:4443/mcp`.
   ```bash
   curl -s -o /dev/null -w '%{http_code} -> %{redirect_url}\n' -X POST http://localhost:4780/mcp
   ```
7. **Events arrive one at a time.** Open a session, then call the batch tool with a progress token. Expect
   progress lines at about `+1s`, `+2s`, `+3s`, not all at `+3s`.
   ```bash
   C=(curl -s --cacert /tmp/caddy-root.crt -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -H "Authorization: Bearer $TOKEN" -H 'Mcp-Protocol-Version: 2025-11-25')
   SID=$("${C[@]}" -D - -o /dev/null -X POST https://localhost:4443/mcp -d "$INIT" | grep -i '^mcp-session-id:' | awk '{print $2}' | tr -d '\r'); echo "SID=[$SID]"
   "${C[@]}" -o /dev/null -X POST https://localhost:4443/mcp -H "Mcp-Session-Id: $SID" -d '{"jsonrpc":"2.0","method":"notifications/initialized"}'
   ```
   ```bash
   "${C[@]}" -N -X POST https://localhost:4443/mcp -H "Mcp-Session-Id: $SID" -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_weather_batch","arguments":{"locations":[{"name":"A","latitude":1,"longitude":1},{"name":"B","latitude":2,"longitude":2},{"name":"C","latitude":3,"longitude":3}]},"_meta":{"progressToken":"p1"}}}' | perl -MTime::HiRes=time -ne 'BEGIN{$t=time} print sprintf("+%.1fs ",time-$t).$_ if /\S/' | cut -c1-110
   ```
8. **A server dying behind the gateway is survived.** Expect `KILL TEST PASSED`.
   ```bash
   COMPOSE_FILE=./compose.image.yml ISSUER_CLI=build/auth/issuer-cli.js PROXY_URL=https://localhost:4443/mcp NODE_EXTRA_CA_CERTS=/tmp/caddy-root.crt node docker/kill-test.mjs
   ```
9. **Clean up.** Stop the stub with Ctrl-C in its tab.
   ```bash
   docker compose -f docker/compose.image.yml -f docker/compose.tls.yml down -v; rm -f /tmp/caddy-root.crt
   ```

**Not checked:** a public certificate (the local CA only), HTTP/3, and a gateway on a host other than
`localhost`.

---

## 13.4 CD pipeline and rollback

**What changed.** A new workflow, `.github/workflows/cd.yml`, next to `ci.yml`. It has three jobs:
- **`image`** (every pull request and every push to `main`): builds the image, tags it `sha-<7 characters of the
  commit>`, then runs `docker/e2e-check.sh` on it. Nothing is pushed.
- **`publish`** (only a push to `main`, and only after `image` passed): logs in to GitHub Container Registry and
  pushes the image as `sha-<commit>` and `latest`.
- **`rollback-check`** (only a manual run): pulls an earlier tag and runs the same `e2e-check.sh` on it.

`docker/e2e-check.sh <image>` starts `compose.image.yml` with that image (through `MCP_IMAGE`, which 13.1 already
added), checks the image does not run as root, runs the kill test, and always tears the stack down.

**Rolling back** is starting the earlier image: set `MCP_IMAGE` to the earlier tag and run the stack. The manual
workflow proves that tag still passes the same check before you rely on it.

**Verified here:** the workflow is valid YAML with the three jobs and three triggers, and `e2e-check.sh` passes on
an image given by tag (I tagged the dev image as an "earlier" tag to stand in for a rollback) and leaves no
containers behind. **Not verified:** the workflow has not run on GitHub yet, so the registry login, the `gha`
build cache and the push are untested until the branch is pushed.

### New names and terms

| Name | What it is |
|---|---|
| `.github/workflows/cd.yml` | The pipeline: build, check, publish, and the manual rollback check |
| `docker/e2e-check.sh` | Runs the compose stack from a given image and runs the kill test on it |
| `MCP_IMAGE` | The image the compose file runs; set by the script, defaults to `mcp-workbench:dev` |
| `ghcr.io` | GitHub Container Registry, where the image is published |
| `GITHUB_TOKEN` | A short-lived token GitHub gives every run; it logs in to the registry, so no secret is stored |
| `permissions: packages: write` | Given only to `publish`; the other jobs cannot push |
| `sha-<commit>` tag | The image tag from the commit, so any build can be found and rolled back to |
| `workflow_dispatch` | Lets you start the workflow by hand and type in a tag |
| `${GITHUB_REPOSITORY,,}` | The repository name in lower case, because registry names must be lower case |
| `cache-from` / `cache-to: type=gha` | Reuse Docker build layers between runs through GitHub's cache |

### Test it yourself (13.4)

1. **Run the check on the local image.** Expect `KILL TEST PASSED` and `PASS  image runs as uid 1000`.
   ```bash
   docker build -t mcp-workbench:dev .
   ```
   ```bash
   docker/e2e-check.sh mcp-workbench:dev
   ```
2. **Simulate a rollback.** Tag the image as an earlier version and check that tag. Expect the same pass.
   ```bash
   docker tag mcp-workbench:dev mcp-workbench:sha-earlier && docker/e2e-check.sh mcp-workbench:sha-earlier
   ```
3. **Nothing is left running.** Expect no output.
   ```bash
   docker ps --format '{{.Names}}' | grep mcp-workbench
   ```
4. **Clean up.**
   ```bash
   docker rmi mcp-workbench:sha-earlier
   ```
5. **After the branch is pushed:** the pull request shows an `image` check that passes. After the merge, the
   package `mcp-workbench` appears under the repository's Packages with `latest` and `sha-<commit>` tags. To
   roll back, run the **CD** workflow from the Actions tab and enter an earlier `sha-` tag.

---

## 13.5 Tool versioning policy

**What changed.** A written policy, [docs/tool-versioning.md](../tool-versioning.md), and a test that enforces it.

**What was already there.** `contract.test.ts` has snapshotted every tool since an earlier stage. That is not
enough for this step: it fails on every change, safe or not, and `vitest -u` accepts a breaking change
silently. So the plan's "a breaking change cannot slip in" was not true yet.

**What was added.**
- `tool-compat.test.ts` compares today's tools with `tool-baseline.json`, the committed promise to clients. It
  fails only on a breaking change (tool removed, argument removed, type changed, newly required, enum value
  removed). Adding a tool or an optional argument passes with no edit.
- The baseline is not touched by `-u`. It is rewritten only with `UPDATE_TOOL_BASELINE=1`.
- The policy: which changes are safe, how a breaking one is made (add a `_v2` tool, mark the old one
  `Deprecated:`, keep it 30 days, then remove it), and that an earlier image tag still has the old tool.

**Proved with a real change.** I made `add`'s `b` a string. Without `-u`, both the snapshot and the compat
test failed. With `-u`, the snapshot "passed" because it rewrote itself, and the compat test still failed with
`add.b: type changed from "number" to "string"`. I then restored the file.

**Decision for you:** the 30-day window is my proposal, not something the plan fixed. Change it in the doc if
you want a different one.

**Limits.** The test checks tool inputs only. A changed return shape is listed as breaking in the policy but
is not tested. Prompts and resources stay covered by the snapshot alone.

### New names and terms

| Name | What it is |
|---|---|
| `docs/tool-versioning.md` | The policy: safe versus breaking changes, and how to make a breaking one |
| `tool-compat.test.ts` | Fails when today's tools break a promise in the baseline |
| `tool-baseline.json` | A committed copy of every tool's name and input schema: what clients were promised |
| `breakingChanges(baseline, now)` | The function that lists every breaking difference between two tool lists |
| `UPDATE_TOOL_BASELINE=1` | Rewrites the baseline from the current tools. Used only when a deprecated tool is finally removed |
| Deprecation window | How long an old tool stays after it is marked `Deprecated:`; 30 days here |
| `_v2` | The naming habit for the replacement of a tool that needs a breaking change |

### Test it yourself (13.5)

Use Node 24, from the repo root.

1. **The suite passes.** Expect `432 passed | 24 skipped`.
   ```bash
   pnpm test
   ```
2. **Break a tool on purpose.** Make `b` in `add` a string. Expect two failures, including
   `add.b: type changed from "number" to "string"`.
   ```bash
   sed -i '' "149s/z.number()/z.string()/" packages/server/src/create-server.ts
   ```
   ```bash
   pnpm --filter @mcp-workbench/server exec vitest run test/tool-compat.test.ts test/contract.test.ts
   ```
3. **`-u` does not hide it.** Put `-u` last. Expect the snapshot to pass and the compat test to still fail.
   ```bash
   pnpm --filter @mcp-workbench/server exec vitest run test/tool-compat.test.ts test/contract.test.ts -u
   ```
4. **Undo both changes.** Expect a clean `git status`.
   ```bash
   git checkout packages/server/src/create-server.ts packages/server/test/__snapshots__/contract.test.ts.snap
   ```
5. **A safe change passes.** Add an optional argument to `add`, for example `note: z.string().optional()` after
   line 149. Expect the compat test to pass and only the snapshot to fail until `-u`. Undo it with the same
   `git checkout` as step 4.
