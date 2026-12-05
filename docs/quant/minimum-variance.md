# POR-001 — Global Minimum Variance Portfolio

Technical specification for the minimum-variance engine in `src/lib/portfolio/`.
Live module: `/portfolio`. Validation evidence: `/quant/portfolio/minimum-variance`.

Current development target: `quant-engine/por001-min-variance@1.2.0`.
Observed-record schema: `por001.observed.v2`.
The F0.1 work is being developed on `feature/por001-f01-m2` and is **not yet merged into `main`**.

## Mathematical model

**Unconstrained (closed form).** Minimize `wᵀΣw` subject to `1ᵀw = 1`:

    w* = Σ⁻¹1 / (1ᵀΣ⁻¹1)
    σ²_p = 1 / (1ᵀΣ⁻¹1)

The implementation solves `Σx = 1` by Cholesky factorization; it does not form the inverse. If Σ is not positive definite, factorization fails and the engine returns `SINGULAR` with no weights.

**Long-only with per-asset cap.** Minimize `½wᵀΣw` subject to `1ᵀw = 1` and `0 ≤ w_i ≤ w_max`. This is a convex QP solved with a primal active-set method (Nocedal & Wright, Algorithm 16.3) on the KKT system. The iterate remains feasible; Bland's rule (smallest index on ties) prevents cycling; the final solution carries a KKT residual certificate (≤ `1e-10`). Feasibility requires `w_max ≥ 1/N` and is checked up front (`INFEASIBLE` otherwise). Non-convergence within `40·N` iterations returns `NOT_CONVERGED`, never a partially converged portfolio.

KKT conditions (for `L = ½wᵀΣw − λ(1ᵀw−1) − μᵀw + νᵀ(w−u)`): free weights satisfy `(Σw)_i = λ`; weights at zero satisfy `(Σw)_i ≥ λ`; weights at the cap satisfy `(Σw)_i ≤ λ`.

**Why minimum variance:** GMV is the mean-variance-optimal portfolio that does not require expected-return estimates μ. Avoiding μ is a deliberate scope choice because estimation error can dominate classical Markowitz allocations.

## Data and conventions

- Input: aligned daily **log returns** from the Returns Engine (DAT-003). Dates are inner-joined across assets; they are never forward-filled or back-filled.
- Covariance: sample (COR-001, denominator W−1, trailing window) or EWMA (COR-003, λ = 0.94, 20-return seed).
- The sample estimator requires **window > N**; otherwise Σ is singular by construction. The engine and UI enforce this.
- Annualization: variance ×252, volatility ×√252 (`TRADING_DAYS`).
- Ill-conditioned Σ is reported (condition number diagnostic) but never silently regularized; shrinkage belongs to COR-004.

## Walk-forward out-of-sample protocol

The observed protocol uses non-overlapping blocks of 21 trading days. At origin t, covariance estimation uses returns up to and including t only: the sample estimator uses the trailing W returns ending at t; EWMA uses the ex-ante estimate at t+1, which uses returns no later than t.

At a successful origin, capital is allocated to the accepted target weights at the origin close. The portfolio is then held buy-and-hold (no intra-block rebalance) through the next 21 trading days. Daily portfolio value and drift are evaluated from the asset gross price relatives. Realized annualized volatility is the sample standard deviation (n−1) of the daily simple portfolio returns multiplied by √252.

### GMV failure and terminal-state semantics (F0.1)

Every scheduled origin keeps three separate dimensions:

- `optimizerStatus`: `SUCCESS` or `FAILURE`. Detailed solver information remains in `status`.
- `portfolioAction`: `REBALANCED`, `HELD`, `NO_PORTFOLIO` or `TERMINATED`.
- `blockOutcome`: `COMPLETED`, `INSOLVENT`, `NUMERICALLY_UNSTABLE`, `NO_PORTFOLIO` or `TERMINATED`.

The dimensions intentionally overlap. For example, an optimizer failure with an existing live portfolio is a failed optimizer status, a `HELD` action and a `COMPLETED` block outcome when the held portfolio survives.

Rules:

1. An initial optimizer failure before the first allocation is `NO_PORTFOLIO`. It has no realized volatility or turnover.
2. An accepted long-only optimizer target is sanitized before use. Tiny numerical residues may be corrected only when the budget and per-asset cap remain satisfied; materially invalid solver output is rejected rather than silently accepted.
3. The first allocation is `REBALANCED` but has no turnover observation because no prior portfolio exists.
4. An optimizer failure while a portfolio is live is `HELD`. The same physical holdings remain invested throughout the full block, drift continuously and produce their own realized returns and volatility. A held block has no turnover.
5. Consecutive failures continue holding and drifting the same units. If optimization later recovers, turnover is measured against the immediately pre-trade drifted weights accumulated across every held block.
6. Insolvency or numerical instability is terminal for that strategy. The event block receives its terminal outcome and no realized volatility; it is not recapitalized. Subsequent scheduled origins are `TERMINATED` and have no weights, volatility or turnover.
7. The optimizer continues to run at post-terminal origins for diagnostic coverage. A later solver success does not recreate the portfolio, generate target weights or imply a trade.

