# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Plandera (formerly Streamline Scheduler) is a self-hostable calendar/todo-list app with true end-to-end
encryption. Frontend: Next.js 14+ / React 19 / TypeScript / Tailwind / shadcn-ui. Backend: Rust (Axum +
SeaORM + PostgreSQL). Real-time sync via WebSocket. E2EE via the e2ee-lib packages. Works offline: a local
ciphertext copy plus a write outbox (see "Offline layer").

## Commands

Enter the dev shell first (`nix develop`, or `direnv allow` since `.envrc` uses `use flake`). The shell
exposes wrapper scripts (in `scripts/`, all delegating to `scripts/plandera-dev`) for the whole stack —
prefer these over raw `cargo`/`pnpm` invocations when working across both services:

```bash
start / stop / restart          # whole stack: db + backend + frontend
start-db / start-be / start-fe  # individual services
stop-be / stop-fe / stop-db
restart-be / restart-fe
build                           # build backend and frontend
migrate                         # run SeaORM migrations
test                            # run backend + frontend tests
test-be / test-fe               # test one side only
logs / logs-be / logs-fe / logs-db / logs-follow
```

### Frontend (`apps/frontend/`, package manager is pnpm)

```bash
pnpm dev                        # next dev
pnpm build
pnpm test                       # jest (ts-jest, jsdom env)
pnpm test:watch
pnpm exec jest test/path/to/file.test.ts   # single test file
```

Test files live under `apps/frontend/test/` (mirroring `app/`, `components/`, `utils/`), matched by
`test/**/*.test.ts?(x)`, not colocated with source. `@/*` path alias maps to the frontend root.

### Backend (`apps/backend/`, Rust 2024 edition)

```bash
cargo run                       # applies SeaORM migrations on startup, then serves
cargo test
cargo test test_name            # single test
cargo watch -x run              # hot reload (used by start-be)
cargo fmt && cargo clippy
```

Requires `DATABASE_URL` and `JWT_SECRET` env vars (set automatically by the Nix shellHook from `.env`,
or copy `apps/backend/env.example` to `apps/backend/.env` for manual setup).

## Architecture

### Zero-knowledge encryption model

The server never sees plaintext. Every user-data table (`calendar_events`, `can_do_list`, `projects`,
`calendars`, `countdowns`, `user_settings`) stores only an opaque ciphertext (`algorithm`, `ciphertext_hex`,
`nonce_hex`, `version`; see `apps/backend/src/entities/`) — the Rust backend has no notion of an event's
title, a task's due date, etc., it just stores and returns ciphertext blobs.

Crypto comes from the published e2ee-lib packages `@e2ee-lib/e2ee-auth` and `@e2ee-lib/oqs-kek` (source:
`/mnt/local-storage/git/libraries/e2ee-lib`), wrapped by `apps/frontend/utils/cryptography/encryption.ts`;
both are listed in `transpilePackages` in `apps/frontend/next.config.ts` because they ship TypeScript source.

- **Credentials**: on login the client fetches the account's salt and KDF version (`/api/auth/salt`), then
  `deriveAccountCredentials(email, password, salt, kdfVersion)` (`utils/cryptography/kdf.ts`) runs Argon2id
  (libsodium) to get a `cryptKey`; an `authKey` derived from it is what the server checks, so the password
  itself is never sent. Version 1 is the library's INTERACTIVE preset (old accounts), version 2 is 4 passes
  over 128 MiB (`LATEST_KDF_VERSION`); an account on an older version is moved to the latest at its next
  password sign-in (`upgradeKdf`, run by `OfflineBackendImpl.signIn`). `/api/auth/salt` answers an unknown
  email with a stable decoy salt, so it does not reveal which accounts exist. The webpage mirrors
  `kdf.ts` in `src/lib/kdf.ts`.
- **KEK**: `deriveKekKeyPair(cryptKey)` deterministically derives an ML-KEM-768 key pair; its public key
  is registered with the server (`kek_metadata` table).
- **Per-record DEK**: `encryptJsonForRecipients` encrypts each record's JSON with a fresh DEK
  (XSalsa20-Poly1305) and wraps that DEK with ML-KEM for every recipient principal. Wrapped DEKs live in the
  shared `deks` table, one row per (resource, principal). A recipient is the user or one of their
  **API users** (`api_users` table: secondary principals with their own KEK, granted access to a record by
  re-wrapping its DEK with `rewrapDekForRecipient`).
- **Session**: the `cryptKey` is cached in localStorage (`storeCryptKey` / `getStoredCryptKey`, 30 days; never in
  a cookie, which would reach the frontend server). When it is gone or expired the app signs out.
- **Recovery phrase** (optional, `utils/cryptography/recovery.ts`, backend `auth/recovery.rs`): 16 random bytes
  shown as 12 BIP39 words. `auth.recovery_keys` holds a hash of the auth key derived from it, the `cryptKey` sealed
  with it, and the phrase's key sealed with the `cryptKey`. `/forgot-password` exchanges it for a session
  (`/api/auth/recovery/open`) and then runs the normal password change. Every password change, `upgradeKdf`
  included, reseals it for the new `cryptKey`; `rotate-password` refuses a request without the new seals. Without the
  password and the phrase the data is lost; the server can open nothing.
