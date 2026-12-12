# Idempotency (`p_operation_id`) for cash expenses and allowance requests

Priority: MEDIUM (`MEDIO`)
Objective: guarantee that retrying a cash expense (`request_cash_expense`) or a collector allowance request (`request_cash_allowance`) after a double tap or lost 4G response never creates duplicate rows or false duplicate errors, matching the `register_payment` idempotency contract.
Branch: `ray`. Delivery: `ask-on-risk` (~280 forecasted authored changed lines; Risk items 1 and 4: additive schema/RPC migration and concurrency serialization).
Checks: pgTAP SQL tests via isolated PGlite 0.3.16 harness (`cash_operation_idempotency_test.sql`, `cash_allowance_requests_test.sql`, `cash_closure_operations_test.sql`, `access_permissions_enforcement_test.sql`, `schema_test.sql`), `pnpm test:ci`, `pnpm build`, and `pnpm e2e`.

## Problem and Why Solve It

1. **Duplicate operating expenses on 4G retries**: Collectors operate on mobile 4G networks. If `POST /rest/v1/rpc/request_cash_expense` commits in PostgreSQL but the HTTP response drops before reaching the phone, tapping "Guardar" again currently inserts a second `pending` row in `public.cash_expenses`. If an admin approves both, expected cash is under-reported.
2. **Broken retry UX and post-review duplication on allowance requests**: `public.cash_allowance_requests` enforces one `pending` row per collector/day (`cash_allowance_requests_pending_unique_idx`). If the first HTTP response is lost, a retry currently fails with `23505` (*"Ya tenés una solicitud de viático pendiente para hoy"*), confusing the collector; worse, if a reviewer already approved or rejected the first request in the meantime, a retry creates a brand-new second allowance request.
3. **Concurrency gap when `cash_closures` row does not exist yet**: Both RPCs lock `public.cash_closures FOR UPDATE`, which locks zero rows before a closure record exists for that day. Transaction-scoped advisory locks keyed by `p_operation_id` serialize concurrent identical retries even when `cash_closures` has no row yet.

## Specs

- **S1 — Additive `operation_id` columns and unique partial indexes.**
  - User verbatim: *"**5** | **MEDIO** | **Idempotencia (`p_operation_id`) en gastos y viáticos** (`cash_expenses` y `cash_allowance_requests`) | ❌ **PENDIENTE** | Migración SQL aditiva + enviar clave desde ambos diálogos como en `payment-idempotency.md`."*
  - Add `operation_id uuid` to `public.cash_expenses` and `public.cash_allowance_requests`, with partial unique indexes `cash_expenses_operation_id_unique_idx` and `cash_allowance_requests_operation_id_unique_idx` (`where operation_id is not null`).
- **S2 — Idempotent `request_cash_expense` and `request_cash_allowance` RPCs without PostgREST overload ambiguity.**
  - Drop the previous 5-arg `public.request_cash_expense(date, public.cash_expense_category, numeric, text, uuid)` and 3-arg `public.request_cash_allowance(date, numeric, text)` signatures before creating the new functions with trailing `p_operation_id uuid default null`.
  - Preserve exact `SECURITY DEFINER`, `SET search_path = ''`, auth/operational-profile/role checks, validation checks, return columns, and `{postgres, authenticated}` execution privileges (`REVOKE ALL` from `PUBLIC`, `anon`, `service_role`; `GRANT EXECUTE` to `authenticated`).
  - When `p_operation_id is not null`:
    - Acquire `pg_advisory_xact_lock(hashtextextended('cash_expense:' || p_operation_id::text, 0))` (or `'cash_allowance:' || ...`) after input/role validation and before checking validated closure / inserting, serializing concurrent retries even when no `cash_closures` row exists.
    - For `request_cash_expense`: if a row with `operation_id = p_operation_id` exists, verify `requested_by = v_actor`, `collector_id = v_collector_id`, `business_date = p_business_date`, `category = p_category`, and `amount = p_amount::numeric(12,2)` (description is not compared). If any differs, raise SQLSTATE `22023` with message `'Operation id was already used for a different expense'`. Otherwise return the existing row with its current `status`.
    - For `request_cash_allowance`: if a row with `operation_id = p_operation_id` exists, verify `requested_by = v_actor`, `collector_id = v_actor`, `business_date = p_business_date`, and `amount = p_amount::numeric(12,2)` (notes are not compared). If any differs, raise SQLSTATE `22023` with message `'Operation id was already used for a different allowance request'`. Otherwise return the existing row with its current `status` and `created_at` (even if already approved/rejected or if the cash closure was validated afterward).
  - When `p_operation_id is null`, behavior remains identical to baseline.
