# VibeFeedback PostgreSQL server foundation

This folder is an **experimental deployment foundation** for running the existing VibeFeedback API with PostgreSQL instead of Cloudflare D1.

It is deliberately separate from the current Cloudflare deployment. Nothing in this folder deploys, migrates, or changes the production database.

## What is included

- `postgres/schema.sql`: PostgreSQL equivalent of the current D1 tables.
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

## Not included yet

- Automated D1-to-PostgreSQL data export/import.
- Production deployment scripts or secrets.
- Email verification/password reset.
- Billing, public launch, or changes to Cloudflare production.
