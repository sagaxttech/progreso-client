# Cash expense realtime visibility and notifications

Branch: `ray` | Delivery: `ask-on-risk` | Test runner: Vitest via `pnpm test:ci`, database via `pnpm supabase test db`.
Objective: show collector expense requests in the admin cash-closure view and notification badge without manual navigation or refresh.

## Specs

### S1 — Live admin cash-closure updates

The user reports: "tengo que actualizar el modulo o la pagina o ir a otro modulo y luego volver para que me salga la solicitud".
When a collector submits an expense request for the currently selected business date, the admin cash-closure view refreshes from persisted data when the Realtime event arrives. No manual page/module refresh is required. Existing business-date selection, RLS policies, expense review behavior, and cash calculations remain unchanged.
Checks: focused cash-closure store and repository tests; local database publication-membership test; build.

### S2 — Bell badge and toast

The user reports: "en la campanita no figura la notificacion".
The bell count includes pending cash-expense requests, and an incoming pending expense request displays a toast. The user selected `badge_toast`; the existing notification list remains unchanged.
Checks: focused topbar and notification-store tests; test that collectors do not receive admin expense notifications.

### S3 — Realtime access boundary

Add `public.cash_expenses` to `supabase_realtime` using an additive migration and preserve the existing RLS policies. Expense notifications are available only in the admin experience; no expense details are added to the bell list.
Checks: pgTAP assertion for publication membership; existing cash-closure database tests; `pnpm supabase db lint --local --level error`.

## Tasks

- T1 — S1-S3; inline; in progress; commit pending. Implement the authenticated expense-change subscription, reconcile the admin cash-closure state and pending badge count, show the requested toast, and add focused regression tests plus the publication migration. Risk: item 2 (Realtime access to financial data) and item 4 (asynchronous event/reconciliation ordering).

## Log

- L1 (2026-12-28): Tenemos un problema aqui en real time por ejemplo [Pasted Image](file:///c%3A/Users/raydb/AppData/Roaming/Code/User/workspaceStorage/vscode-chat-images/image-1798517457205.png) cuando el cobrador envia su cierre de caja por ejemplo en mis gastos envia la solicitud , en el panel del admin [Pasted Image 2](file:///c%3A/Users/raydb/AppData/Roaming/Code/User/workspaceStorage/vscode-chat-images/image-1798517498858.png) tengo que actualizar el modulo o la pagina o ir a otro modulo y luego volver para que me salga la solicitud y ademas en la campanita no figura la notificacion necesito que me ayudes soluconando ese caso ya sabes como trabajamos mediante ODD y como venimos trabajando con engram y gentle ai
- L2 (2026-12-29): User selected `badge_toast`.
- L3 (2026-12-29): `REQUERIMIENTO.md` is referenced by AGENTS.md but no matching file exists in this workspace. The change is limited to Realtime publication membership and notification refresh; it does not alter financial rules or RLS policies.
- L4 (2026-12-29): TDD RED/GREEN observed: the new store test initially failed because the repository API/store did not exist, and the collector-notification regression test failed until the topbar stopped initializing expense notifications for collectors. Final focused checks passed: 4 test files, 48 tests; full `pnpm test:ci` passed 70 files / 626 tests; `pnpm build` passed with existing bundle-budget/CommonJS warnings. Prettier passed for all touched files except `topbar.ts`, whose pre-existing formatting was preserved to avoid unrelated churn. Supabase DB lint and pgTAP could not connect to local PostgreSQL at `127.0.0.1:54322` (`ECONNREFUSED`); `pnpm supabase db start` failed with `failed to inspect service`. Independent high-risk review remains pending.
