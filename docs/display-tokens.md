# Workshop display tokens (AbleSign / unattended screens)

Read-only, individually revocable access to the Workshop board at `/display/workshop?token=...`.
`/workshop` and all other routes still require a normal login. A token is not a session and works on no other route.

## How it works
- Admin creates a token at **Administration -> Display Tokens** (`/admin/display-tokens`). The full URL is shown once; only a SHA-256 hash is stored.
- The route validates the token on **every** request, including the board's 30s `router.refresh()`. Revoking takes effect on the next refresh (~30s).
- Invalid/revoked/expired/unknown tokens get a 404 (no redirect, no data queried). A token-store/database fault is thrown to the route's error boundary (also no data).
- Both boundaries (`not-found.tsx`, `error.tsx`) show "Display unavailable" and reload the page (60s / 30s). A single failed refresh therefore cannot leave an unattended screen blank for good; once the fault clears or the token is fixed it recovers by itself.
- Optional per-token exact-IP allowlist (off by default) and optional expiry.
- Responses carry `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
- **Framing (AbleSign Chrome web player):** security headers live only in `next.config.ts`. The exact path `/display/workshop` gets the same CSP as everywhere else except `frame-ancestors https://player.ablesign.tv` (AbleSign's documented web player origin), and no `X-Frame-Options` (it cannot name an origin). Every other route, including `/display/workshop/x` and `/display/workshop2`, keeps `frame-ancestors 'none'` and `X-Frame-Options: DENY`. If the player still shows a blocked-frame error, open the player's browser console: the message names the ancestor origin being refused (e.g. a nested player frame or a different AbleSign host); add exactly that origin to `DISPLAY_FRAME_ANCESTOR` in `next.config.ts` (space separated) after confirming it with AbleSign.
- `src/proxy.ts` bypasses session auth for the exact pathname `/display/workshop` only.

## Deployment
1. Back up the database. Review `drizzle/0034_display_tokens.sql` (additive: one new table, one FK to `users`).
2. Apply the migration. This repo has historically applied some migrations by hand, so do **not** assume `drizzle-kit migrate` is in sync: it replays everything not recorded in `drizzle.__drizzle_migrations`. Check first (`SELECT count(*) FROM drizzle.__drizzle_migrations;` should include 0033). If the table is missing or behind, apply only this file directly, once: `psql "$DATABASE_URL" -f drizzle/0034_display_tokens.sql` (it is not idempotent; re-running fails on `CREATE TABLE`). Then deploy the app (`npm ci` picks up the new `server-only` dependency).
3. Sign in as an admin -> Display Tokens -> create a token named after the screen -> copy the URL into AbleSign.
4. Verify on the screen, then verify `/workshop` still redirects to login when signed out.

## Log hygiene (the token is in the query string)
The app never logs the token, and dev request logging skips this route. Infrastructure is configurable only by you:
- **nginx**: log `$uri`, not `$request`/`$request_uri`, for this location (or use a custom `log_format` without the query string), e.g.
  `location = /display/workshop { access_log /var/log/nginx/display.log display_nouri; ... }` with
  `log_format display_nouri '$remote_addr [$time_local] "$request_method $uri" $status $body_bytes_sent';`
- **Other proxies / APM / CDN**: strip or mask the `token` query parameter; exclude it from URL capture and error reports.
- Do not enable HTTP debug logging. Rotate the token if it ever appears in a log.

## Optional IP allowlist
Exact IPs only (no CIDR), comma separated, set at creation. The client IP is the **last** `X-Forwarded-For` entry (or `X-Real-IP`). Verified on `next start`: Next does not add its own entry when the header is present, so a directly exposed server is spoofable and a CDN + proxy chain yields the nearest hop, not the device. Only enable the allowlist behind exactly one trusted reverse proxy that appends/overwrites `X-Forwarded-For`, and test it from the real player. If an allowlist is set and no IP can be determined, access is denied.

## Rate limiting
Deliberately not done in the app: tokens are 256-bit (online guessing is infeasible) and an IP-keyed limiter could be abused to lock every screen out behind a shared/unknown IP. Rate-limit at the reverse proxy for this location, e.g. nginx `limit_req_zone $binary_remote_addr zone=display:1m rate=30r/m;` + `limit_req zone=display burst=20 nodelay;` (a screen refreshes ~2/min).

## Rollback
Remove `src/app/display`, the `display/workshop` exemption in `src/proxy.ts`, the extra `next.config.ts` rule, then `DROP TABLE display_tokens;`. The `workshop-queries` refactor is behaviour-neutral and may stay.
