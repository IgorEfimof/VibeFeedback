# VibeFeedback SaaS Architecture Plan

**Status:** Phases 0–2 complete; Phase 3 authentication API is under development on `feat/auth-foundation`.
**Date:** 2026-11-28
**Scope:** Safely evolve VibeFeedback into a multi-user SaaS on Cloudflare Pages, Workers, and D1 without requiring a paid VPS.

## Current verified deployment

- Frontend: `https://vibefeedback.pages.dev`
- API Worker: `https://vibefeedback-api.rromanov2023.workers.dev`
- D1 database: `vibefeedback-db`
- Pages Function proxies same-origin `/api/*` requests to the Worker.
- The existing `feedback` table and legacy `ADMIN_API_KEY` read/update endpoints remain in place.
- The production D1 SQL console confirmed tables `feedback`, `users`, `projects`, `sessions`, and the D1 migration ledger.
- The production migration ledger confirmed `0001_init.sql` and `0002_saas_core.sql` applied.
- `PRAGMA foreign_key_check;` completed successfully and returned no rows.
- No account-facing authentication endpoint has been deployed to production yet.

## Data and legacy safety

Keep the existing `feedback` table and its records. Existing feedback uses project ID `default`. Do not assign those records to a new account or expose them to ordinary users until a deliberate ownership/bootstrap plan has been reviewed and tested.

The additive `0002_saas_core.sql` migration creates:
- `users`: normalized ASCII email, password hash/salt/algorithm parameters, verification timestamp, account timestamps and disable flag.
- `projects`: owner, name, unique public identifier and timestamps.
- `sessions`: user, unique token hash, expiry, last-seen and revocation timestamps.

The production database currently has these tables. Migration `0003_auth_rate_limits.sql` is being added on the feature branch and must be applied only after its PR is reviewed and merged and the deployment instructions are provided.

## Authentication design

Planned first endpoints:
- `POST /api/auth/register`
- `POST /api/auth/login`
- `POST /api/auth/logout`
- `GET /api/auth/me`

Security requirements:
- PBKDF2-HMAC-SHA-256 using Web Crypto; persist algorithm, iteration count, salt and hash version. Cloudflare Workers currently caps Web Crypto PBKDF2 at 100,000 iterations, so use that supported ceiling and retain per-user iteration metadata for future hash upgrades.
- Never store plaintext passwords.
- Cryptographically random session tokens; store only SHA-256 token hashes in D1.
- Session cookie is HttpOnly, Secure, SameSite=Lax, Path=/, and bounded to 30 days.
- State-changing auth requests require an allowlisted Origin; logout additionally checks a double-submit CSRF token.
- Rate-limit registration and login using SHA-256 source-IP/action/time-window buckets; rotate bucket keys each window and delete rows older than 24 hours; do not store raw IP addresses.
- Never put passwords, raw session tokens, or admin secrets in localStorage, URLs, frontend source, or logs.
- The current shared admin-key workflow remains separate and unchanged during rollout.

Email verification and password reset are not available until a transactional email service is deliberately selected and configured. The UI/API must not claim an email was sent when no provider exists. No paid service is to be enabled without explicit approval.

## Tenant isolation and public feedback

Do not expose global feedback reads or updates as customer endpoints. Before enabling dashboard/backlog access for signed-in accounts:
1. Validate the server-side session.
2. Resolve the requested project.
3. Verify ownership on the server.
4. Include the authorized project ID in every SQL read/update.
5. Test two accounts against each other to prove cross-tenant access is denied.

A project's public identifier may allow submission only; it must never grant read/update access. Legacy `default` data remains isolated until an explicit ownership decision is made.

## Rollout checklist

### Phase 0 — Baseline
- [x] Record deployment URLs and D1 identity.
- [x] Confirm production health endpoint.
- [x] Preserve current working application.

### Phase 1 — Same-origin API proxy
- [x] Add Pages Function proxy.
- [x] Deploy and manually verify Pages-origin health/API behavior.

### Phase 2 — Additive D1 core schema
- [x] Add users, projects and sessions migration.
- [x] Validate migration SQL locally.
- [x] Apply `0002_saas_core.sql` to production D1.
- [x] Confirm migration ledger contains 0001 and 0002.
- [x] Confirm required tables exist.
- [x] Run `PRAGMA foreign_key_check;`; no violations returned.

### Phase 3 — Authentication API (feature branch; not production)
- [x] Implement registration, login, logout and current-session endpoints in Worker source.
- [x] Add PBKDF2 password hashing and hashed random session tokens.
- [x] Add strict Origin checks and CSRF validation for logout.
- [x] Add D1-backed rate-limit storage migration.
- [x] Validate Worker syntax and test auth flows against a disposable local D1 database (registration, duplicate rejection, session, logout, invalid login, valid login).
- [x] Rotate rate-limit bucket hashes per time window and prune records older than 24 hours.
- [ ] Review and merge the feature PR.
- [ ] Apply migration 0003 to production D1 after merge.
- [ ] Deploy Worker and verify auth endpoints through the Pages proxy.
- [ ] Build and connect the registration/login UI.

### Phase 4 — Project-scoped feedback
- [ ] Implement authenticated project list/create/read operations.
- [ ] Implement project-scoped feedback reads and updates with server-side ownership checks.
- [ ] Keep legacy default data isolated until a deliberate ownership/bootstrap operation.
- [ ] Prove account A cannot read or modify account B's data.

### Phase 5 — Public feedback and embed
- [ ] Accept public feedback using project public IDs only.
- [ ] Ensure public IDs cannot read or mutate feedback.
- [ ] Add and test public-submission abuse controls.

### Phase 6 — Launch readiness
- [ ] Decide email verification and password-reset provider.
- [ ] Review privacy notice, export/deletion, backup, abuse and operational limits.
- [ ] Consider pricing/billing only after isolation and launch-readiness checks.

## Operational constraints

Use the existing Cloudflare/GitHub setup where free tiers are sufficient. Do not introduce a VPS, paid database, paid email provider, or paid add-on without first explaining the cost and receiving explicit approval. Treat every production migration and deployment as a separately verified step.
