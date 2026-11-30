# REST API — `/api/v1/*` (P7)

All routes live under `apps/web/src/app/api/`. Route handlers are plain
functions over web-standard `Request`/`Response` (no `next/server`
import), so they are invoked directly in unit tests with no dev
server and no browser. Each route file exports `handle*` functions
plus thin `GET`/`POST`/`PATCH`/`DELETE` adapters that unwrap Next 15's
`Promise` route params.

Cross-cutting helpers live in `apps/web/src/lib/`:

- `http.ts` — `ApiError`, `jsonResponse`, `errorToResponse`,
  `parseJsonBody`, `validateQuery`, `resolveDb`, `resolveGemini`.
- `auth.ts` — session layer, API keys, RBAC (see below).
- `db.ts` — `getRequestDb` (lazy singleton + one-time migrations).
- `secrets.ts` — webhook-secret encryption + the P4 `SecretResolver`
  hook (see below).

## Response envelope and errors

Success: the frozen Zod schema shape for that resource, as JSON.
Errors: `{ error: string, code: string, details?: unknown }`.

| Status | Meaning |
|--------|---------|
| 400 | Invalid input (Zod validation, bad CSV, bad JSON body, half-open date range) |
| 401 | Missing or invalid session cookie / API key |
| 403 | Authenticated but not allowed (cross-workspace, client_viewer writing, missing scope) |
| 404 | Workspace / goal / alert / recommendation / report / webhook / key / user not found |
| 409 | Conflict: duplicate slug, duplicate user, already-decided recommendation, already-resolved alert, unique-constraint violation |
| 500 | Server misconfiguration (missing `DMAD_SESSION_SECRET` / `WEBHOOK_ENCRYPTION_KEY`) or an unexpected internal error; the body never leaks internals |

`errorToResponse` maps frozen core errors explicitly: `WorkspaceNotFoundError`,
`ReportNotFoundError`, `RecommendationNotFoundError`, `AlertNotFoundError`
→ 404; `RecommendationAlreadyDecidedError`, `AlertAlreadyResolvedError`
→ 409; `CsvFileError`, `CsvImportRejectedError`,
`ManualEntryValidationError`, `InvalidReportSnapshotError` → 400
(CSV rejections carry `details: [{ line, message }]` for the first 20
rejected lines); `DemoRealMismatchError` → 500; `UserExistsError` → 409;
webhook/session secret errors → 500 `server_misconfigured`; SQLite
`SQLITE_CONSTRAINT_UNIQUE` → 409 (safety net).

## `data_mode` and demo isolation (R6)

Every response that touches workspace data carries `data_mode`:
`"demo"` or `"real"`, taken from the workspace row. Demo and real rows
never mix: all reads/writes are scoped by `workspace_id` AND the
workspace's `is_demo` flag (P1 triggers enforce it at the database
level). Creating a workspace with `"demo": true` seeds the deterministic
demo dataset through the normal ingestion path (P2) instead of the
other fields.

## Authentication

### Deviation from the Neon plan (documented, deliberate)

Plan §1 specifies Better Auth with its Drizzle SQLite adapter.
Better Auth 1.7.29 cannot work against the frozen P1 schema without a
schema change: its core models are `user` / `session` / `account` /
`verification` (verified in the installed `better-auth` dist), and
email/password credentials live in the `account` table, while the
frozen schema has only `users` — no `session`, `account`, or
`verification` tables. Adding those tables would be a frozen-schema
change, which P7 is forbidden to make. The session layer below is
therefore implemented directly on the frozen tables. The `better-auth`
dependency stays declared for P8's client hooks; no better-auth runtime
code is used by the API. If the schema is ever extended, this layer can
be replaced by the adapter without changing any route contract.

### Sessions

- Passwords: scrypt hashes (`scrypt$<salt hex>$<key hex>`, N=16384,
  r=8, p=1, 64-byte key) in `users.password_hash`. Minimum length 8,
  enforced by the route schemas.
- Sessions: stateless HMAC-SHA256 signed cookies, no server-side
  session table. Cookie `dmad_session`, value
  `dmad1.<payload>.<signature>`, 7-day TTL. The payload carries only
  the user id + expiry; roles/permissions are re-read from the database
  on every request. Signing secret: `DMAD_SESSION_SECRET` (64 hex
  chars). Verification is constant-time; malformed/expired/tampered
  tokens are rejected. **Sign-out only clears the cookie client-side:
  a signed token stays valid until expiry** (stateless tokens cannot
  be revoked without a denylist — accepted limitation, recorded here).