Equal weight (EW) is a genuinely independent strategy: it is evaluated at every scheduled origin regardless of GMV optimizer outcomes, has its own holdings, drift, turnover and terminal state, and may terminate independently.

### Gross drift and numerical classification

The TypeScript portfolio path uses the gross-return drift helper in `metrics.ts` on log returns. It evaluates gross factors directly rather than first forming `exp(r)−1` and then relying on cancellation-prone portfolio aggregation.

The numerical core uses guarded error-free product decomposition and exact expansions for the sign of the aggregate gross portfolio factor. Conservative upper/lower bounds are used for the stability comparison. Accepted non-zero components must satisfy the finite/normal operand and intermediate bounds; underflow, overflow, subnormal or otherwise unrepresentable results are classified as `NUMERICALLY_UNSTABLE` rather than being mislabelled as economic insolvency. An exact zero supplied through the dedicated gross-factor test seam is distinguished from a production exponential that rounds to zero.

For long-only solver output, sanitation is performed at the walk-forward caller before the weights are accepted. Budget, non-negativity and `maxWeight` are rechecked after residual redistribution; the cap is not bypassed by whole-vector renormalization.

### Coverage and statistics

For each strategy the mutually exclusive block-outcome identity is:

    scheduled = completed + insolvent + numericallyUnstable + noPortfolio + terminated

For GMV, the action identity is:

    scheduled = rebalanced + held + noPortfolio + terminated

The optimizer diagnostic identity is:

    scheduled = converged + failed

`volBlocks` counts only completed blocks with at least two finite daily portfolio returns and finite realized volatility. Each strategy's full-schedule mean volatility has its own sample size (`meanRealizedVolN`).

`matchedBlocks` counts only origins where **both** GMV and EW have finite realized volatility. Matched GMV/EW means and their ratio use exactly that common sample. Full-schedule means are reported separately and are not mixed to form a ratio. If either strategy terminates through insolvency or numerical instability, the full-period comparable `volRatio` is null; any available pre-terminal matched statistics are explicitly identified as pre-terminal and retain their sample size.

### Turnover

Actual one-way turnover at an actual rebalance of an already-live portfolio is:

    0.5 × Σ |new target weight − immediately pre-trade drifted weight|

GMV and EW calculate turnover from their own independent holdings. No turnover is recorded for the first allocation, `HELD`, `NO_PORTFOLIO`, `TERMINATED` or a final end-of-sample exit.

The separate `gmvMeanTargetWeightChange` measures changes between consecutive accepted optimizer targets and ignores drift. It is **not actual turnover**. Transaction costs are excluded (POR-006); exact rebalancing to target is assumed.

## Observed snapshot and frozen independent reference

The observed dataset is the recorded four-asset snapshot AAPL/MSFT/SPY/TLT: 501 price rows per asset, 2024-10-31 through 2026-10-30, Yahoo Finance, USD. The frozen source is `src/lib/validation/fixtures/por001-snapshot.json`.

The Python reference is `validation/por001/por001_walkforward.py` and uses the Python standard library only. Unlike a TypeScript translation, it represents portfolios as **physical asset units**. At a rebalance it converts target weights and origin prices into units; while holding, it values those same units against later asset prices. It derives daily portfolio values, returns, drifted weights, volatility and turnover from those physical holdings. Exact rational arithmetic is used to certify the sign of binary64 unit-price portfolio values so rounded floating-point zero is not automatically treated as economic insolvency. This reference validates performance **conditional on the frozen TypeScript optimizer schedule and weights**; it does not independently validate the optimizer's weight-generation algorithm.

The reference fixture is `validation/por001/fixtures/por001-walkforward-reference.json`. Its schema is `por001.walkforward.reference.v1`; this is separate from the observed-record schema `por001.observed.v2`. The fixture records:

- snapshot SHA-256: `130c436b3e96810cccb2c5f69d433bc953d36adc9c57e9590fccfc75843844db`;
- aligned calendar SHA-256: `f70da741a667122293bcf036ca16ca6ed7907b0b07d168fe59602a49202930de`;
- frozen optimizer schedule SHA-256: `8f4d611bd1413bb996ff4025f6ffd54736e47985fbcb570e7da55392d50a9568`;
- frozen origin dates, indices, optimizer statuses and accepted weights;
- protocol, implementation/schema versions, Python runtime metadata and expected GMV/EW results, coverage, turnover and terminal events.

A snapshot, calendar or fixture-schedule hash mismatch is a hard failure. When a live TypeScript schedule is supplied, its length, indices, dates, status and optimizer status are checked before performance evaluation. Weights are compared with absolute tolerance 1e-12; an optional same-runtime exact schedule-hash check is available. If this gate fails, Python stops before recomputing performance.

## Version and observed evidence

- Implementation: `quant-engine/por001-min-variance@1.2.0`.
- Observed schema: `por001.observed.v2`.
- Independent reference fixture schema: `por001.walkforward.reference.v1`.