- A password change revokes all earlier sessions. Other tabs of the same browser take over the new session from
  localStorage (`adoptStoredSession`). New passwords need `MIN_PASSWORD_LENGTH` characters (`utils/auth/password.ts`);
  only the browser can check that, the server never sees the password.

`encryptBlobWithPassword` / `decryptBlobWithPassword` in the same file are unrelated to account E2EE: plain
Web Crypto PBKDF2 + AES-GCM for password-protected export files.

### Frontend API layering

Three layers, each with its own interface, plus the offline wrapper — when adding a new resource type, all
four need updating:

1. `utils/api/backend-interface.ts` — `BackendInterface`: transport contract, only deals in `*Encrypted`
   payloads (e.g. `CalendarEventEncrypted`).
2. `utils/api/rust-backend-impl.ts` — `RustBackendImpl`: implements `BackendInterface` over HTTP + the
   `/ws` WebSocket, talking to the Rust backend. URLs are resolved at runtime from `/api/config`
   (`utils/api/init.ts`) rather than baked in at build time, so a container's `NEXT_PUBLIC_BACKEND_URL`
   can differ per deployment without a rebuild.
2b. `utils/api/offline-backend-impl.ts` — `OfflineBackendImpl`: also a `BackendInterface`, wrapping
   `RustBackendImpl` (wired up in `utils/api/init.ts`). See "Offline layer" below.
3. `utils/api/decrypted-backend-impl.ts` — `DecryptedBackendImpl`: wraps a `BackendInterface` and exposes
   `DecryptedBackendInterface`, encrypting requests / decrypting responses transparently. Feature code
   (services in `apps/frontend/services/*`, components) is written against the decrypted interface and
   should never see ciphertext.

`apps/frontend/services/*` (calendar, calendar-events, projects, tasks) sit above the decrypted backend and
hold feature-level logic (sorting, recurrence expansion, validation) — this is the layer components call
into, not the backend interfaces directly.

State: Zustand stores in `apps/frontend/stores/` hold local UI/session state (current calendar week,
highlighted event, settings, task-navigation); they are not the source of truth for persisted data, which
flows through the API layers above and is kept in sync via WebSocket push.

### Offline layer

`OfflineBackendImpl` sits between `DecryptedBackendImpl` and `RustBackendImpl`, so everything it keeps is
ciphertext. It uses `OfflineRecordStore` from `@e2ee-lib/offline-provider/records/web` (IndexedDB database
`plandera-offline`, one collection per backend table).

- **Reads** go to the server and are copied locally; when the server can't be reached they are answered
  from the copy, sorted the way the server sorts.
- **Writes** go straight to the server while it answers and nothing is queued. Otherwise they are applied
  to the local copy (an optimistic encrypted record, readable through the current principal's wrap from
  `wrapped_deks`) and queued. `sync()` replays the queue in order when the browser comes back online,
  every 30 s while changes wait, and at startup; then it pulls every collection again.
- **Ids are chosen on the client** (`generateRecordId`), sent as `id` in every create, so records made
  offline keep their id and can be referenced right away. The backend's create handlers accept an optional
  `id`: a replay of the same create returns the existing record, an id used by any other resource gets 409
  (`dek_support::ensure_resource_id_unused`).
- **Errors**: `isOfflineError` (no response, or 502/503/504) keeps a change queued; any other error means the
  server refused it, and it is dropped and counted in `lastRejected` (the navbar's `OfflineIndicator`
  toasts it).
- **Deletes** mirror the server's cascades locally (a project's sub-projects; its tasks are deleted when
  recursive or move to the inbox; an event's countdowns).
- `getStatus()` / `subscribeStatus()` (hook `hooks/useOfflineStatus.ts`) expose `isOnline`,
  `pendingChanges` and `syncVersion`; `app/page.tsx` reloads its data when `syncVersion` changes.
- The copy belongs to one account (meta key `owner`) and is cleared on sign-out, after one last sync.
- API users and data import/export stay online-only.

`public/sw.js` (registered in production by `components/app-bootstrap.tsx`) caches the app shell so the app
also opens offline; it never touches `/api/*` (except `/api/config`) or `/ws`.

### Installable app

`app/manifest.ts` plus the icons in `public/` (sources in `branding/README.md`). `stores/install-store.ts` keeps the
browser's install offer and tells how this browser installs (`useInstallWay`); the settings show the button or the
steps (`install-section.tsx`). Pages reach the screen's edges (`viewport-fit=cover`): use `safe-x` and
`env(safe-area-inset-bottom)` for anything fixed there. `lib/theme-colors.ts` has to match `--background`.

### Mobile app (`apps/mobile/`, React Native with Expo)

