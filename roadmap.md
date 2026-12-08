# VOL-005 close-out
- [x] Reproduction diagnosis and strict evidence comparison
- [x] Registry/matrix reconciliation
- [x] Regression, lint and automatic preview build verification
- [x] Browser AAPL agreement and state checks
- [x] Configure explicit app/node TypeScript and non-deploying quality CI gates
- [x] Verify Quality checks run 40079914183 on e936bdd35b5cfe4673388c5c603f73294538c256: explicit TypeScript PASS, 245/245 tests, 28/28 VOL-005 checks and production build PASS
- [x] Final diff and factual report
# Skill quant-model-workflow
- [x] Add improved skill with Model Design Review and proportional validation
- [x] Apply targeted review: activation, benchmark lifecycle, approval gate, provenance

# VOL-004 GJR-GARCH
- [x] Engine, unit tests, arch benchmark (23/23), registry/matrix, UI panel, docs, CI step
- [x] Browser check /volatility (AAPL 2y, no page errors)
- [x] Final diff inspection: garch.ts untouched, VOL-003/005 evidence identical to base 95f65f38, VOL-004 fixture sha256 dff28362 unchanged
- [x] Add VOL-003 runner step to Quality checks (37/37 verified locally, evidence restored byte-for-byte)
- [x] Browser smoke after nested-candidate change: GJR card + comparison row, γ=0.1414 asymmetric, ΔAIC −16.10, 2y→1y recalculation, no console errors
- [x] Full Vitest 265/265, preview build OK
- [x] Quality checks green on 8a6dcd5c706b4d3a6030aa54532af7c2525831f9 (includes 3251f81 VOL-003 step): https://github.com/adrynaavroli-dotcom/navaroli-analysis/actions/runs/41236797590 → COMPLETED

# POR-001 Minimum Variance Portfolio
- [x] Model Design Review approved (active-set QP, reject ill-conditioned Σ, observed 4-asset snapshot, /portfolio page)
- [x] Engine src/lib/portfolio/ (closed form + active-set QP + metrics + walk-forward) with 24 unit tests
- [x] Independent numpy/scipy benchmark: 40/40, fixture approved read-only
- [x] Observed walk-forward (AAPL/MSFT/SPY/TLT 2y): 17 origins, 0 failed, GMV 8.89% vs EW 12.08% realized vol; reproduction exact
- [x] Registry plan, matrix IN PROGRESS (5 layers COMPLETED, Academic PLANNED), /portfolio page, docs, CI step
- [x] Quality checks green on 8a6dcd5c706b4d3a6030aa54532af7c2525831f9: https://github.com/adrynaavroli-dotcom/navaroli-analysis/actions/runs/41236797590 → COMPLETED

