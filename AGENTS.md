# Project rules

- SEC fundamentals (FND-001) live only in `public.sec_*` tables; writes go exclusively through the server-side ingestion function and the `sec_*` run RPCs, never from the browser. Why: append-only provenance and least privilege.
- Admin checks in `sec_*` RLS use `public.sec_is_admin()` (no arguments), not `has_role` directly. Why: anon must not execute `has_role` or probe arbitrary UUIDs.
- Schema history is one chain: frozen `supabase/migrations/*.sql` (filename order) then `drizzle/migrations` (journal order); new DDL only as Drizzle custom SQL, `drizzle/schema.ts` stays blank, enforced by `validation/fnd001/check-migration-chain.sh`. Why: one source of truth, no duplicated migrations.
- FND-001 DB tests run only on disposable loopback databases via `validation/fnd001/lib/guard.sh` wrappers (never raw `psql` in CI); the live DB is touched only by `run-d3-catalog.sh` in a read-only session; official evidence is the CI job `fnd001-db`. Why: never test against or write to the live database.
- `fact_hash` v1 and `raw_json_sha256` must stay byte-identical to `validation/fnd001/hash-vectors.sh`; changing either requires a new hash version. Why: hashes are identity keys.
- Admin-only: only the single admin identity writes content, configuration or roles; anon, non-admin accounts, `service_role` beyond its reviewed inventory and platform credentials (`sandbox_exec*`) never get a write path or admin. Enforce in SQL grants + RLS (`public.is_admin()`, no arguments), server functions and frontend; hiding UI never counts. Model, guard and tests: `docs/security/d5-design.md`, `validation/security/sql/admin-only-acl-guard.sql`. Why: permanent owner requirement.

- Tool methodology uses the presentation-only `src/components/methodology/MethodologySection.tsx`; source descriptions from reviewed docs/matrix entries, show missing sections explicitly, and never infer validation from UI availability. Why: reusable disclosure without changing financial calculations.
