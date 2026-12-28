# Renewed loans in the cash closure

Priority: HIGH (`ALTO`): the office could not reconcile its sheet with the cash closure, and editing a renewal could inflate a closure.
Objective: the cash closure explains every renewal like the office's sheet (capital lent, previous balance paid with the renewal, cash handed over) without changing the expected cash, and editing a renewal keeps the balance it carried.
Branch: `felix`. Delivery: `ask-on-risk` (additive migration that redefines `collector_cash_day_breakdown` and `admin_update_loan`; every slice was approved by the user before editing).
Checks: pgTAP in the PGlite harness (`cash_closure_renewal_breakdown_test.sql`, `admin_void_loan_test.sql`, all 43 files), `pnpm test:ci`, `pnpm build`, Playwright `e2e/admin/cash-closure-responsive.spec.ts`, `e2e/responsive/collector-responsive.spec.ts` and `e2e/responsive/routes-responsive.spec.ts` (`--workers=1`). The CI `database` job (real Postgres) is the authority: Docker is not used locally.

## Problem and Why Solve It

1. **The sheet and the closure disagreed on renewal days.** On 2026-12-26 the office's sheet listed S/ 1,800 of loans for Jhoan and his closure S/ 1,519. Merly's renewal had a capital of S/ 400: S/ 281 was the balance of her previous loan, carried into the new principal by `renew_loan`, and only S/ 119 left the box. The closure was right, but nothing on screen explained the S/ 281.
2. **The office wants renewals in its outflows.** Its sheet books the renewal's whole capital as lent and the carried balance as collected: the client paid the old loan with the new one.
3. **`admin_update_loan` treated a renewal as all cash.** Every edit wrote `disbursed_amount = principal`, and a principal change wrote that principal into the disbursement movement, which inflated the closure by the carried balance. `resolve_edit_loan_request` calls it, so collector requests had the same bug.
4. **Amounts spilled out of their cells.** The new e2e test, with a wide font and five-digit amounts, found amounts overflowing the admin breakdown and the "Cierre del día" card between 320 and 1440 px.

## Options Considered (presentation)

| Option | What the closure shows | Pros | Cons |
|---|---|---|---|
| Net (before) | Loans = cash handed over; renewals only in the day's loans list | Matches the route's "Cobrado" and Analíticas | Does not match the sheet; the office keeps asking where the capital went |
| **Gross (chosen)** | "Saldo anterior pagado con renovación" as collected, loans at capital with the cash part below, "Total cobranza" including the renewal | Matches the sheet; expected cash unchanged; frontend only | On renewal days "Total cobranza" is higher than the route's "Cobrado" and Analíticas |
| Change the data | A payment for the carried balance and an outflow for the whole capital | Every screen would agree | Alters the payment history, the route, Analíticas, the old loan's status and the ledger guards; needs a PROD data migration |

## Specs

- **S1 — Breakdown and day loans (SQL).** `collector_cash_day_breakdown.renewed_balance_amount` (new last column, existing columns unchanged) = Σ max(principal − disbursement movement, 0) over the day's renewals, without the renewals voided the same day. New view `collector_cash_day_loans` (`security_invoker`, `select` for `authenticated`): one row per disbursement with new/renewal, capital, carried balance, cash, voided the same day and loan status.
- **S2 — `admin_update_loan` keeps the carried balance.** carried = old principal − disbursement movement (the whole old principal when a renewal has no movement), cash = new principal − carried. It rejects a principal at or below the carried balance and a principal change on a renewal without movement. The permission line and the start-date checks are unchanged.
- **S3 — "Préstamos del día" card (back office).** Lists the day's loans with type, capital, carried balance and cash. A loan voided the same day is listed but left out of the totals.
- **S4 — Gross presentation (both closures).** `summarizeCashDay().totalCollected` = cash + digital + renewed balance, and `loanCapital` = net cash loans + renewed balance. `expectedCash` does not change, and `calculateTotalCollected` stays payments only.
- **S5 — Admin layout.** The breakdown and "Cierre del día" cards are containers: label and amount side by side below `36ch`, 2 columns from `36ch` and 4 from `72ch` (amount breakpoints in `ch`, see AGENTS.md).

## Consequences and Limits

- Expected cash, the ledger and the payment history do not change.
- On a renewal day the closure's "Total cobranza" exceeds the route's "Cobrado" and Analíticas' collections by the carried balance. PROD on 2026-12-27 (read-only): 108 renewals, all with one disbursement movement; 3 carried a balance and 2 of them are not voided (S/ 326 in total, the last one on 2026-12-26).
- A renewal that hands over no cash has no movement, so it is neither listed nor counted at capital. PROD has none.
- The "Anulados" sub-line under loans shows cash: for a renewal voided the same day it shows the cash part, not the capital. Fixing it needs another view column, and the case is rare.
- Both views are `security_invoker`. Under a collector's RLS, a loan of a customer later moved to another portfolio shows no name and no carried balance. Cash figures are unaffected, and only back office loads the list.
- Open question for the client: if commissions are paid on collections, should the carried balance count?

## Rollback

- Frontend: revert the commit. The old screens ignore the new view column.
- Database, in a new migration (never edit this one): drop `collector_cash_day_loans`; drop `collector_cash_day_breakdown` and re-create it from `20261211032139_cash_void_original_day.sql` with its grant (`create or replace` cannot remove a column); re-create `admin_update_loan` with `disbursed_amount` and the movement amount set to `p_principal`.

## Tasks

| ID | Specs | Status | Evidence |
|---|---|---|---|
| T1 | S1, S2 | done | `20261227230101_cash_closure_renewal_breakdown.sql`; `cash_closure_renewal_breakdown_test.sql` 17/17; `admin_void_loan_test.sql` now expects an edited renewal to keep `disbursed_amount` at the cash it delivered (140, and 0 for a refinancing without movement), then writes the old value (the whole principal) back as a fixture and checks that the preview and the void still return the ledger's cash (56 ok); PGlite 43/43 files. |
| T2 | S3 | done | Model, adapter (+ spec), store specs and the "Préstamos del día" card. |
| T3 | S4 | done | `cash-closure-calculations.spec.ts` checks the gross identity; both templates; `pnpm test:ci` 639/639. |
| T4 | S5 | done | `e2e/admin/cash-closure-responsive.spec.ts`: no amount leaves its cell at any width from 320 to 1440 px (4 px steps, wide font), 1 passed; the collector and routes responsive specs still pass, 19 passed. User manual (version 0.14) and UAT cases UAT-COB-01 and UAT-REN-01 updated. |

## Log

- **L1 — 2026-12-27 (user):** *"ahora la oficina me dice que el cobrador Jhoan su fue 1800 en préstamos por lo de la renovación de merly pero no figuraba como prestamo, eso a qué se debe?"*
- **L2 — 2026-12-27 (user):** *"pero o sea oficina me dije que quieren ver ese prestamo renovado en sus egresos, no sé si me dejo explicar, cómo lo haríamos ahí?"*
- **L3 — 2026-12-27:** the user approved S1–S3, then S5 after the e2e found amounts outside their cells.
- **L4 — 2026-12-27 (user):** gross presentation approved after the difference with the route and Analíticas was explained: *"dale, entonces que sea así"*.
- **L5 — 2026-12-27:** the Financial Change Reviewer found no runtime issue. With S2, `admin_void_loan_test.sql` no longer told the ledger from `disbursed_amount` (both held the cash), so the test now restores the old value before the preview and the void. PROD (read-only): only 1 of the 108 renewals had its principal edited under the old code, and it is voided, so no row needs a repair.