- `POST /api/auth/signup` — bootstrap only: succeeds only when zero
  users exist (403 afterwards); creates the owner, sets the cookie.
- `POST /api/auth/sign-in` — generic `Invalid email or password` for
  unknown users and wrong passwords alike; sets the cookie.
- `POST /api/auth/sign-out` — clears the cookie; needs no auth.
- `GET /api/auth/session` — returns the public user shape
  `{ id, email, name, role }`; 401 without a valid session.
- `POST /api/auth/users` — owner sessions only; body
  `{ email, name?, password, role }` where role is `"owner" | "client"`
  (the *user-account* vocabulary — distinct from the *membership*
  vocabulary `owner | client_viewer` used on workspace members).
  Duplicate email → 409.
- Edge middleware (`apps/web/src/middleware.ts`, matcher
  `/api/v1/:path*`) performs a presence-only check (Authorization
  header OR session cookie → else 401). Validity is always enforced
  again inside the route handlers. The cookie name is duplicated in
  the middleware on purpose: it must not import `lib/auth.ts` (which
  would pull `better-sqlite3` into the Edge runtime).

### API keys

- Format `dmad_` + 48 hex chars. Only the SHA-256 hash is stored
  (`api_keys.key_hash`); the raw key is returned exactly once at
  creation. `last_used_at` updates on each successful use.
- Keys are bound to exactly one workspace and carry scopes.
  **Empty scopes (or `*`) mean unrestricted** — the P7 convention.
- Scope vocabulary (`<resource>:read|write`): `kpis`, `channels`,
  `campaigns`, `goals`, `alerts`, `anomalies`, `ai`, `recommendations`,
  `reports`, `webhooks`, `activity`, `ingest`, `workspaces`,
  `api_keys`. A key without the required scope gets 403; a key used
  against any other workspace gets 403.
- Session (cookie) auth takes precedence over Bearer auth when both
  are present.

### RBAC summary

- Workspace owners: full access to their workspaces.
- Membership rows: `owner` members full access; `client_viewer`
  members read-only (any write → 403).
- No membership and not the owner → 403 (after the workspace-exists
  check, which returns 404 for missing workspaces — a caller cannot
  distinguish "missing" from "forbidden" for workspaces they cannot
  see, because the 404 fires first).
- `POST /api/v1/workspaces` and `POST /api/auth/users` require an
  owner-role session (API keys cannot create workspaces or users:
  `isOwnerSession` is false for key callers).

## Endpoints

Base: `/api/v1`. All query params are validated with the frozen Zod
schemas; unknown/invalid values → 400.

