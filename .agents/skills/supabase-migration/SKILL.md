---
name: supabase-migration
description: "Trigger: Supabase migration, Postgres schema change, RPC, RLS policy, trigger, pgTAP. Apply Progreso's database-change workflow."
license: Apache-2.0
metadata:
  author: solutiontec20
  version: "1.0"
---

## Activation Contract

Use before creating or changing a Supabase migration, database function, RLS policy, trigger, or pgTAP test in this repository.

## Hard Rules

- Read `AGENTS.md`, the relevant current migration/function and business rules in `REQUERIMIENTO.md` before editing.
- Never edit an applied migration. Add a timestamped migration; keep fixes additive and preserve existing data and audit history.
- Keep authorization checks first in protected RPC bodies. When redefining a protected RPC, copy its current permission check and preserve its signature/grants deliberately.
- Never use MCP `apply_migration` or make production schema changes. Use versioned files and the authorized local/DEV workflow.
- Preserve transactionality, audit reason/actor, idempotency, ledger-day immutability, original-day reversals, and collector data isolation where relevant.

## Decision Gates

| Change | Required action |
| --- | --- |
| Business behavior unclear | Stop and ask; do not invent rules. |
| Existing behavior or shared RPC touched | Add regression coverage and compare unaffected behavior. |
| Schema or RPC behavior changed | Add/update focused pgTAP tests before implementation when a deterministic test is available. |

## Execution Steps

1. Load `.agents/skills/supabase/SKILL.md` and `.agents/skills/supabase-postgres-best-practices/SKILL.md`.
2. Inspect the latest function definition, grants, policies, dependencies, and applicable tests.
3. Write the focused failing pgTAP test, then the additive migration; regenerate database types when the schema changes.
4. Run `pnpm supabase db lint --local --level error` and `pnpm supabase test db`; report unavailable infrastructure honestly.
5. Review the diff for preserved authorization, auditability, data integrity, and unrelated behavior.

## Output Contract

Report migration and test files, observed checks, known gaps, and `Risk: item N (reason)` or `Risk: none`. Never claim an unrun test passed.

## References

- `AGENTS.md`
- `REQUERIMIENTO.md`
- `supabase/migrations/`
- `supabase/tests/`
