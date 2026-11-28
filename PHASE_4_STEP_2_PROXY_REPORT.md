# Phase 4, Step 2 — Reverse Proxy and Client IP Configuration Report

**Branch:** `production-hardening`  
**Base HEAD:** `6e82a79703676896f174c66dc71a8ecf0b56306d` (`fix(security): enforce strict API CORS origin allowlist`)  
**Status:** Implemented and verified locally (uncommitted, awaiting review)

---

## 1. Inspected Deployment Topology

Inspected files:
- `apps/api/src/server.ts`, `apps/api/src/env.ts`, `apps/api/src/index.ts`, `apps/api/package.json`, `apps/api/tsup.config.ts`
- `vercel.json`
- `docker-compose.yml`, `.env.example`, `README.md`, `turbo.json`, `setup.sh`
- `apps/web/trpc/create-client.ts`, `apps/web/env.js`, `packages/trpc/server/utils/cookie.ts`, `packages/services/env.ts`

### Topology Findings

1. **Dual Runtime Capability:**
   - **Standalone Node HTTP server (`apps/api/src/index.ts`, `apps/api/package.json`):** `http.createServer(expressApplication)` listens on `PORT` (`8000` default) via `node dist/index.js` (production bundle) or `tsx watch ./src/index.ts` (development).
   - **Vercel Express Service (`vercel.json`, `apps/api/src/server.ts`):** `vercel.json` defines Vercel Services:
     - `"api"`: `{ "root": "apps/api", "framework": "express" }`
     - `"web"`: `{ "root": "apps/web", "framework": "nextjs", "bindings": [{ "service": "api", "env": "API_URL" }] }`
     - `apps/api/src/server.ts` exports both `app` and `default app`.
     - `apps/api/src/env.ts` reads `VERCEL_URL`, and `packages/trpc/server/utils/cookie.ts` / `packages/services/env.ts` check `VERCEL` / `VERCEL_ENV`.
2. **Vercel Rewrites vs. API Runtime Topology:**
   - `vercel.json` configures same-origin rewrites from the web domain (`/api`, `/api/(.*)`, `/trpc`, `/trpc/(.*)`, `/docs`, `/docs/(.*)`, `/openapi.json`, `/health`) to `{ "service": "api" }`, while SSR requests from `apps/web/trpc/create-client.ts` use Vercel's internal `API_URL` service binding.
   - Rewrites explain how browser requests reach the `api` service on Vercel, **not** the exact number of reverse-proxy hops in front of Express across all possible hosting targets.
3. **No Container / Reverse-Proxy IaC in Repository:**
   - `docker-compose.yml` only defines a local `postgres:15` database container (`postgresdb` on port `5433:5432`).
   - There is no `Dockerfile`, `nginx.conf`, Caddy/Traefik/HAProxy config, Kubernetes ingress, or cloud load-balancer config in the repository.
4. **Conclusion / Limitation:**
   - **Local development** runs directly against Express on `localhost:8000` (`0` proxy hops).
   - **The repository does not currently establish the production proxy hop count**: the API could run directly exposed, behind one trusted reverse proxy (e.g., a single Vercel/Nginx/ALB hop), or behind multiple proxies (e.g., an external CDN in front of a platform router or load balancer), and repository files do not verify how upstream proxies handle `X-Forwarded-For`.
   - Therefore, this implementation does **not** assume or guess a production hop count in code; **the safe default remains `false` until the actual production deployment topology is verified**.

---

## 2. Implemented `TRUST_PROXY` Configuration

### Files Changed / Added

| File | Change Type | Purpose |
| --- | --- | --- |
| `apps/api/src/proxy.ts` | Created | Validates `TRUST_PROXY` via `parseTrustProxy()`, enforcing `TrustProxySetting = false \| number` and `MAX_TRUST_PROXY_HOPS = 5`. |
| `apps/api/src/env.ts` | Modified | Adds optional `TRUST_PROXY` Zod transform to `envSchema` / `createEnv()`. |
| `apps/api/src/server.ts` | Modified | Applies `application.set("trust proxy", runtimeEnv.TRUST_PROXY)` at app creation in `createApp()`. |
| `packages/trpc/server/utils/proxy.test.ts` | Created | Tests disabled proxy trust, explicit hop counts, spoofed `X-Forwarded-For` resistance, startup rejection of invalid settings, and health/CORS compatibility. |

### Validation Rules (`parseTrustProxy`)

- **Unset or blank (`undefined`, `""`, whitespace-only):** Resolves to `false` (safe default — proxy headers ignored).
- **`"false"` (case-insensitive) or `"0"`:** Resolves to `false`.
- **Integer `"1"` .. `"5"` (`MAX_TRUST_PROXY_HOPS`):** Resolves to the numeric hop count (`1`..`5`) passed to `application.set("trust proxy", n)`.
- **Rejected at startup (throws `TRUST_PROXY configuration error: ...` without echoing raw values):**
  - `"true"` / `"TRUE"` (Express boolean `true` is never permitted)
  - Negative numbers (`"-1"`), floats (`"1.5"`), scientific/hex (`"1e2"`, `"0x1"`)
  - Unbounded hop counts (`> 5`, e.g., `"6"`, `"100"`)
  - Arbitrary strings, IPs, or lists (`"yes"`, `"on"`, `"loopback"`, `"uniquelocal"`, `"127.0.0.1"`, `"*"`, `"1, 2"`)