| Method & path | Auth / scope | Notes |
|---------------|--------------|-------|
| `GET /api/v1/health` | any authenticated caller | `{ status, database, gemini_configured, gemini_quota }`. `gemini_quota` is always `"unknown"`: quota is never probed with a live call (probing would spend quota). |
| `GET /api/v1/workspaces` | session only | Owned + member workspaces, deduplicated. API keys get only their own workspace. |
| `POST /api/v1/workspaces` | owner session | Body: frozen `workspaceCreateSchema` + optional `demo` flag. `demo: true` seeds demo data (201 when newly seeded, 200 when the slug already exists); otherwise inserts the workspace + owner membership (201; duplicate slug → 409). Response: frozen `workspaceSchema` shape (`is_demo`/`ai_data_consent` as booleans; **no `data_mode` field** — the schema predates that convention). |
| `POST /api/v1/workspaces/[id]/members` | owner write | Body `{ user_id, role: owner \| client_viewer }`. Upsert: returns 200 whether the row was inserted or updated. Unknown user → 404. |
| `POST /api/v1/ingest/csv` | `ingest:write` | `multipart/form-data`: `workspace_id`, `channel`, `file`. 201 with the frozen `importBatchResultSchema` shape. All-bad files write nothing (400 with rejected lines). |
| `POST /api/v1/ingest/manual` | `ingest:write` | Body: frozen `manualEntryRequestSchema`. 201 with the import-batch shape. |
| `GET /api/v1/kpis` | `kpis:read` | Query: frozen `kpisQuerySchema`. `channel` omitted/`overview` → exactly 8 overview KPIs (R1); otherwise the channel report. |
| `GET /api/v1/channels/[channel]` | `channels:read` | Channel from the URL path (frozen `channelSchema`, includes `crm_revenue`). |
| `GET /api/v1/campaigns` | `campaigns:read` | See aggregation definitions below. |
| `GET /api/v1/goals` | `goals:read` | Lists frozen `goalSchema` items. |
| `POST /api/v1/goals` | `goals:write` | Body: frozen `goalCreateSchema`. 201. |
| `PATCH /api/v1/goals` | `goals:write` | Body `{ goal_id, active }` (no frozen schema; defined here). Activates/deactivates. Unknown goal → 404. |
| `GET /api/v1/alerts` | `alerts:read` | Frozen `alertsQuerySchema`/`alertsResponseSchema`. |
| `PATCH /api/v1/alerts` | `alerts:write` | Body: frozen `alertPatchSchema` (`acknowledged`/`resolved`). The alert's workspace governs authorization; no `workspace_id` in the body. Already-resolved → 409. |
| `GET /api/v1/anomalies` | `anomalies:read` | Frozen `anomaliesQuerySchema`/`anomalyReportSchema`. Read-only; nothing is written. |
| `POST /api/v1/ai/ask` | `ai:read` | Body: frozen `aiAskRequestSchema`. `start_date`/`end_date` must be given together or not at all (400 otherwise). Returns the frozen `aiAskResponseSchema` shape. |
| `GET`/`POST /api/v1/ai/summary` | `ai:read` | Body/query `{ workspace_id, week_start, week_end }`. Returns `{ workspace_id, data_mode, date_range, summary, ai_status, grounded_metrics }` (no frozen schema; defined here). No consent or no key → deterministic text with an honest `ai_status` (`skipped` / `fallback_no_quota`). |
| `GET /api/v1/recommendations` | `recommendations:read` | Query `{ workspace_id, status? }`. Every item carries `requires_owner_approval: true` plus `decided_by`/`decided_at`. |
| `POST /api/v1/recommendations/[id]/decision` | `recommendations:write` | Body: frozen `recommendationDecisionSchema`. Approval records the decision only — **it executes nothing** (R14–R16). Already-decided → 409. |
| `GET /api/v1/reports` | `reports:read` | Lists stored snapshots. `ai_status` is derived: stored `ai_summary` non-null → `generated`, else `skipped` (the `fallback_no_quota` distinction is not persisted). |
| `POST /api/v1/reports` | `reports:write` | Body: frozen `reportCreateSchema`. See report semantics below. |
| `GET /api/v1/reports/[id]/download` | `reports:read` | Serves the rendered PDF as an attachment. The path comes from the stored row, never from the request. No PDF rendered / file missing → 404. |
| `GET /api/v1/webhooks` | `webhooks:read` | Lists subscriptions **without secrets**. |
| `POST /api/v1/webhooks` | `webhooks:write` | Body: frozen `webhookSubscriptionCreateSchema`. Returns the subscription plus `signing_secret` **once** (201). |
| `DELETE /api/v1/webhooks/[id]` | `webhooks:write` | Deactivates (`active = 0`, row kept for audit). Returns `{ id, active: false }`. |
| `GET /api/v1/api-keys` | `api_keys:read` | Lists keys without hashes (prefix only). |
| `POST /api/v1/api-keys` | `api_keys:write` | Body `{ workspace_id, name, scopes? }`. 201 with the raw `key` returned once. |
| `DELETE /api/v1/api-keys/[id]` | `api_keys:write` | Revokes (hard delete). Returns `{ id, revoked: true }`. |
| `GET /api/v1/activity` | `activity:read` | Frozen `activityQuerySchema`/`activityResponseSchema`. Newest first, limit clamped by the core reader. |

Mutating handlers write an activity-log entry (R17) via
`logApiMutation`; read-only `GET`s do not log. Handlers never emit
webhooks synchronously (P9 worker scope); alert dispatch is P4/P9
territory.

## Campaign aggregation (no core helper exists)

`GET /api/v1/campaigns` aggregates in-route; this is the single
definition:

- `spend_cents`: SUM of `spend_cents` rows for the campaign.
- `leads`: SUM of `leads` rows.
- `conversions`: SUM of the channel conversion metrics
  (`google_ads_conversions`, `meta_results`, `ga4_key_events`,
  `email_conversions`) — platform metrics keep distinct names (R7)
  and are summed only within their own campaign.
- `cpl_cents`: spend / leads, null when either side has no rows or
  leads is 0 (R11).
- `roas`: revenue / spend, null when either side has no rows or spend
  is 0.
- `sources`: distinct data-source labels behind the campaign's rows.
- Only campaigns with at least one metric row in range appear.
- All rows scoped by `workspace_id` AND `is_demo` (R6).
- Sorting: `sort_by` spend (default) / conversions / cpl / roas;
  nulls sort last. `limit` clamps to 1–100 (default 50).

## Report semantics

- `POST /api/v1/reports` builds the snapshot with P6's
  `generateReportSnapshot` (frozen `reportCreateSchema` /
  `reportCreateResponseSchema`). With `include_ai_summary: true`, the
  AI summary is generated first via P5; if that call throws, the
  report still succeeds with a null summary (the builder marks
  `fallback_no_quota` honestly) instead of failing the request.
- `format: pdf` additionally renders a branded PDF via P6's
  `renderReportPdf` (injected `browserFactory` in tests; the default
  Playwright factory in production). **When rendering fails
  (e.g. no Chromium binary), the snapshot is still returned with
  `pdf_url` omitted — never a fabricated link.**
- A share token is minted per report: 32 random bytes, hex in the
  `share_url` (`/portal/<workspace slug>?token=<token>`), SHA-256
  stored, 30-day expiry. The portal itself is P8's surface; token
  verification belongs there.
- `GET /api/v1/reports/[id]/download` serves `application/pdf` with
  a `Content-Disposition: attachment` filename from the stored path.

## Webhook secrets (P9 handoff)

P4 stores webhook secrets verbatim (known limitation, P4 decision 8).
P7 closes the webhook half: secrets are encrypted with the SAME
algorithm P11 uses for OAuth tokens (AES-256-GCM, 12-byte IV, auth
tag, base64url parts) but under a SEPARATE key
(`WEBHOOK_ENCRYPTION_KEY`, 64 hex chars) and a distinct `wh1.` blob
prefix, so a webhook blob can never be mistaken for an OAuth blob and
the two keys rotate independently. `lib/secrets.ts` exports
`createSecretResolver()`, the hook P4's `emitWebhookEvent` accepts:
**any caller that emits webhooks (P9 worker jobs, the P4 alert
dispatcher via its webhook-emitter override) MUST pass the resolver,
because `emitWebhookEvent`'s default path uses the stored value
verbatim as the HMAC secret** — with encrypted secrets stored, that
would sign with ciphertext. Missing/invalid key → 500
`server_misconfigured` (the messages name only the env var).

## Autonomy rules (R13–R18)

No route spends money, edits campaigns, or messages clients. The API
only reads data, records decisions, and generates drafts/reports.
Recommendations stay `draft` until an owner decides; approval executes
nothing. Nothing here schedules or sends anything.

## Environment variables (new in P7; the Chief consolidates `.env.example`)

| Variable | Required for | Notes |
|----------|--------------|-------|
| `DMAD_SESSION_SECRET` | session cookies | 64 hex chars; unset → cookie auth skipped, Bearer keys still work; `requireAuth` via cookie then 401s |
| `WEBHOOK_ENCRYPTION_KEY` | webhook secret encryption | 64 hex chars; unset/invalid → webhook creation 500 `server_misconfigured` |
| `GEMINI_API_KEY` | live AI narration (P5) | absent → deterministic fallback, no throw |
| `OAUTH_ENCRYPTION_KEY` | P11 OAuth token store | not used by P7 |
| `SMTP_*` | P6 report email | not used by P7 routes |

## Not done by P7

- The client portal (`/portal/<slug>`) and share-token verification
  (P8).
- E2E specs over a running server (P8 writes them; the Chief runs
  them after the Chromium approval lands).
- Live Gemini response-shape verification (`response.text` /
  `usageMetadata`) — needs a real key; P5's client handles it.
- `next build` currently fails at Next-config load in this sandbox
  (pre-existing toolchain issue, P8-owned); `tsc --noEmit` on the web
  app is clean for all P7 files.
