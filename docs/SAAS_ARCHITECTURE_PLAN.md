# VibeFeedback SaaS Architecture Plan

**Status:** Phases 0–1 complete; Phase 2 migration prepared for review (not yet applied to D1)  
**Date:** 2026-11-28  
**Scope:** Prepare a safe transition from the current single-project prototype to a multi-user SaaS on the existing Cloudflare + GitHub free-tier-oriented stack.

## 1. Goals and non-goals

### Goals
- Allow users to register and sign in with email + password.
- Give each account its own projects and feedback workspace.
- Keep feedback data isolated between accounts and projects.
- Let product owners collect feedback through a public project-specific form/embed.
- Keep the existing Cloudflare Pages + Worker + D1 deployment model; do not require a paid VPS.
- Preserve all existing feedback and keep the current service working during rollout.

### Non-goals for the first release
- No paid infrastructure or paid email provider without the owner's explicit approval.
- No billing/subscriptions until authentication and tenant isolation are proven.
- No team invitations/roles beyond a simple owner model in the first iteration.
- No destructive database rebuild or deletion of legacy records.

## 2. Current state (verified from repository)

- Frontend: single-file `index.html`, deployed to Cloudflare Pages at `https://vibefeedback.pages.dev`.
- API: Cloudflare Worker `vibefeedback-api` at `https://vibefeedback-api.rromanov2023.workers.dev`.
- Database: Cloudflare D1 database `vibefeedback-db`.
- Current D1 schema has one `feedback` table. `project_id` defaults to `default`.
- Public `POST /api/feedback` writes to the shared `default` project.
- `GET /api/feedback` and `PATCH /api/feedback` are protected by one shared `ADMIN_API_KEY`.
- Browser CORS currently allows the GitHub Pages fallback and the Cloudflare Pages origin.
- Pages and Worker use different origins. A browser cookie issued by a direct request to `workers.dev` is not a same-origin Pages session.

The current implementation is a working single-tenant prototype, not yet a multi-tenant SaaS. Do not expose the existing global read/update endpoints as user-facing SaaS endpoints.

## 3. Target request architecture

Use the Pages site as the browser-facing origin:

```text
Browser
  |
  | https://vibefeedback.pages.dev/api/*
  v
Cloudflare Pages Function (same-origin entry point)
  |
  | server-side proxy
  v
Cloudflare Worker API
  |
  v
Cloudflare D1
```

A Pages Function route such as `functions/api/[[path]].js` can proxy API requests to the Worker. Confirm Cloudflare Pages Functions routing and deployment behavior in a test branch before changing the production frontend. The browser should call relative `/api/...` URLs after the proxy is proven.

Why this matters: the browser sees the Pages origin for requests and cookies. The Pages Function forwards requests to the Worker server-side. Do not rely on cookies being shared between `pages.dev` and `workers.dev`; they are different origins.

Keep the Worker URL and proxy target in server-side configuration, not in user-editable form fields.

## 4. Proposed data model (additive migrations only)

Keep the existing `feedback` table and its records.

Proposed tables:

- `users`: id, normalized email (unique), password hash, password salt/parameters, email verification timestamp (nullable), created_at, updated_at, disabled_at.
- `projects`: id, owner_user_id, name, public_slug or public_id, created_at, updated_at, archived_at.
- `sessions`: id, user_id, token_hash (unique), created_at, expires_at, last_seen_at, revoked_at.
- `project_members` (optional for a later team release): project_id, user_id, role, created_at, unique pair.
- `auth_rate_limits` or an equivalent rate-limit mechanism, selected after testing D1/Cloudflare limits.

Add an indexed `project_id` relationship to feedback if not already present (it already exists). Add foreign keys only after confirming the migration strategy and existing data compatibility.

### Legacy data preservation
- Existing rows currently use `project_id = 'default'`.
- Do not delete, rewrite, or silently expose these records during the first schema migration.
- Before enabling tenant access, create a deliberate one-time ownership/bootstrap plan for the legacy project.
- Verify row counts and sample records before and after every data migration.
- Keep a rollback path; additive schema changes should not require dropping existing columns or tables.

## 5. Authentication and session security

- Normalize accepted email addresses to lowercase ASCII and enforce a unique database constraint. The first release rejects non-ASCII address characters; internationalized domains must be supplied in IDNA/Punycode form. This avoids SQLite NOCASE's ASCII-only case-folding ambiguity.
- Never store plaintext passwords.
- Use a reviewed password-hashing implementation supported by Cloudflare Workers. Web Crypto PBKDF2 is an available baseline; choose and benchmark parameters before implementation. Store algorithm/version and parameters with each hash so they can be upgraded.
- Generate session tokens with cryptographically secure randomness. Store only a SHA-256 hash of each token in D1.
- Set session cookies as `HttpOnly; Secure; SameSite=Lax; Path=/` with a bounded lifetime.
- Rotate or revoke sessions on logout, password change, and account disablement.
- Check session expiry and revocation on every protected request.
- Protect state-changing requests with strict Origin checks and a session-bound CSRF strategy. SameSite cookies alone are not the only defense.
- Use generic login/reset responses to reduce account enumeration.
- Add rate limiting for registration, login, password reset, and public feedback submissions. Do not claim robust abuse protection until the selected implementation is tested.
- Never place passwords, session tokens, or admin secrets in localStorage, URLs, frontend source, or logs.

