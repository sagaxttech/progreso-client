# Covering btree indexes for all 20 unindexed foreign keys

Priority: LOW (`BAJO`)
Objective: add covering btree indexes for all 20 unindexed foreign keys flagged by Supabase Performance Advisor (`0001_unindexed_foreign_keys`) across `private` and `public` schemas so parent-row checks, joins, and audit/user lookups scale without sequential table scans.
Branch: `ray`. Delivery: `ask-on-risk` (~95 forecasted authored changed lines; Risk item 1: additive database DDL migration).
Checks: pgTAP SQL verification via isolated PGlite 0.3.16 harness (`foreign_key_indexes_test.sql` + existing SQL test suite).

## Problem and Why Solve It

PostgreSQL automatically indexes primary keys and unique constraints, but **never** automatically indexes referencing foreign-key columns. Supabase Performance Advisor (`lint=0001_unindexed_foreign_keys`) currently reports 20 foreign keys without a covering index in PROD (`5` in `private.*` RBAC tables and `15` in `public.*` operational/audit columns such as `created_by`, `requested_by`, `reviewed_by`, `validated_by`, `voided_by`, `handled_by`, `superseded_by`, `customer_id`, and `payment_id`). While harmless at `22 MB` today, any `ON DELETE RESTRICT` check on `profiles`/`payments`/`customers` or actor-filtered audit join performs a full sequential scan and holds broader locks as history grows.

## Specs

- **S1 — Index all 20 advisor-flagged foreign key columns.**
  - User verbatim: *"**6** | **BAJO** | **20 claves foráneas de auditoría sin índice secundario** (`created_by`, `reviewed_by`, `voided_by`) | ❌ **PENDIENTE** *(no pesa hoy con `22 MB`)* | Una migración aditiva con `CREATE INDEX` cuando quieras limpiar el advisor de rendimiento."*
  - Create non-partial (`indpred IS NULL`) btree indexes with `CREATE INDEX IF NOT EXISTS` following the `<table_name>_<column_name>_idx` convention on all 20 constraints:
    1. `private.access_control_audit_log (actor_id)` -> `access_control_audit_log_actor_id_idx`
    2. `private.access_role_permissions (granted_by)` -> `access_role_permissions_granted_by_idx`
    3. `private.access_role_permissions (permission_code)` -> `access_role_permissions_permission_code_idx`
    4. `private.access_roles (created_by)` -> `access_roles_created_by_idx`
    5. `private.profile_access_roles (assigned_by)` -> `profile_access_roles_assigned_by_idx`
    6. `public.cash_allowance_requests (requested_by)` -> `cash_allowance_requests_requested_by_idx`
    7. `public.cash_allowance_requests (reviewed_by)` -> `cash_allowance_requests_reviewed_by_idx`
    8. `public.cash_closures (created_by)` -> `cash_closures_created_by_idx`
    9. `public.cash_closures (validated_by)` -> `cash_closures_validated_by_idx`
    10. `public.cash_expenses (requested_by)` -> `cash_expenses_requested_by_idx`
    11. `public.cash_expenses (reviewed_by)` -> `cash_expenses_reviewed_by_idx`
    12. `public.cash_movements (created_by)` -> `cash_movements_created_by_idx`
    13. `public.cash_movements (customer_id)` -> `cash_movements_customer_id_idx`
    14. `public.correction_requests (handled_by)` -> `correction_requests_handled_by_idx`
    15. `public.correction_requests (payment_id)` -> `correction_requests_payment_id_idx`
    16. `public.customers (created_by)` -> `customers_created_by_idx`
    17. `public.installments (superseded_by)` -> `installments_superseded_by_idx`
    18. `public.loans (created_by)` -> `loans_created_by_idx`
    19. `public.payments (created_by)` -> `payments_created_by_idx`
    20. `public.payments (voided_by)` -> `payments_voided_by_idx`
- **S2 — Automated pgTAP guard against future unindexed foreign keys.**
  - Add `supabase/tests/foreign_key_indexes_test.sql` asserting that every foreign key constraint (`contype = 'f'`) in `public` and `private` schemas has a valid covering index whose leading columns match `c.conkey` (matching Supabase's `0001_unindexed_foreign_keys` check, so any future migration that forgets an FK index fails CI immediately).

## Tasks

| ID | Specs | Route | Status | Evidence |
|---|---|---|---|---|
| T1 | S1, S2 | inline | done | Created `odd/tasks/foreign-key-covering-indexes.md` and mirrored to Engram `odd/foreign-key-covering-indexes/tasks`. |
| T2 | S1, S2 | inline + independent verifier | done | RED: `foreign_key_indexes_test.sql` failed `3/3` reporting all 20 exact unindexed FKs (`have: 0, want: 20`). GREEN: `20261212210847_foreign_key_covering_indexes.sql` + `41/41` pgTAP suites passed (`foreign_key_indexes_test.sql` `3/3`); independent verifier (`rubber-duck`) confirmed `S1–S2` PASS with all 20 non-partial btree indexes valid. Risk: item 1 (DDL migration). |

## Log

- **L1 — 2026-12-12 (user):** *"**6** | **BAJO** | **20 claves foráneas de auditoría sin índice secundario** (`created_by`, `reviewed_by`, `voided_by`) | ❌ **PENDIENTE** *(no pesa hoy con `22 MB`)* | Una migración aditiva con `CREATE INDEX` cuando quieras limpiar el advisor de rendimiento. entonces haz estos cambios ya sabes SU odd para cada uno si es necesario con el problema y la especificacion de por que solucinarlo y prioridad"*
- **L2 — 2026-12-12 (live PROD verification):** Cross-checked `supabase-prod-get_advisors(type: 'performance')` against `pg_constraint` in PROD (`ejjcfvxlmwrdukthjxbd`): confirmed all 20 exact constraint names and single-column FK definitions (`5` in `private`, `15` in `public`; the other 5 self/movement FKs already carry partial unique indexes accepted by `0001_unindexed_foreign_keys`).
- **L3 — 2026-12-12 (closure & independent verification):** Observed RED (`20` unindexed FKs) then GREEN (`0` unindexed FKs, `20/20` valid non-partial btree indexes) in PGlite 0.3.16 PostgreSQL 17.5 across all `41/41` pgTAP files, and independent verifier confirmed `S1–S2` PASS with 0 blockers. CI `database` job runs `supabase db lint --local --level error` and real Postgres pgTAP on PR. Worktree left unstaged on `ray` for user-owned commit.
