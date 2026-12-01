# VibeFeedback PostgreSQL server foundation

This folder is an **experimental deployment foundation** for running the existing VibeFeedback API with PostgreSQL instead of Cloudflare D1.

It is deliberately separate from the current Cloudflare deployment. Nothing in this folder deploys, migrates, or changes the production database.

## What is included

- `postgres/schema.sql`: PostgreSQL equivalent of the current D1 tables.
- `migration/export-d1-sql.js`: converts an official Wrangler D1 SQL export into the validated JSON migration bundle locally.
- `migration/bundle.js` and `migration/import-bundle.js`: strict validator and guarded, transactional importer for the documented JSON export bundle.
- `postgres/adapter.js`: small compatibility adapter for the D1 methods used by `worker/src/index.js` (`prepare`, `bind`, `first`, `all`, `run`, and transactional `batch`).
- `index.js`: Node.js HTTP entry point that runs the existing Worker handler with the PostgreSQL adapter.
- `test/adapter.test.js`: focused tests for SQL placeholder conversion.
- `Caddyfile.example`: same-origin static-site/API reverse proxy example.

## Requirements

- Node.js 20 or newer.
- PostgreSQL 14 or newer.
- A reverse proxy such as Caddy for public HTTPS.
- A custom domain for the Russian-hosted deployment.

## Local setup

From the repository root:

```sh
cd server
npm install
npm run test:adapter
npm run test:migration
```

Create a local PostgreSQL database and user, then apply the schema from the repository root:

```sh
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f server/postgres/schema.sql
```

Set environment variables in the shell or a protected environment file:

- `DATABASE_URL`: PostgreSQL connection string.
- `ALLOWED_ORIGINS`: exact browser origin(s), comma-separated.
- `HOST=127.0.0.1`: keep the API bound to loopback behind Caddy.
- `PORT=8787`.
- `TRUST_PROXY=true`: only when the API is reachable exclusively through the trusted local reverse proxy.
- `ADMIN_API_KEY`: optional legacy admin API secret; do not put it in frontend code.

Start the API:

```sh
npm start
```

In another terminal, run the existing smoke suite against the local API:

```sh
VF_TEST_BASE_URL=http://127.0.0.1:8787 npm run test:smoke
```

The smoke suite creates and deletes its own temporary test account. Use only a disposable local/test database.

## Important implementation notes

- The adapter runs `batch()` statements inside a PostgreSQL transaction.
- PostgreSQL unique-constraint error code `23505` is handled by the registration endpoint as a duplicate-email response.
- Existing PBKDF2 hashes and salts remain in the same textual representation and can be preserved during a future data migration.
- Session records should **not** be migrated to the new host. Invalidate sessions and require users to sign in again after cutover.
- The legacy `feedback` table intentionally has no foreign key to `projects`; this preserves rows whose `project_id` is `default`. Those rows must remain isolated until a deliberate ownership decision is made.
- The API trusts `X-Forwarded-For` only when `TRUST_PROXY=true`. Keep the Node service bound to `127.0.0.1`, expose only Caddy publicly, and firewall the PostgreSQL port from the internet.
- Do not use this as a production service until PostgreSQL integration tests, backup/restore tests, security review, and deployment checks have passed.

## Create a migration bundle from a D1 export

First, using an authenticated Wrangler installation and the correct database name, create a SQL export:

```sh
npx wrangler d1 export vibefeedback-db --remote --output=./d1-export.sql
```

Then, from the repository root, convert it locally:

```sh
node server/migration/export-d1-sql.js --input ./d1-export.sql --output ./d1-export.json
```

The converter reads only the SQL file, extracts the `users`, `projects`, and `feedback` tables, validates the resulting bundle, and refuses to overwrite an existing output file. It does not contact Cloudflare or PostgreSQL. Keep both export files private: they contain account data and password hashes. Run an export only during a planned maintenance window because Cloudflare documents that an active D1 export blocks other database requests.

## Controlled migration bundle import

The importer accepts a versioned JSON bundle with this top-level shape: `format: vibefeedback-d1-export`, `version: 1`, `source: cloudflare-d1`, `exported_at`, and `tables.users`, `tables.projects`, `tables.feedback` arrays. Every row must contain all columns from the PostgreSQL schema. The validator checks required fields, types, duplicate IDs/emails/public IDs, user ownership references, enum values, ratings, and JSON tags before connecting to PostgreSQL.

First validate a bundle without opening a database connection:

```sh
node server/migration/import-bundle.js --file ./d1-export.json --dry-run
```

Import only into a newly prepared, disposable/empty PostgreSQL database:

```sh
DATABASE_URL='postgres://...' node server/migration/import-bundle.js --file ./d1-export.json --confirm-empty-target
```

The importer locks all five tables, refuses to proceed if any target table contains rows, inserts users/projects/feedback in one transaction, and rolls back on error. It intentionally does not import sessions or rate-limit counters. Legacy feedback with `project_id = 'default'` is preserved as-is and is not assigned to a user. The JSON bundle must be created from a verified D1 export using a separately reviewed conversion step; this repository does not yet automate or execute the Cloudflare D1 export itself. Never point this command at production or a database containing data you need to keep.

## Not included yet

- Automated authenticated invocation of Wrangler and live D1 export; export remains a deliberate operator-run command.
- Production deployment scripts or secrets.
- Email verification/password reset.
- Billing, public launch, or changes to Cloudflare production.
