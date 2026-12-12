-- Covering btree indexes for all 20 foreign keys flagged by Supabase Performance Advisor
-- (`0001_unindexed_foreign_keys`, odd/tasks/foreign-key-covering-indexes.md).
--
-- PostgreSQL does not automatically index referencing foreign-key columns. Adding full btree
-- indexes prevents sequential scans and broad table locks on parent-row checks (`ON DELETE
-- RESTRICT`) and actor/payment/customer joins across RBAC, audit, and financial tables.

-- 1. Private RBAC tables (5)
create index if not exists access_control_audit_log_actor_id_idx
  on private.access_control_audit_log (actor_id);

create index if not exists access_role_permissions_granted_by_idx
  on private.access_role_permissions (granted_by);

create index if not exists access_role_permissions_permission_code_idx
  on private.access_role_permissions (permission_code);

create index if not exists access_roles_created_by_idx
  on private.access_roles (created_by);

create index if not exists profile_access_roles_assigned_by_idx
  on private.profile_access_roles (assigned_by);

-- 2. Public cash-closure, allowance, and expense tables (8)
create index if not exists cash_allowance_requests_requested_by_idx
  on public.cash_allowance_requests (requested_by);

create index if not exists cash_allowance_requests_reviewed_by_idx
  on public.cash_allowance_requests (reviewed_by);

create index if not exists cash_closures_created_by_idx
  on public.cash_closures (created_by);

create index if not exists cash_closures_validated_by_idx
  on public.cash_closures (validated_by);

create index if not exists cash_expenses_requested_by_idx
  on public.cash_expenses (requested_by);

create index if not exists cash_expenses_reviewed_by_idx
  on public.cash_expenses (reviewed_by);

create index if not exists cash_movements_created_by_idx
  on public.cash_movements (created_by);

create index if not exists cash_movements_customer_id_idx
  on public.cash_movements (customer_id);

-- 3. Public correction-request, customer, loan, installment, and payment tables (7)
create index if not exists correction_requests_handled_by_idx
  on public.correction_requests (handled_by);

create index if not exists correction_requests_payment_id_idx
  on public.correction_requests (payment_id);

create index if not exists customers_created_by_idx
  on public.customers (created_by);

create index if not exists installments_superseded_by_idx
  on public.installments (superseded_by);

create index if not exists loans_created_by_idx
  on public.loans (created_by);

create index if not exists payments_created_by_idx
  on public.payments (created_by);

create index if not exists payments_voided_by_idx
  on public.payments (voided_by);
