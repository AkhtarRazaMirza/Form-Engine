# Form Engine

Form Engine is a full-stack form builder built around a visual editing workflow: create a form, add and reorder fields, publish it, share the public URL, and read the responses — all from the same workspace. The product in the UI ships under the name **Fieldwork**; this repository is the project that runs it.

Next.js 16 • React 19 • TypeScript • tRPC • Express 5 • PostgreSQL • Drizzle ORM • Tailwind CSS 4 • Turborepo • pnpm

## What it does

Sign up, build a form field by field in a drag-and-drop canvas, flip it to "Published", send people the `/form/<id>` link, and watch the answers collect on a responses page. Everything from the first click on "New form" to the last exported response happens inside the product.

- **Create forms** — a new form starts with a title and optional description, then drops you straight into the builder. Rename, duplicate, or delete it from the forms library; duplicating copies the fields and resets the copy to a draft.
- **Build forms** — five field types (short text, number, email, yes/no, password) from a palette. Each field has a label, optional help text, placeholder, and required flag. Fields render live as respondents will see them.
- **Reorder fields** — drag-and-drop, or keyboard: arrows select, Delete removes, `1`–`5` insert field types, `⌘D` duplicates.
- **Publish and share** — one button flips a form between draft and published. Published forms expose a public link; drafts are never reachable by strangers.
- **Read responses** — a workspace-wide responses view, a per-form master-detail explorer with search across answers, and a client-side CSV export.
- **Keep an eye on things** — the dashboard shows form/response counts, a 14-day submission chart, and a recent-activity feed.

## Why I built this

I wanted to see what a form product looks like when the editor, the publishing step, and the response-reading side are treated as one continuous flow instead of separate CRUD screens. It was also a deliberate chance to build a full-stack TypeScript monorepo end to end — tRPC for the API, Drizzle for the schema, Turborepo to keep the boundaries honest — and to spend real effort on the parts that usually get skipped, like the keyboard workflow in the builder and how password answers are handled on the responses page.

## Engineering highlights

**One tRPC router, two API surfaces.** The router in `packages/trpc/server` is mounted by the Express app as a classic tRPC endpoint (`/trpc`) and, via `trpc-to-openapi`, as a REST-style OpenAPI endpoint (`/api`) with a generated spec at `/openapi.json` and a Scalar docs UI at `/docs`. `ServerRouter` is inferred into the React client, so an input or output schema change type-errors at every call site in the web app. The router is the single source of truth for the API contract.

**Type-safe boundaries in a pnpm/Turborepo workspace.** `apps/web` owns the UI, `apps/api` owns the HTTP server, and `packages/*` own everything shared: `database` (Drizzle schema + client), `services` (data access), `trpc` (router, context, auth middleware), `logger` (winston). The web app never touches SQL, and the router never talks to Postgres directly.

**Sessions as httpOnly cookies, not localStorage.** Sign-in and sign-up set a JWT session on an `httpOnly` cookie (`sameSite: lax`, `secure` in production) on the API origin — the mutation response body carries only the user id. The `authenticatedProcedure` middleware reads the cookie and resolves `ctx.user.id`; the client sends the cookie with `credentials: include` on every request. Nothing session-related ever reaches JavaScript.

**Authorization is checked per request, not per page.** Every protected mutation and every submissions read runs an ownership check against `created_by` (`verifyFormOwnership`) or through the owning form (`verifyFieldOwnership`) before touching data, and returns `FORBIDDEN` otherwise. `listForms`, dashboard stats, and recent submissions are all scoped to the authenticated user id, so nothing leaks across accounts.

**Public and private are two different code paths.** `getForm` is public but deliberately narrow: a draft form returns only its shell with an empty field list unless the viewer is the owner, so a stranger can't discover unpublished field structure. `submitForm` rejects anything that isn't `PUBLISHED`. The public form UI is a separate, rail-less route (`/form/[id]`).

