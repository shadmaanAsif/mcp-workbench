# #25 — Stage 13: containerize and deploy (`25-stage-13-containerize-deploy`)

**Status:** 13.1 (Dockerfile) built and checked, not committed. 13.2 to 13.5 not started.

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
