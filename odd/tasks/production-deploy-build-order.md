# Safe build-before-migration order and custom-domain smoke in production deploy

Priority: HIGH (`ALTO`)
Objective: prevent broken frontend builds from leaving production database migrations half-deployed against stale UI assets, and run the post-deploy Playwright smoke test against the real production custom domain (`https://progreso.site`).
Branch: `ray`. Delivery: `ask-on-risk` (~25 forecasted authored changed lines; Risk item 5: production CI/CD pipeline `.github/workflows/deploy-production.yml`).
Checks: YAML syntax/structural validation of `.github/workflows/deploy-production.yml`, `pnpm build`, and live smoke verification against `https://progreso.site`.

## Problem and Why Solve It

1. **Database mutated before Angular compilation is proven**: In `.github/workflows/deploy-production.yml`, `pnpm supabase db push` (`lines 42-48`) and `pnpm supabase functions deploy` (`lines 54-61`) execute **before** `pnpm build` (`lines 64-69`). If `pnpm build` fails due to a missing GitHub variable/secret, budget error, or TypeScript regression on `main`, PostgreSQL in production has already applied the new migration (for example, dropping an old RPC overload when adding a parameter) while Cloudflare continues serving the previous Angular bundle that still calls the old signature.
2. **Smoke test targets the internal worker subdomain instead of the customer domain**: `PLAYWRIGHT_BASE_URL` (`line 88`) points to `https://cobranza-pro.cobranzapro01.workers.dev` rather than `https://progreso.site`. DNS, TLS, or Cloudflare Custom Domain routing failures on `progreso.site` would go undetected after deploy.

## Specs

- **S1 — Build Angular before mutating production Supabase.**
  - User verbatim: *"**ALTO** | **Orden seguro en `deploy-production.yml`** (correr `pnpm build` **antes** de `supabase db push` y apuntar el smoke test a `progreso.site`)"*.
  - In `.github/workflows/deploy-production.yml`, execute `Build Angular` (`pnpm build` with `NG_APP_PRIMENG_UI_KEY`, `NG_APP_SUPABASE_URL`, `NG_APP_SUPABASE_PUBLISHABLE_KEY`) right after `Verify Edge Function lockfiles` (`pnpm functions:check`) and strictly **before** `Preview database migrations`, `Apply database migrations`, `Deploy Supabase Edge Functions`, and `Deploy Cloudflare`.
  - Keep `pnpm wrangler deploy` using the already-built `dist/cobranza-pro/browser` artifact (note: `pnpm wrangler deploy` in `.github/workflows/deploy-production.yml` deploys static assets directly; verify whether `pnpm deploy` vs `pnpm wrangler deploy` re-runs `pnpm build` — `pnpm wrangler deploy` invokes `wrangler` directly without rebuilding).
- **S2 — Smoke-test `https://progreso.site`.**
  - Update `PLAYWRIGHT_BASE_URL` in `.github/workflows/deploy-production.yml` from `https://cobranza-pro.cobranzapro01.workers.dev` to `https://progreso.site` (verified live `HTTP 200 OK` on `https://progreso.site/login`).
  - Preserve all existing workflow permissions (`contents: read`), concurrency group (`Production`), `persist-credentials: false`, pinned action SHAs, and environment variables/secrets.
- **S3 — Keep repository documentation aligned.**
  - Update the `deploy-production.yml` step order description in `AGENTS.md` so contributors and agents see the build-before-migration invariant.

## Tasks

| ID | Specs | Route | Status | Evidence |
|---|---|---|---|---|
| T1 | S1–S3 | inline | done | Created `odd/tasks/production-deploy-build-order.md` and mirrored to Engram `odd/production-deploy-build-order/tasks`. |
| T2 | S1–S3 | inline + independent verifier | done | Reordered `Build Angular` before Supabase migration/function steps, updated `PLAYWRIGHT_BASE_URL` to `https://progreso.site`, updated `AGENTS.md`, passed `prettier --check --end-of-line crlf`, passed live Playwright smoke against `https://progreso.site` (`9/9`), and passed independent verifier (`S1–S3` PASS, 0 blockers). Risk: item 5 (production deployment workflow). |

## Log

- **L1 — 2026-12-12 (user):** *"**ALTO** | **Orden seguro en `deploy-production.yml`** (correr `pnpm build` **antes** de `supabase db push` y apuntar el smoke test a `progreso.site`) | ❌ **PENDIENTE** | Cambio corto 100% en código del workflow, sin cuentas externas. ... entonces haz estos cambios ya sabes SU odd para cada uno si es necesario con el problema y la especificacion de por que solucinarlo y prioridad"*
- **L2 — 2026-12-12 (verification):** Verified `curl -sI https://progreso.site/login` returns `HTTP/1.1 200 OK` (`Server: cloudflare`) and confirmed `pnpm wrangler deploy` deploys `./dist/cobranza-pro/browser` from `wrangler.jsonc` without invoking `pnpm build` a second time.
- **L3 — 2026-12-12 (closure & independent verification):** Executed `PLAYWRIGHT_BASE_URL=https://progreso.site pnpm exec playwright test e2e/auth/login.spec.ts` -> `9/9 passed (21.2s)`, `pnpm exec prettier --check .github/workflows/deploy-production.yml --end-of-line crlf` -> OK, and independent verifier (`rubber-duck`) confirmed `S1–S3` PASS with 0 blockers. Worktree left unstaged on `ray` for user-owned commit.