Calendar and to-dos for Android and iPhone, on the same account. It is its own pnpm project (the root
workspace excludes it) and builds in `nix develop .#mobile`; see `apps/mobile/README.md`. It imports the
web app's logic directly: `@/…` is `apps/frontend/…`. So code under `apps/frontend/{utils,services,stores}`
must also run without a browser: no `document` or `window` unless guarded, and no imports from
`components/`. After changing it, run `npx tsc --noEmit` and `npx vitest run` in `apps/mobile` too.

### Desktop app (`apps/desktop/`, Rust with iced)

Calendar and to-dos as a native app on the same account; a Cargo workspace of its own, see
`apps/desktop/README.md`. Build it with `nix build .#desktop`, work on it in `nix develop .#desktop`. It
cannot import the web app's code: `core/` repeats the encryption and the rules of `apps/frontend/utils`
(recurrence, reminders, quick entry, sub-tasks). Change both together, renew `core/tests/web-vectors.json`
and run `cargo test --workspace` there.

### Backend request flow

`apps/backend/src/main.rs` wires two router groups: public (`/api/auth/register`, `/api/auth/login`,
`/health`, `/ws`) and protected, where `middleware::auth::auth_middleware` validates the JWT and injects
`AuthUser` as an extractor for handlers. Handlers (`apps/backend/src/handlers/`) follow a consistent
CRUD-per-resource shape backed by SeaORM entities (`apps/backend/src/entities/`), scoping every query by
`user_id`. Migrations are plain SeaORM migration files under `apps/backend/src/migrator/`, numbered
sequentially, and run automatically at startup (`Migrator::up`) — a schema change means adding a new
migration file, not editing an old one.

### Real-time sync (WebSocket)

`apps/backend/src/websocket/mod.rs`: `WebSocketState` maps `user_id -> Vec<WebSocketConnection>` (multiple
tabs/devices per user), each connection identified by a `connection_id`. On connect, the client's first
message must carry the JWT for auth. After any mutating handler writes to the DB, it calls
`ws_state.broadcast_to_user(user_id, message, connection_id)`, passing its *own* connection_id as
`exclude_connection_id` so the origin tab doesn't get echoed its own update — the `X-Connection-Id`
request header (see `extract_connection_id` in handlers) is how the frontend tells the backend which
connection to exclude. Broadcast payloads carry `event_type` (`INSERT`/`UPDATE`/`DELETE`), `table`, and
the already-encrypted `data` — decryption happens client-side like any other fetched record.

## License

Custom license (see `LICENSE`): personal self-hosting only. Selling it, monetizing hosting, or embedding
it in proprietary projects is prohibited.

### Account pages and session handover

Accounts live only in this backend. The account and billing pages (plandera-webpage, plandera.com) use the
same zero-knowledge login against it, and Stripe runs there; it reports each user's plan to
`PUT /api/internal/entitlements/{user_id}` (bearer `INTERNAL_API_TOKEN`), and the app reads it from
`GET /api/account/entitlement`. Moving between the two sites signed in goes through a one-time handover
code (`POST /api/auth/handover`, `POST /api/auth/handover/redeem`, table `session_handovers`): the sender
seals the crypt key with a fresh AES-GCM key that only travels in the URL fragment
(`utils/auth/handover.ts`, mirrored in plandera-webpage `src/lib/handover.ts`), so no server can read it.

### Deleting an account and exporting

`DELETE /api/auth/account` deletes the account with all its data. The app's settings call it directly only when
no account pages are configured (self-hosting); otherwise they open plandera-webpage's
`/profile?section=delete-account`, whose `DELETE /api/account` ends the Stripe subscriptions first. The encrypted
export (`app/settings/api.ts`) holds the raw records and their wrapped DEKs, so it only opens with the same
account and password; format "1.0" files from before that held readable records and are still imported.

### Plans and read-only mode

With `REQUIRE_PLAN=true` (set only in the managed deployment's `k8s/*/backend.yaml`; unset locally and for
self-hosting) an account may create and change records during its trial (`PLAN_TRIAL_DAYS` after registration,
default 14; the webpage's `/admin` can override it, stored in the one-row `plan_settings` table through
`GET`/`PUT /api/internal/plan-settings`) and while it has an active plan. Otherwise `middleware/plan.rs` answers creates and updates of
records and API users with 402 ("Plan required"); reads, exports, deletes, password, settings and account
deletion keep working. `GET /api/account/entitlement` reports `access`, `planRequired` and `trialEndsAt`;
`components/plan-banner.tsx` shows the trial and read-only state.
The paid trial itself runs in Stripe: plandera-webpage's checkout starts new subscriptions with a free trial
(length on its `/admin`, card required, one per customer), and the backend sees it as status `trialing`, which
counts as an active plan. With that in use, the backend trial above is set to 0 on `/admin`; accounts that never
subscribed (entitlement status `none`) then see a "Start free trial" banner that opens the webpage's `/pricing`.