## 6. API authorization and tenant isolation

Every authenticated data query must derive the user identity from a validated server-side session, not from a user-supplied `user_id`.

For every dashboard/backlog read or update:
1. Validate the session.
2. Resolve the requested project.
3. Confirm the authenticated user owns or is a member of that project.
4. Include the authorized `project_id` in the SQL query itself.

Do not fetch all feedback and filter it in the browser. Do not trust a project ID supplied by the browser without an ownership check.

Suggested endpoint groups:
- `POST /api/auth/register`
- `POST /api/auth/login`
- `POST /api/auth/logout`
- `GET /api/auth/me`
- `GET/POST /api/projects`
- `GET/PATCH /api/projects/:id`
- `GET/PATCH /api/projects/:id/feedback` (authenticated and project-scoped)
- `POST /api/public/:public_id/feedback` (public intake only; cannot read or edit feedback)

The old global `GET/PATCH /api/feedback` endpoints should remain available only for a controlled migration/owner-admin period, then be retired after the new system is verified. Do not reuse the global `ADMIN_API_KEY` as normal customer authentication.

## 7. Public feedback collection

- Each project receives a public identifier suitable for embedding in a product or iframe.
- A public identifier is a locator, not an administrative secret. It grants permission only to submit feedback, never to read or edit it.
- Validate payload size, type, rating, text, email, and page fields server-side.
- Apply per-project and per-source rate limits, plus basic spam controls.
- Ensure the server assigns the project from the public identifier; never accept an arbitrary `project_id` from the form.
- Preserve the current local fallback behavior only with a clear message that locally stored feedback has not reached the server.

## 8. Email verification and password recovery

Email verification and password reset require a transactional email delivery provider. This can be deferred for the first technical milestone, but the limitation must be explicit:
- Do not pretend an email has been sent if no provider is configured.
- Do not enable a password-reset flow that cannot securely deliver a one-time link.
- Before public launch, choose an email provider only after checking free-tier limits, regional availability, privacy terms, and whether a payment method is required. Ask for explicit approval before enabling any paid service.

## 9. Rollout plan

### Phase 0 — Architecture and baseline
- Review this document.
- Record current deployment URLs, D1 database identity, current migration state, and successful health check.
- Keep current production behavior unchanged.

### Phase 1 — Same-origin API proxy
- Add a Pages Function proxy in a separate branch.
- Test health and existing feedback calls through the Pages origin.
- Confirm request methods, headers, response codes, CORS behavior, and error handling.
- Do not switch the production frontend until tests pass.

### Phase 2 — Additive database schema
- [x] Add `users`, `sessions`, and `projects` tables in `worker/migrations/0002_saas_core.sql`.
- [x] Validate the migration SQL against SQLite locally; confirm the legacy `feedback` table and a sample legacy row remain unchanged.
- [ ] Review the migration and confirm a production backup / rollback plan.
- [ ] Apply to a test/staging database first if available; otherwise apply to production only after explicit confirmation.
- [ ] Verify production feedback row counts and sample records before and after applying the migration.
- [ ] Do not enable account-facing endpoints yet.

### Phase 3 — Authentication
- Implement registration, login, logout, session validation, CSRF checks, and rate limiting.
- Test invalid credentials, duplicate email, expired/revoked sessions, logout, and cookie flags.
- Keep the existing admin workflow intact during testing.

### Phase 4 — Project ownership and isolation
- Create projects for authenticated users.
- Assign legacy `default` data only through a deliberate, verified ownership/bootstrap operation.
- Add project-scoped reads and updates.
- Test that User A cannot read, update, or infer User B's project or feedback.

### Phase 5 — Public feedback and embed
- Issue public project identifiers.
- Route public submissions to the correct project.
- Test invalid identifiers, spam limits, payload validation, and cross-project isolation.

### Phase 6 — Launch readiness
- Decide email verification and password reset provider.
- Review privacy notice, data export/deletion, backups, abuse handling, and operational limits.
- Only then discuss pricing, plans, and billing.

## 10. Acceptance criteria before production rollout

- Existing feedback records are preserved.
- No password or raw session token is stored in plaintext.
- Cookies are HttpOnly, Secure, and SameSite=Lax.
- Browser API calls use the same Pages origin after proxy verification.
- Every authenticated query is scoped by a server-verified project membership.
- A second test account cannot access the first account's data (and vice versa).
- Public project identifiers can submit feedback but cannot read or mutate it.
- Rate limits and error behavior are tested.
- Production deployment remains reversible, and no paid service is activated without explicit approval.

## 11. Operational constraints

The project should continue to use GitHub Actions, Cloudflare Pages, Workers, and D1 where their free tiers are sufficient. Free-tier quotas and product limits can change; check current Cloudflare limits before launch. Never introduce a VPS, paid database, paid email provider, or paid add-on without first explaining the cost and receiving explicit approval.

---

**Implementation note (2026-11-28):** Phase 1 is deployed and was manually confirmed through the Pages origin. Phase 2 migration file is prepared and syntax-checked, but has not been applied to any D1 database. The live application and database remain unchanged by Phase 2.
