# Form Engine

**Form Engine** is a full-stack form builder for creating, publishing, sharing, and managing forms from one workspace. The product UI is branded as **Fieldwork**.

Built as a TypeScript monorepo with a Next.js frontend, Express API, tRPC, PostgreSQL, and Drizzle ORM.

## Overview

Form Engine lets form owners create a form, configure its fields, publish it, share a public link, and review incoming responses.

### Core features

- **Visual form builder** — create forms with short-text, number, email, yes/no, and password fields.
- **Field management** — configure labels, descriptions, placeholders, required fields, and field order.
- **Keyboard and drag-and-drop workflows** — reorder fields visually or use keyboard shortcuts.
- **Publishing workflow** — keep forms in draft or publish them to accept public submissions.
- **Response management** — browse submissions in a workspace-wide view or a per-form explorer.
- **Search and previews** — find responses while applying privacy rules to sensitive answers.
- **CSV export** — export eligible response data with spreadsheet formula-injection protections.
- **Dashboard analytics** — view form and response counts, submission activity, and recent activity.

## Engineering highlights

### Type-safe API with two HTTP surfaces

A single tRPC router defines the API contract. It is exposed through the Express server as:
- A tRPC endpoint at `/trpc`.
- REST-style OpenAPI routes at `/api`, with the generated specification at `/openapi.json` and interactive Scalar documentation at `/docs`.

The inferred `ServerRouter` type is shared with the React client to keep API inputs and outputs aligned across the application.

### Monorepo boundaries

The pnpm/Turborepo workspace separates responsibilities:
- `apps/web` — Next.js application and user interface.
- `apps/api` — Express HTTP server, CORS, cookies, and API mounts.
- `packages/trpc` — routers, request context, and authentication middleware.
- `packages/services` — application services, validation, and data access.
- `packages/database` — Drizzle schema, migrations, and PostgreSQL client.
- `packages/logger` — shared application logging.

The web application does not query SQL directly, and database access is kept in the service/data layer.

### Authorization and data integrity

- Protected procedures check resource ownership on the server, not only in the UI.
- Form and field operations verify that resources belong to the authenticated user.
- Field reordering validates the requested field IDs and uses a database transaction.
- Form deletion and duplication use transactions to keep related records consistent.
- Draft forms do not expose their field structure to public visitors.
- Public submissions are accepted only for published forms.

## Security and privacy

Security controls are implemented at multiple layers:

- **Account passwords:** new passwords use Node.js `crypto.scrypt` with random salts and versioned parameters. Legacy HMAC-SHA256 hashes are supported for verification and can be upgraded after successful authentication.
- **Sessions:** JWT sessions are stored in `httpOnly` cookies with `sameSite: lax` and the `secure` flag in production.
- **Server-side validation:** submissions are checked against the form's actual fields, including field ownership, required answers, supported value types, and duplicate answer detection.
- **Payload limits:** submissions are limited to 200 answers, type-specific string lengths, and 512 KB of serialized UTF-8 data. Express also applies a 1 MB JSON body limit as an additional boundary.
- **Sensitive form answers:** PASSWORD answers are masked in API responses and response details, excluded from search and previews, omitted from CSV exports, and not written to application logs.
- **Legacy response privacy:** answers without a valid non-sensitive submission-time field-type snapshot are treated as sensitive and fail closed.
- **CSV protection:** untrusted text is checked for spreadsheet formula triggers; CSV values are escaped, and a UTF-8 BOM is included for spreadsheet compatibility.

> **Important limitation:** PASSWORD-type form answers are protected at the API, UI, search, export, and logging layers, but application-level encryption at rest for those stored answer values has not yet been implemented. Direct database access or exposed database backups may therefore reveal stored values. This is a documented follow-up security item, not a claim that the data is encrypted at rest.

These controls are not a substitute for an independent security audit.

## Automated tests and verification

The latest recorded Phase 1 and Phase 2 verification reported:

| Area | Result |
| --- | ---: |
| Authentication and session security tests | 53 passed |
| Submission validation, privacy, CSV, and payload tests | 70 passed |
| **Total automated tests** | **123 passed, 0 failed** |

The recorded verification also reported successful type checking, API linting, API production build, and Next.js production build.

Run the test suite locally with:

```bash
pnpm test
```

## Architecture

```text
Respondents                              Form owners
    |                                        |
    v                                        v
Public form route                    Next.js web application
    |                                        |
    +-------------------+--------------------+
                        |
                 tRPC / OpenAPI
                        |
                 Express API
                        |
                 tRPC router
                        |
                Service layer
             (validation + access)
                        |
                 Drizzle ORM
                        |
                   PostgreSQL
```

## Repository structure

```text
.
├── apps/
│   ├── api/                  # Express API server
│   └── web/                  # Next.js App Router application
├── packages/
│   ├── database/             # Drizzle schema, migrations, DB client
│   ├── services/             # Business logic and data access
│   ├── trpc/                 # Routers, context, auth middleware
│   ├── logger/               # Shared logging
│   ├── eslint-config/        # Shared ESLint configuration
│   └── typescript-config/    # Shared TypeScript configuration
├── docker-compose.yml        # Local PostgreSQL service
├── pnpm-workspace.yaml
└── turbo.json
```

## Getting started

### Prerequisites

- Node.js 18 or later
- pnpm 9
- Docker (for local PostgreSQL)

### Setup

```bash
# Install dependencies
pnpm install

# Create the root environment file and link workspace env files
./setup.sh

# Start PostgreSQL
docker compose up -d postgresdb

# Apply database migrations
pnpm db:migrate

# Start the web app and API in development mode
pnpm dev
```

The web application runs at `http://localhost:3000`. The API uses the configured `PORT` value (the local setup defaults to port 8000).

Configure the required values in the root `.env` file. See `.env.example` for the available environment variables, including database connection, API origin, web origin, and JWT configuration.

### Useful commands

| Command | Description |
| --- | --- |
| `pnpm dev` | Run workspace development tasks |
| `pnpm test` | Run automated tests |
| `pnpm build` | Build all workspaces |
| `pnpm check-types` | Run TypeScript checks |
| `pnpm lint` | Run workspace lint tasks |
| `pnpm db:generate` | Generate Drizzle migrations |
| `pnpm db:migrate` | Apply database migrations |
| `pnpm format` | Format TypeScript and Markdown files |

## Current limitations

- PASSWORD-type form answers are not yet encrypted at rest in PostgreSQL; see the security note above.
- Draft forms do not currently provide a separate sandbox mode for submitting test responses.
- The recorded test and build results describe the verification run; rerun the commands above against your checkout before relying on them for a new release.

## License

No license is currently specified in this repository.
