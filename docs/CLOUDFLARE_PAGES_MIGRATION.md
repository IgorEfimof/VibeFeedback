# Cloudflare Pages migration (safe, staged)

This repository keeps GitHub Pages as the current production site while Cloudflare Pages is prepared as a second deployment target.

## Current safety rules

- The existing GitHub Pages workflow is unchanged.
- The Cloudflare Pages workflow is manual-only (`workflow_dispatch`); pushes to `main` do not publish there automatically.
- The Cloudflare Pages project name is `vibefeedback`; the expected production URL is `https://vibefeedback.pages.dev` once the first deployment succeeds.
- No D1 migration, Worker route, production API URL, or existing feedback record is changed by this hosting step.
- Do not disable GitHub Pages until the Cloudflare Pages site and API connectivity have been tested.

## GitHub Actions secrets

The workflow uses the existing repository secrets:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`

The API token must include Cloudflare Pages write/edit access for the account, in addition to the permissions already needed by the Worker/D1 deployment. Never put the token in source code or send it in chat.

## First deployment

1. Confirm the two repository secrets exist.
2. Confirm the Cloudflare API token has Pages: Edit permission for the correct account.
3. In GitHub, open **Actions → Deploy VibeFeedback to Cloudflare Pages → Run workflow**.
4. If the run succeeds, open `https://vibefeedback.pages.dev` and test the interface.
5. Keep GitHub Pages available as the fallback until the new deployment is verified.

If the workflow fails at project creation/deployment with an authorization error, update the existing Cloudflare API token permissions and rerun. No paid VPS is required.

## Important: same-origin authentication

Moving the static site to `pages.dev` does **not by itself** make the current Worker same-origin. The Worker currently lives at `workers.dev`, so cookie-based authentication will need a deliberate same-origin routing design (for example, a Pages Functions/API proxy or a Worker route on a suitable domain). Do not implement login cookies until that routing and cookie scope are designed and tested. The existing Worker API and D1 remain unchanged in this migration stage.