### Recommended Deployment Settings

Because the repository does not establish the production proxy hop count, **`TRUST_PROXY` remains `false` by default until deployment topology is verified**:

| Hosting Topology | Recommended `TRUST_PROXY` | Required Verification & Reason |
| --- | --- | --- |
| Local development (`pnpm dev`) | Unset or `false` | Direct connection to `localhost:8000`; ignores spoofed `X-Forwarded-For`. |
| Directly exposed Node container / VM (no proxy) | `false` (default) | Prevents clients from forging `req.ip` via `X-Forwarded-For`. |
| Unverified or ambiguous proxy topology | `false` (default) | Safe default until the production proxy chain is verified; never assume a hop count from `vercel.json` rewrites alone. |
| Single-hop reverse proxy (e.g., Vercel Services or standalone Nginx/ALB) | `TRUST_PROXY=1` | Appropriate **only after verifying** that the actual production request path has **exactly one** trusted proxy hop and that the proxy correctly handles/overwrites or appends forwarded client IP headers. |
| Two-hop reverse proxy (e.g., external CDN + reverse proxy) | `TRUST_PROXY=2` | Appropriate **only after verifying** that the actual production request path has **exactly two** trusted proxy hops and that each proxy in the chain correctly handles/overwrites or appends forwarded client IP headers. |

---

## 3. `req.ip` and `req.ips` Behavior

Client IP is always resolved by Express (`req.ip` / `req.ips`), **never** by reading `req.headers["x-forwarded-for"]` directly:

- **`TRUST_PROXY=false` (default, or `"0"`):**
  - `X-Forwarded-For` is completely ignored.
  - `req.ip` equals the TCP peer address (`socket.remoteAddress`, e.g. `127.0.0.1`).
  - `req.ips` is `[]`.
- **`TRUST_PROXY=1` (1 trusted reverse proxy hop):**
  - If `X-Forwarded-For` is absent, `req.ip` falls back to `socket.remoteAddress` and `req.ips` is `[]`.
  - If an untrusted client injects a spoofed header (`X-Forwarded-For: 198.51.100.99`) and the single trusted proxy appends the true client IP (`203.0.113.50`), Express sees `X-Forwarded-For: 198.51.100.99, 203.0.113.50`, trusts only 1 proxy hop, resolves **`req.ip` = `"203.0.113.50"`**, and **`req.ips` = `["203.0.113.50"]`** — ignoring the spoofed leftmost entry.
- **`TRUST_PROXY=2` (2 trusted reverse proxy hops):**
  - On `X-Forwarded-For: 192.0.2.250, 198.51.100.10, 10.0.0.5`, Express trusts 2 hops, resolves **`req.ip` = `"198.51.100.10"`**, and **`req.ips` = `["198.51.100.10", "10.0.0.5"]`** — ignoring the spoofed leftmost entry `192.0.2.250`.

*(Note: Rate limiting is not introduced in this step; Step 3 will key off Express `req.ip` relying on this configuration.)*

---

## 4. Verification Results

All checks ran cleanly after the final edit with exit code `0`:

| Check | Command | Result | Details |
| --- | --- | --- | --- |
| Full test suite | `pnpm test` (`tsx --test "packages/**/*.test.ts"`) | Passed (exit `0`) | **190 passed, 0 failed, 0 skipped** (includes all 5 test suites in `packages/trpc/server/utils/proxy.test.ts` plus all existing Phase 1–4 Step 1 tests). |
| Typecheck | `pnpm run check-types` (`turbo run check-types`) | Passed (exit `0`) | All 8 packages succeeded (`@repo/api`, `@repo/database`, `@repo/eslint-config`, `@repo/logger`, `@repo/services`, `@repo/trpc`, `@repo/typescript-config`, `web`). |
| API lint | `pnpm --filter @repo/api lint` (`eslint src/*`) | Passed (exit `0`) | 0 errors, 0 warnings across `apps/api/src/*`. |
| API build | `pnpm --filter @repo/api build` (`tsup`) | Passed (exit `0`) | Built `dist/index.js` cleanly (`414.30 KB`). |

---

## 5. Known Limitations & Out-of-Scope Items

- **Verified production configuration required before enabling proxy trust:** The repository does not currently establish the production proxy hop count, so the safe default remains `false` until deployment topology is verified. Once verified, configure the exact matching hop count (`TRUST_PROXY=1` or `TRUST_PROXY=2`, only after confirming the exact number of trusted proxy hops and that those proxies correctly handle/overwrite or append forwarded client IP headers) so Step 3 IP-based rate limiting isolates individual client IPs rather than keying requests on a shared proxy socket IP.
- **Socket-level source verification:** Hop-count `trust proxy` (`1..5`) assumes the network/firewall prevents clients from bypassing the trusted proxy chain to connect directly to Express with forged `X-Forwarded-For` headers (if direct public port exposure coexists with a CDN/proxy, firewall rules or CIDR allowlists should enforce proxy-only ingress).
- **Deferred Phase 4 steps:** Rate limiting (Step 3), Helmet security headers, error sanitization, `/docs` & `/openapi.json` production gating, and remaining low-severity items remain untouched in this step.