- **S3 — Frontend dialog lifecycle (`newOperationId()`) and error translation.**
  - Add optional `operationId?: string` to `RequestCashExpenseInput` and `RequestCashAllowanceInput`, forward `p_operation_id: input.operationId` in `SupabaseCashClosureRepository`, translate both reuse errors to clear Spanish `VALIDATION` messages, and update `src/app/core/supabase/database.types.ts`.
  - In `CollectorCashClosure` (`src/app/modules/collector/cash-closure/cash-closure.ts`), generate a fresh `operationId` with `newOperationId()` whenever `openExpenseDialog()` or `openAllowanceDialog()` opens, reuse that same ID on retries while the dialog remains open, and rotate it after a successful submission.
- **S4 — SQL and Angular test coverage + documentation.**
  - Update `supabase/tests/cash_allowance_requests_test.sql` for the 4-argument `request_cash_allowance` signature, add `supabase/tests/cash_operation_idempotency_test.sql` covering replay, changed-parameter rejection, cross-user rejection, post-review replay, `null` compatibility, single-overload check, and `anon`/`service_role` privilege denial, add Vitest specs for adapter + `CollectorCashClosure` dialog key lifecycle, and update `AGENTS.md`.

## Tasks

| ID | Specs | Route | Status | Evidence |
|---|---|---|---|---|
| T1 | S1–S4 | inline | done | Created `odd/tasks/cash-expense-allowance-idempotency.md` and mirrored to Engram `odd/cash-expense-allowance-idempotency/tasks`. |
| T2 | S1, S2, S4 | inline | done | RED: `cash_operation_idempotency_test.sql` and `cash_allowance_requests_test.sql` failed with missing 6-arg/4-arg signatures. GREEN: `20261212210841_cash_expense_allowance_idempotency.sql` + all `41/41` pgTAP suites passed in PGlite 0.3.16 (`20/20` in `cash_operation_idempotency_test.sql`, `27/27` in `cash_allowance_requests_test.sql`). Risk: items 1 and 4. |
| T3 | S3, S4 | inline + independent verifier | done | RED: `TS2353`/`TS2339` on missing `operationId`. GREEN: `31/31` focused tests across `supabase-cash-closure.repository.spec.ts`, `cash-closure.spec.ts`, and `collector-cash-closure.store.spec.ts`; full `pnpm test:ci` `65/65` (`590/590`), `pnpm build` exit 0, `pnpm e2e` `61/61`; independent verifier (`rubber-duck`) confirmed `S1–S4` PASS with 0 blockers (7 rejected-reuse hash invariants across 21 tables, post-approval & post-validation replays, privilege checks). |

## Log

- **L1 — 2026-12-12 (user):** *"**5** | **MEDIO** | **Idempotencia (`p_operation_id`) en gastos y viáticos** (`cash_expenses` y `cash_allowance_requests`) | ❌ **PENDIENTE** | Migración SQL aditiva + enviar clave desde ambos diálogos como en `payment-idempotency.md`. ... entonces haz estos cambios ya sabes SU odd para cada uno si es necesario con el problema y la especificacion de por que solucinarlo y prioridad"*
- **L2 — 2026-12-12 (live PROD & code verification):** Verified live `pg_get_functiondef` and `proacl` (`{postgres=X/postgres,authenticated=X/postgres}`) for `public.request_cash_expense` and `public.request_cash_allowance` in PROD (`ejjcfvxlmwrdukthjxbd`). Confirmed `AdminCashClosure` only reviews requests while `CollectorCashClosure` hosts both creation dialogs (`openExpenseDialog` and `openAllowanceDialog`).
- **L3 — 2026-12-12 (closure & independent verification):** Verified `41/41` pgTAP files in PGlite 0.3.16 (PostgreSQL 17.5), `590/590` Vitest unit tests, `pnpm build` exit 0, `pnpm e2e` `61/61`, and independent verifier (`S1–S4` PASS, 0 blockers). CI `database` job (`supabase db lint --local --level error` + real Postgres `supabase test db`) runs on PR because Docker is not installed locally. Worktree left unstaged on `ray` for user-owned commit.
