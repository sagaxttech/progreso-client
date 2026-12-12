# Collector 4G visibility resilience and tab-focus burst reduction

Objective: prevent transient 4G/5xx/timeout errors during tab switches (`visibilitychange`) from logging collectors out with a false off-hours message, and eliminate duplicate/redundant RPC bursts on tab focus while preserving strict fail-closed security on bootstrap, closing time, and authoritative revocations.
Branch: `ray`. Delivery: `ask-on-risk` (~220 forecasted authored changed lines; Risk item 2: authentication and collector access-window enforcement).
Checks: `pnpm test:ci`, `pnpm build`, `pnpm e2e`.

## Specs

- **S1 — Survive transient 4G/server hiccups during an already-verified open collector window without false off-hours logout.**
  - User selection verbatim: *"1. Bug 4G en AuthService (falso 'fuera de horario' + ráfaga al volver de WhatsApp)"*.
  - `SupabaseAuthRepository.currentAccessStatus()`, `currentUser()`, and `fetchProfile()` must classify transport/network failures (`TypeError` fetch errors, `AuthRetryableFetchError`, HTTP `5xx`, PostgreSQL `57014` statement timeout, connection codes `08*`/`57P*`/`53300`) as `NETWORK` or `SUPABASE_CONNECTION`, distinct from authoritative denials (`AUTH_UNAUTHORIZED`, `SUPABASE_RLS`, `401`, `403`, `42501`, `PGRST116`).
  - When an authenticated collector already holds a server-verified open window in the current session and `Date.now()` is strictly before the server-reported `closesAt` deadline, a `NETWORK` or `SUPABASE_CONNECTION` failure in `checkCollectorAccess()` must keep the session active, keep `collectorAccessClosed()` `false`, keep the closing timer armed for `closesAt`, and NOT navigate to `/login`.
  - Similarly, a `NETWORK` or `SUPABASE_CONNECTION` failure during a same-user `reconcileUser()` revalidation (before `closesAt` for collectors) must retain the already server-verified `Profile` in memory rather than wiping `currentUser` to `null`.
- **S2 — Preserve strict fail-closed security on cold bootstrap, closing boundary, and authoritative denials.**
  - Cold bootstrap (`initialize()` / `login()` before any server-verified profile or open access window exists) must still fail closed on ANY error, including `NETWORK` / `SUPABASE_CONNECTION`.
  - Once `Date.now()` reaches or passes the last server-verified `closesAt` boundary, `checkCollectorAccess()` must fail closed even when offline (`NETWORK` / `SUPABASE_CONNECTION`), set `collectorAccessClosed` to `true`, clear the session, and redirect to `/login?accessClosed=1`.
  - Authoritative server denials (`status.allowed === false` -> `/login?accessClosed=1`; `AUTH_UNAUTHORIZED` / `SUPABASE_RLS` / `active === false` / `null` user -> `/login` WITHOUT `?accessClosed=1`) must immediately clear the session and redirect without displaying a false off-hours message when the failure was not due to access hours.
- **S3 — Reduce the 5-request tab-focus burst (`visibilitychange`) without losing freshness.**
  - `AuthService.refreshWhenVisible` must reuse the `ensureCurrentAccess()` cache window while `Date.now()` is before `closesAt`, forcing an immediate check (`ensureCurrentAccess(true)`) only when `closesAt` is reached or no window has been verified yet.
  - `CorrectionRequestsStore` must deduplicate concurrent `reconcileNotifications()` calls and skip `Topbar` `visibilitychange` polling when the Realtime channel is actively `SUBSCRIBED` (`realtimeConnected() === true`) and notifications were reconciled within the last 30 seconds.
  - `AccessControlService.reload()` must share an already in-flight load for the same administrator instead of aborting and re-issuing `current_access_context` when `visibilitychange` and `profileVerified$` fire together.

## Tasks