**Field ordering that doesn't renumber everything.** Fields carry a fractional numeric `index` and a `UNIQUE(form_id, index)` constraint. New fields slot in at `max + 1`, so an insert never requires rewriting the rest of the form. Reordering validates that the request is an exact permutation of the form's field ids and rewrites indices in two phases inside a transaction — parking rows on negative values first — so it never collides with the unique constraint.

**Deletes and duplicates run as transactions.** Foreign keys are `ON DELETE NO ACTION`, so `deleteForm` removes submissions and fields before the form itself. `duplicateForm` copies the form and its fields in one transaction, resets the copy to `DRAFT`, and truncates the title to fit `varchar(55)`.

**Dashboard numbers come from SQL, not client math.** Stats queries use `count(*) filter (where ...)` for the 7-day windows and `generate_series` to produce a zero-filled 14-day day series. The forms list computes `fieldCount` and `submissionCount` over `count(distinct id)` so two left joins can't multiply rows.

**Optimistic drag-and-drop ordering.** The builder keeps a local order state so a drag settles instantly, fires the reorder mutation, and only drops the local order once the refetch returns — the server stays the source of truth.

**CSV export done client-side.** The responses view serializes what it has already fetched — no export endpoint needed. Cells leading with `= + - @` are quoted to blunt spreadsheet formula injection, and the file gets a BOM so Excel reads UTF-8.

## Security

The product makes concrete, verifiable choices rather than broad claims:

- Passwords are stored as an HMAC-SHA256 digest over a per-user 16-byte random salt; the salt and digest are kept per row.
- Sessions are JWTs in `httpOnly` cookies with `sameSite: lax` and `secure` in production, cleared on sign-out.
- Ownership checks on every protected procedure prevent one account from reading or mutating another's forms, fields, or submissions (IDOR resistance).
- Draft forms are never served to non-owners; submission is only accepted for published forms.
- All procedure inputs and service inputs are validated with Zod; column length ceilings are mirrored in the UI so users see a friendly message instead of a server error.
- CORS is restricted to the configured `WEB_ORIGIN` (plus localhost in development) with credentials.
- Sign-in failures collapse "email not found" and "wrong password" into one message so the API can't be used to confirm which emails are registered.
- Password answers are masked with bullets in the response viewer and skipped in list previews (the CSV export writes collected values as-is, so exports aren't sanitized the same way).

None of this is a substitute for an external audit, but each layer was added with a specific threat in mind. See **Honest limitations** below for where this stops.

## Architecture

```text
Respondents                               Owners
   │                                        │
   ▼                                        ▼
Browser ── GET /form/[id]         ┌───────────────────────────────┐
   │                              │  apps/web — Next.js 16        │
   │                              │  App Router, client components│
   │                              │  tRPC client + TanStack Query │
   │                              └───────────────┬───────────────┘
   │                                              │ tRPC over HTTP
   │                                              │ (credentials: include)
   │                              ┌───────────────▼───────────────┐
   │                              │  apps/api — Express 5         │
   │                              │  /trpc · /api (OpenAPI) ·    │
   │                              │  /docs (Scalar) · cookies     │
   │                              └───────────────┬───────────────┘
   │                                              │
   │                              ┌───────────────▼───────────────┐
   │                              │  packages/trpc — router,      │
   │                              │  context, auth middleware     │
   │                              └───────────────┬───────────────┘
   │                                              │
   │                              ┌───────────────▼───────────────┐
   │                              │  packages/services — ownership│
   │                              │  checks + data access         │
   │                              └───────────────┬───────────────┘
   │                                              │
   │                              ┌───────────────▼───────────────┐
   │                              │  packages/database — Drizzle  │
   │                              │  schema + pg client           │
   │                              └───────────────┬───────────────┘
   │                                              │
   │                                         PostgreSQL
```

The interesting boundary is `packages/trpc` vs `packages/services`: the router is the only place that knows about cookies and OpenAPI metadata, and the services are the only place that queries the database. JWT signing/verification and ownership checks live in the services, so no router can accidentally skip them. The public form is served by the same Next.js app and goes through the same public procedures as any other visitor.

## Repository structure

```text
.
├── apps/
│   ├── api/                  # Express 5 server, tRPC/OpenAPI mounts, CORS, cookies
│   │   └── src/              # server.ts, index.ts, env.ts
│   └── web/                  # Next.js 16 app (App Router)
│       ├── app/              # routes: login, signup, dashboard, builder, public form
│       ├── components/       # builder, responses, public form, shell, UI (Radix)
│       ├── hooks/            # typed tRPC query/mutation hooks
│       ├── lib/              # field types, csv, date, errors, utils
│       └── trpc/             # client setup (credentials: include)
├── packages/
│   ├── database/             # Drizzle schema + client, migrations (drizzle/), drizzle-kit
│   ├── services/             # user/form/form-field/form-submission services
│   ├── trpc/                 # router, context, auth middleware, cookie helpers, client types
│   ├── logger/               # winston logger
│   ├── eslint-config/        # shared ESLint presets
│   └── typescript-config/    # shared tsconfig presets
├── docker-compose.yml        # PostgreSQL 15 for local development
├── setup.sh                  # copies .env.example → .env, links it into every workspace
├── pnpm-workspace.yaml
└── turbo.json
```

## Getting started

Requirements: Node ≥ 18, pnpm 9, Docker (for Postgres).

```bash
# 1. Install dependencies
pnpm install

# 2. Create and link environment files
./setup.sh
# → copies .env.example to .env if missing, then hard-links it into
#   apps/* and packages/* so a single root .env drives the whole repo

# 3. Start PostgreSQL
docker compose up -d postgresdb

# 4. Apply migrations
pnpm db:migrate

# 5. Run web (localhost:3000) + API (localhost:8000)
pnpm dev
```

Environment variables (see `.env.example`): `PORT`, `BASE_URL`, `WEB_ORIGIN`, `DATABASE_URL`, `POSTGRES_*`, `JWT_SECRET`, `NEXT_PUBLIC_API_URL`, `SKIP_ENV_VALIDATION`, `LOGGER_LEVEL`. The API and web each validate their own subset with Zod at boot, so a missing variable fails fast instead of failing at first request.

### Useful scripts

| Command                | What it does                                              |
| ---------------------- | --------------------------------------------------------- |
| `pnpm dev`             | Run the web app and API in watch mode                     |
| `pnpm build`           | Production build of every workspace via Turborepo         |
| `pnpm db:generate`     | Generate a Drizzle migration from schema changes          |
| `pnpm db:migrate`      | Apply pending migrations                                  |
| `pnpm check-types`     | Type-check all workspaces                                 |
| `pnpm format`          | Prettier across the repo                                  |

## Honest limitations

Things I know are missing or rough, stated plainly:

- **No automated tests.** The repository has no test suite; verification today is `check-types`, the Next.js build, and manual testing.
- **Password hashing uses HMAC-SHA256 with a per-user salt**, not a purpose-built KDF like argon2/bcrypt/scrypt. It's a deliberate-vs-mistake trade-off, but a production version should switch.
- **No email verification.** `email_verified` exists in the schema and the settings page shows a "Verified" badge, but there's no verification flow — the badge is display-only.
- **No rate limiting** on the auth endpoints.
- **Submissions are fetched in full** for a form; there's no pagination on the responses view, and `listForms` has no pagination either. Fine for small workloads, not for tens of thousands of rows.
- **`profileImageUrl` exists in the schema but is never written** — avatars are initials generated client-side, and there's no upload path.
- **`pnpm lint` is currently broken for the API workspace.** It still uses the legacy `.eslintrc.cjs` format while the repo runs ESLint 9, which requires flat config — the web app lints cleanly, the API task fails at config discovery. Fixing it means migrating `apps/api` to `eslint.config.js`.
- A few unused starter components and duplicate auth-form variants remain from earlier iterations (e.g. `components/app-sidebar.tsx`, the second `components/auth/*` forms). They're dead code, not features.

## License

No license is specified in this repository.