The observed record is produced by `src/lib/portfolio/observed.ts`. The runner is `validation/run-por001.ts`.

The runner's default mode is **read-only**. It runs the synthetic benchmark, builds the live observed TypeScript record in memory, sends the canonical schedule to Python over standard input, checks snapshot/calendar/schedule gates, compares the Python physical-units result with the TypeScript walk-forward output and compares the observed record with persisted evidence. A mismatch exits non-zero; fixture and evidence files remain unchanged.

Only run metadata (`evaluatedAt` and `runtimeMs`) is ignored in same-version record reproduction. Structural fields, dates, states and integer counts are exact. Numeric fields use explicit absolute tolerances where cross-runtime comparison is required.

Evidence regeneration is a separate, opt-in action. It requires `--regenerate-evidence` and a non-empty `--reason`. Before writing, the runner runs the Python unit tests, focused POR-001 Vitest suites, TypeScript typecheck, full Vitest and production build; all must pass. Same-version mismatches cannot be overwritten. For the `@1.1.0` → `@1.2.0` / observed v1 → v2 transition, overlapping structural fields, dates, states and counts must remain exact and overlapping numeric values must remain within 1e-12. A human-readable unified diff is printed before evidence is written. Evidence writes occur last; the runner never regenerates the Python fixture.

Fixture generation is separate and uses `--update-fixture` plus a non-empty `--reason` in the Python script. It is not an alias for evidence regeneration and must only be used after deliberate review of a schedule or snapshot change.

## Reproducibility

From the repository root:

    # Python reference against the frozen fixture (read-only)
    python3 validation/por001/por001_walkforward.py

    # Full read-only runner: benchmark, live TS schedule gate, Python comparison and evidence reproduction
    bun validation/run-por001.ts

    # Optional exact schedule-hash gate (same-runtime use)
    bun validation/run-por001.ts --require-exact-schedule-hash

    # Python unit tests
    python3 -m unittest validation/por001/test_por001_walkforward.py

    # Focused numerical, walk-forward and M3 integration tests
    bunx vitest run src/lib/portfolio/__tests__/metrics.test.ts src/lib/portfolio/__tests__/walkforward.test.ts src/lib/validation/__tests__/por001-m3.test.ts

    # Explicit evidence regeneration; only after reviewing all checks and the diff
    bun validation/run-por001.ts --regenerate-evidence --reason "Document the reason for this evidence transition"

    # Full test suite and build (also run by the evidence-regeneration gate)
    bunx vitest run
    bun run build

The Python fixture can be deliberately updated only with `--update-fixture --reason` (and a reviewed schedule when creating/updating it). Do not run fixture update to make a failing validation pass.

## Current F0.1 validation state

Milestone 1 numerical-core tests, milestone 2 walk-forward tests and the focused M3 integration/Python tests have passed in the development branch. The live read-only runner has also passed its 46 checks, including the independent TypeScript/Python comparison; the observed 17-origin baseline retains 17 matched volatility blocks and 16 actual GMV turnover observations.

**Not yet completed at this documentation revision:** full Vitest suite, production build as a final release gate, explicit evidence regeneration/review, final branch-wide diff review and owner approval to merge. F0.1 must not be described as released until those steps have passed and the branch is reviewed. No deployment or merge is implied by these instructions.

## Methodology history

- `@1.0.0` measured block volatility on `Σ w·r_log` with fixed weights (a weighted-log-return approximation of daily constant-mix) and reported `gmvMeanTurnover` as a target-weight change, mislabelled one-way turnover.
- `@1.1.0` (F0) replaced both: buy-and-hold simple-return block volatility and actual one-way turnover.
- `@1.2.0` (F0.1) adds failure-aware GMV continuity, independent EW evaluation, terminal-state handling, per-strategy coverage, matched-sample statistics, numerical drift classification and the independent physical-units Python reference/reproduction gates.

Observed F0 baseline on the frozen snapshot (all 17 optimizations successful, no terminal event):

| Measure | GMV | Equal weight |
|---|---:|---:|
| Mean realized volatility | 8.8717% | 12.0866% |
| Actual one-way turnover mean | 6.2007% | 1.6871% |
| Actual one-way turnover observations | 16 | 16 |

Matched volatility ratio: 0.7340. Mean GMV target-weight change: 5.8000%. These are descriptive historical outputs for this single snapshot, not forecasts or evidence of expected outperformance.

## Limitations

- GMV minimizes estimated variance only; it ignores expected returns.
- Sample covariance is noisy for small W relative to N; the condition number is a diagnostic.
- OOS evidence is descriptive: one four-asset universe and approximately two years of prices; no significance test is performed.
- Correlations are Pearson/linear; EWMA uses a fixed λ.
- Prices are split-adjusted but **not dividend-adjusted**. Results are price-only.
- Transaction costs, taxes, financing, borrow costs and market impact are not modelled.
- The independent Python reference validates the frozen optimizer schedule conditionally; it is not a second optimizer implementation.
- No claim is made that GMV outperforms EW or is suitable for live investment decisions.