| ID | Specs | Route | Status | Evidence |
|---|---|---|---|---|
| T1 | S1–S3 | inline | done | Created `odd/tasks/collector-visibility-resilience.md` and mirrored to Engram `odd/collector-visibility-resilience/tasks`. |
| T2 | S1–S3 | inline | done | RED: 7 assertion failures across `supabase-auth.repository.spec.ts` (3), `auth.service.spec.ts` (4), `access-control.service.spec.ts` (1), plus `TS2339` on `reconcileNotificationsOnVisibility`. GREEN: 6 focused spec files (`71/71`), plus 3 blocker regression tests (`B1–B3`) observed RED then GREEN (`12/12` in `correction-requests.store.spec.ts`, `21/21` in `auth.service.spec.ts`, `17/17` in `access-control.service.spec.ts`). Risk: item 2 (security: auth/session/collector hours). |
| T3 | S1–S3 | inline + independent verifier | done | Updated `AGENTS.md`. Independent verifier (`rubber-duck`, Risk item 2) passed `S1` (0 auth bypasses, cold boot and offline closing enforced) and surfaced edge cases `B1–B3`; fixed in 2 scoped correction passes and re-verified `PASS` on `B1`, `B2`, `B3` (`S1–S3` all PASS). Parent spot-check: `pnpm test:ci` `64/64` files (`587/587` tests), `pnpm build` exit 0, `pnpm e2e` `61/61`. Worktree left unstaged on `ray` for user-owned commit. |

## Log

- **L1 — 2026-12-12 (user):** Selected *"1. Bug 4G en AuthService (falso 'fuera de horario' + ráfaga al volver de WhatsApp)"* after reviewing the production blind-spots report (*"Si empieza por el ODD primero ya sabes engram , gentle ai para que puedas usar eso y ademas ya que estamsos aqui tambien dame otro reporte de que mas podriamos mejorar tecnicamente ahora ????"*).
- **L2 — 2026-12-12 (code & PROD evidence):**
  - `AuthService.refreshWhenVisible` (`src/app/modules/auth/auth.service.ts:53-59`) called `ensureCurrentAccess(true)` and unconditionally navigated to `/login?accessClosed=1` whenever `!allowed`; `checkCollectorAccess()` (`lines 170-177`) called `clearSession()` on any `catch`, and `SupabaseAuthRepository.currentAccessStatus()` (`src/app/core/adapters/supabase-auth.repository.ts:73-83`) wrapped every RPC error as `AUTH_UNAUTHORIZED`.
  - `SupabaseAuthRepository.currentUser()` (`lines 49-55`) ignored `error` from `supabase.auth.getUser()`, returning `null` on offline `AuthRetryableFetchError` and causing `reconcileUser()` to wipe `currentUser` on transient 4G drops during `SIGNED_IN` tab-focus events.
  - PROD `edge_logs` (21h window) showed 303–355 calls each to `auth/v1/user`, `profiles`, `current_access_status`, `list_my_correction_requests`, and `count_my_unread_correction_requests` with 4.06s spikes caused by simultaneous `visibilitychange` handlers across `supabase-js`, `AuthService`, `Topbar`, and `AccessControlService`.
- **L3 — 2026-12-12 (independent verification & B1–B3 closure):**
  - First verifier pass confirmed zero authentication bypasses and reported: `B1` (`AUTH_UNAUTHORIZED` at/after `closesAt` received `?accessClosed=1`), `B2` (2s post-visibility suppression in `AccessControlService` skipped a subsequent `profileVerified$` revocation), and `B3` (Realtime reconnect during an older in-flight notification poll shared the stale snapshot).
  - User approved *"Fix all issues"*. Fixed `B1` (apply deadline closure inference only when `isTransientError(error)`), `B2` (rely on Angular `resource()` native in-flight request sharing without post-completion suppression), and `B3` (invalidation epoch + queued fresh pass across both initial-sync and post-init reconnects/changes). Scoped verifier rechecks passed `B1`, `B2`, and `B3`; parent re-ran `pnpm test:ci` (`587/587`), `pnpm build` (exit 0), and `pnpm e2e` (`61/61`).
