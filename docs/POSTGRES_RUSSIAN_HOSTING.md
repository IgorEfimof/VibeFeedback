# Russian-hosted PostgreSQL migration plan

**Status:** experimental foundation added on `feature/postgres-migration-foundation`. Not production-ready.

## Goal

Prepare a separate version of VibeFeedback that can run with its API and database on infrastructure physically located in Russia. The existing Cloudflare Pages/Workers/D1 deployment remains untouched while this work is tested.

## Current design

- Reuse the existing Worker request handler and Web APIs.
- Replace the D1 database binding with a narrow PostgreSQL compatibility adapter.
- Run the handler in Node.js 20+.
- Serve the existing static frontend and legal pages from the same custom domain through Caddy.
- Proxy only `/api/*` to the Node process on loopback.
- Keep PostgreSQL bound to localhost; do not expose port 5432 publicly.

The compatibility adapter supports the D1 operations currently used by the Worker: prepared statements, bound parameters, single-row reads, multi-row reads, writes, and transactional batches. This avoids an unnecessary rewrite of the business logic.

## Data model

The PostgreSQL schema mirrors these tables:

- `feedback`
- `users`
- `projects`
- `sessions`
- `auth_rate_limits`

The legacy `feedback.project_id = 'default'` records remain valid and are not assigned to a user automatically. The schema deliberately does not add a foreign key from feedback to projects.

## Data migration rules

A guarded JSON-bundle importer now exists at `server/migration/import-bundle.js`. It validates the documented bundle format, checks relationships and duplicate keys, locks all five target tables, refuses non-empty targets, and imports users, projects, and feedback atomically. It intentionally omits sessions and rate-limit counters. It does not yet perform the Cloudflare D1 export or convert a Wrangler SQL dump into the bundle; that source-export/conversion stage remains separate and must be reviewed and tested before any real migration.


Before any migration:

1. Export a full database backup from D1 and verify that it can be read.
2. Keep the original D1 database unchanged.
3. Copy users, projects, and feedback while preserving IDs and timestamps.
4. Preserve PBKDF2 password hashes, salts, algorithm, iteration count, and version.
5. Do not copy active sessions; users sign in again after cutover.
6. Reconcile row counts and verify representative records.
7. Run the full API smoke test and backup/restore test against the PostgreSQL copy.

Rate-limit buckets may be reset at cutover; they are temporary security counters, not account data.

## Security and operations still required

- Verify that the selected VPS and PostgreSQL storage are physically located in Russia.
- Configure TLS, firewall, SSH access, least-privilege PostgreSQL roles, and unattended security updates.
- Keep secrets outside Git and restrict file permissions.
- Configure encrypted, automated backups with a separate failure domain and test restoration.
- Ensure logs do not contain passwords, raw session tokens, feedback contents, or unnecessary personal data.
- Keep the Node API bound to loopback behind a trusted reverse proxy. Trust forwarded client IP headers only from that proxy.
- Review all data flows, hosting providers, logs, backups, DNS, and subprocessors for applicable Russian personal-data requirements.

## Rollout boundary

This branch is for development and tests only. It does not change Cloudflare production, apply migrations to D1, purchase a server/domain, or publish a new live site. A separate approval is required before each of those actions.