## FND-001 M1.1
- [x] Schema applied (8 sec_* tables, guards, RPCs, RLS) — 2026-11-06
- [x] Hash vectors TH-F/TH-J saved and in CI
- [x] Isolated test environment: ephemeral Supabase stack in CI job `fnd001-db` (D1)
- [x] Single migration chain + CI guards (check-migration-chain.sh)
- [x] T1–T33 DB portion written (db_tests.sql) — local shim run 186/186, mutation check 14/14 detected (not official)
- [x] Real-JWT access check written (access-check.ts) — not run locally
- [x] As-built log: docs/fnd001/m1.1-as-built.md
- [x] Official CI evidence for `fnd001-db`: run 42360647941 on 3d7d106942de4e5e0a212eb9b3d2a75258d7c8ed — 186/186 DB, 29/29 real-JWT (https://github.com/adrynaavroli-dotcom/navaroli-analysis/actions/runs/42360647941)
- [x] D3 production catalog fingerprint (read-only) — identical to CI (906 lines, empty diff); platform roles report in docs/fnd001/d3-catalog-report.md
- [x] Wrapper hardening: access-check.ts uses guard.sh; workflow runs SQL only through guarded wrappers
- [x] Pin CI toolchain (ubuntu-24.04, Bun 1.4.4, setup-cli@1dedf2c…, Supabase CLI 3.0.0) — approved 2026-11-11
- [x] User accepted the 6 as-built deviations (§7) with conditions — 2026-11-11
- [x] CI evidence on the pinned-toolchain SHA 66abcef119c8a631f358ea364442d1f7f6833fe1 — Quality checks run 43034468790, both jobs success (https://github.com/adrynaavroli-dotcom/navaroli-analysis/actions/runs/43034468790)
- [x] D4 merged into D5 (user decision 2026-11-13) — not applied separately
- [ ] M1.2: sec-ingest, atomic supersession RPC, T19/T22/T32 and parser parts

## Security — admin-only requirement (transversal)
- [x] Read-only permissions audit + matrix: docs/security/admin-only-audit.md (evidence docs/security/evidence/)
- [x] Decisions D-a…D-d taken (all public, user_roles off the API, profiles admin-only, order 1–7) — 2026-11-13
- [x] Step 1 design + proposed SQL: docs/security/d5-design.md, validation/security/d5/d5-admin-only-migration.sql
- [x] Identity probe (read-only): migrator = postgres, agent session = sandbox_exec; storage grants issued by postgres; net/cron resolved
- [x] Step 2 local simulation (unofficial): guard 244→0 (pre-state identical to prod), tests 216/216, T1–T33 186/186, 9/9 probes, idempotent
- [x] Step 3 CI job `admin-only-db` + guard/tests in the repo; admin-only rule added to AGENTS.md
- [x] Step 4 (revision 1) CI PASS on dca13189cf5cc87a1ac899eac651b389ab81175e — Quality checks run 43410417697, 3 jobs success
- [x] Revision 2 (user review 2026-11-14): signature-based guard/helper, column privileges + Storage + abort, D-e re-analysis (OPEN, medium), REST harness 72 checks, exact coverage (237/186/19/72), deploy-gating proposal, migrator identity assertion, backups, D-f table
- [x] Revision 2 CI PASS on 9ba77a3d7c — Quality checks run 43589501422, 3 jobs success (pg_net demo ran on the mock)
- [x] Revision 3 (user review 2026-11-15): default-deny baseline helper (+RLS abort), G6 read allowlist, pg_net CREATE TRIGGER with existing functions (D-e §4), G5 safe search_path; local 316/186/27
- [ ] Revision 3 CI PASS of quality, fnd001-db and admin-only-db on the final SHA — after sync (next message)
- [x] Revision 3a (2026-11-16): G2 + helper postcondition cover column ACLs granted to PUBLIC; local sim PASS 316/186/27 + 11/11 PUBLIC-column checks; sensitivity shown
- [ ] Revision 3a CI PASS of quality, fnd001-db and admin-only-db on the final SHA — after sync
- [ ] Step 5 production migration with preflight/postflight — waits for separate user authorization
- [ ] Step 6 frontend: role-checked admin routes, hidden admin links, no Sign up — after step 5
- [ ] Decisions D-e (pg_net, OPEN medium: accept with controls or ask the platform to revoke) and D-f (default ACL; open until migrations, guards and deploy gating align) — waits for user
- [ ] Deploy gating (docs/security/deploy-gating-proposal.md) and GitHub settings — waits for user approval/action
- [ ] Migrator session_user — NOT VERIFIED (no disposable run of the real Lovable mechanism); asserted at D5 apply time
- [ ] page_content DELETE for admin — deliberately closed; waits for user decision
- [ ] Platform checks (Lovable workspace members, GitHub collaborators/branch protection, 2FA) — user action

- POR-001 F0 (2026-11-21): buy-and-hold simple returns + actual one-way turnover implemented (@1.1.0), evidence regenerated, Vitest 293/293. CI on final SHA pending separate authorisation. F1 (/projects) not started.

## POR-001 F0.1 — robust walk-forward and independent reproduction (2026-12-05)

**Development branch:** `feature/por001-f01-m2`  
**Implementation target:** `quant-engine/por001-min-variance@1.2.0`  
**Observed schema:** `por001.observed.v2`  
**Release status:** in development; not merged into `main`, not deployed.

- [x] **M1 — Numerical core:** guarded gross-factor drift, exact-expansion sign handling, conservative stability classification, post-drift weight handling and cap-preserving long-only output sanitation. Focused metrics suite: 59/59 passed.
- [x] **M2 — Failure-aware walk-forward:** distinct optimizer/action/block states; GMV hold-through-failure and recovery turnover; independent EW holdings, drift, turnover and terminal state; coverage identities and matched/full-sample statistics. Walk-forward suite: 17/17 passed; narrow TypeScript check passed.
- [x] **M3 — Independent reference and runner integration:** standard-library Python physical-units reference and frozen fixture; snapshot/calendar/schedule gates; TypeScript–Python outcome comparison; read-only default runner; explicit evidence-regeneration guard and reason; terminal-safe ratio formatting.
- [x] **M3 focused tests:** Python reference tests 11/11; M3 TypeScript tests 10/10; combined M1/M2/M3 focused Vitest run 86/86 passed.
- [x] **Read-only runner verification:** `bun validation/run-por001.ts` passed 46/46 checks. Maximum cross-runtime absolute errors reported: performance 1.9984e-15, turnover 2.1511e-16, drifted weights 2.2204e-16, other numeric outputs 1.1102e-16 (all within 1e-12).
- [x] **No-write check:** Python fixture, market snapshot and persisted observed/result evidence remained byte-for-byte unchanged during read-only verification.
- [x] **Documentation:** `docs/quant/minimum-variance.md` updated for M1–M3 semantics, versions, reference methodology, hashes, tolerances, runner modes and disclosures; this roadmap records the current status.

### Remaining release gates

- [ ] Run the full Vitest suite on the final branch head.
- [ ] Run the production build on the final branch head.
- [ ] Review the exact version-transition overlap against the persisted @1.1.0 evidence.
- [ ] Only after all tests/typecheck/build and comparison gates pass, run explicit evidence regeneration with `--regenerate-evidence --reason "<reason>"`; inspect and approve the generated diff. The frozen Python reference fixture is not regenerated by this operation.
- [ ] Review the complete branch diff and confirm no unrelated changes.
- [ ] Obtain owner approval before merging into `main`; deployment is a separate action and is not authorized by completion of this roadmap.

### Frozen reference metadata

- Snapshot SHA-256: `130c436b3e96810cccb2c5f69d433bc953d36adc9c57e9590fccfc75843844db`
- Aligned calendar SHA-256: `f70da741a667122293bcf036ca16ca6ed7907b0b07d168fe59602a49202930de`
- Optimizer schedule SHA-256: `8f4d611bd1413bb996ff4025f6ffd54736e47985fbcb570e7da55392d50a9568`
- Python reference runtime used to generate the frozen fixture: CPython 3.13.18.

### F0.1 interpretation and disclosures

The observed baseline contains 17 scheduled/successful optimizer origins, 17 matched finite-volatility blocks and 16 actual GMV turnover observations. Observed mean realized volatility is 8.8717% for GMV and 12.0866% for equal weight; this is descriptive output for one frozen four-asset price snapshot, not an outperformance claim or forecast. Prices are split-adjusted but not dividend-adjusted; transaction costs are excluded. The independent Python implementation validates performance conditional on the frozen TypeScript optimizer schedule and weights; it does not independently validate optimizer weight generation.


# Reusable methodology — initial presentation step
- [x] Shared eight-heading methodology with explicit missing documentation
- [x] Preserve Volatility text and expose Correlation documentation from existing sources
- [x] Check expansion/collapse in the running app and automatic typecheck

# Reusable methodology — Options Pricing
- [x] Technical source document docs/quant/options-pricing.md (implementation as coded; gaps listed)
- [x] Methodology section at the bottom of Options Pricing, text aligned with the document
- [ ] Typecheck, build and browser check (desktop and phone)
