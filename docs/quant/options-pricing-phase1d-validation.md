# Options Pricing — Phase 1D surface validation

## Objective

Validate the quote-screening, implied-volatility inversion and calendar total-variance handling used by the DER-005 volatility surface. The checks are numerical software validation on synthetic contracts; they are not evidence that a live Yahoo option chain is clean or liquid.

## Implementation under test

- `src/lib/options/vol-surface.ts`
- `src/lib/options/__tests__/vol-surface.test.ts`
- `src/components/options/VolatilitySurface.tsx`

## Quote controls

The surface builder applies the following checks before interpolation:

1. ISO calendar expiry; type is call or put.
2. All numeric quote fields are finite; strike, T and selected price are positive.
3. Bid, ask, volume, open interest and Yahoo IV are non-negative; a market with positive bid and ask is rejected when bid exceeds ask.
4. Every copy of a duplicated same-expiry, same-type, same-strike contract is excluded first, even when the copies report different T values.
5. Among remaining unique contracts, quotes in the same expiry must agree on T within 1e-10 years of the expiry median.
6. Calls must be non-increasing in price with strike and puts non-decreasing, comparing each quote with the previous kept quote. This is a vertical-spread monotonicity screen only; it is not a full static-arbitrage proof.

Each remaining quote is restricted to |ln(K/F)| <= 0.6 and the selected OTM wing. The solver uses bisection over sigma in [0.005, 5], with a 1e-6 price/bracket tolerance and 100 iterations; final IVs <= 0.0075 or >= 4.9 are excluded. A minimum of four unique strikes per expiry and two distinct maturities is required.

## Surface construction

- Per-expiry linear interpolation is performed without extrapolation.
- IV slices receive a centred 3-point moving average; null cells remain null.
- Calendar total variance w(k,T) = sigma(k,T)^2 T is constrained to be non-decreasing in T at fixed log-moneyness k, on a common log-moneyness grid.
- The calendar condition is independent of the display axis. A strike display maps the adjusted log-moneyness slice back to strike for each expiry.
- Plotly uses `connectgaps: false`; an empty cell is not visually bridged.

The algorithm does not interpolate between maturities. The calendar constraint is a diagnostic adjustment, not a complete guarantee of static-arbitrage freedom.

## Independent synthetic fixture

`validation/python/generate_options_phase1d_reference.py` generates option prices using the closed-form Black-Scholes formula and SciPy's independent normal CDF `scipy.special.ndtr`. The TypeScript implementation then solves IV from those prices.

The fixture contains two scenarios and two expiries each:

| Scenario | Short expiry | Long expiry | Purpose |
|---|---:|---:|---|
| Baseline | 25% IV at 0.5y | 22% IV at 1.0y | Normal total-variance term structure |
| Calendar stress | 35% IV at 0.5y | 14% IV at 1.0y | Forces the calendar total-variance constraint |

Each expiry has seven strikes (90, 95, 98, 100, 102, 105, 110), calls and puts. The generator injects one same-side duplicate (both copies must be rejected), one crossed market, one inconsistent-T quote and one call price that violates vertical-spread monotonicity. The put at the affected strike remains independently usable.

Expected per scenario:
- 14 unique strike points solved (seven strikes across two expiries).
- 4 invalid records (two duplicate copies, one crossed market, one T-inconsistent quote).
- 1 vertical-spread monotonicity rejection.
- 14 IV comparisons against the input volatility.

## Tolerances and pass criteria

- Synthetic IV absolute error: <= 2e-5 volatility units.
- Exact counts for unique points, invalid/duplicate quotes and vertical-spread rejections.
- On every common log-moneyness column, total variance must not decrease across available maturities, within 1e-9 absolute variance tolerance.
- Surface unit tests independently cover no extrapolation and display-axis invariance of the calendar-adjustment count.

The CI runner is `validation/run-options-phase1d.ts`; the workflow creates the fixture in the runner's temporary directory and compares it against the implementation. It does not write or refresh a committed fixture.

## Limitations

This phase does not implement butterfly convexity checks, put-call parity checks, quote freshness or liquidity filters, SVI calibration, or a full no-static-arbitrage projection. Yahoo data is unofficial and may be delayed. The implied-volatility solver uses the European Black-Scholes formula, including when the underlying contract may be American-style. No status was changed in the Quantitative Project Matrix by this PR. Its CI evidence passed, but the model registry remains unchanged until the PR is reviewed and merged and the broader model-validation limitations above are addressed.

## Executed CI evidence — 10 December 2026

- Pull request: #4, still open and in draft; no merge or deployment was performed.
- Final validated commit at this review: `06942ca6292e263519be58b5e2faabc8f9fc08e5`.
- Workflow: [Quality checks run 48514419514](https://github.com/adrynaavroli-dotcom/navaroli-analysis/actions/runs/48514419514), attempt 2 — overall conclusion: success.
- Full Vitest suite: 17 test files and 333 tests passed. The surface suite contributed 11 passing tests, including the P2 regression case where duplicate contracts share expiry/type/strike but report different time-to-expiry values.
- TypeScript, existing VOL/POR regression benchmarks and production build: passed. The build emitted a non-blocking chunk-size warning.
- Independent Phase 1D SciPy reference: passed, 2 scenarios, 28 IV comparisons, maximum absolute IV error (6.875395775485238\\times10^{-7}), tolerance (2\\times10^{-5}), maximum 39 calendar-adjusted nodes.
- The first attempt failed only because the ephemeral FND-001 Supabase container could not bind host port 54322. Retrying that single job succeeded; all six workflow jobs are green in attempt 2.

The P2 code-review finding was corrected by excluding every same-expiry, same-type, same-strike duplicate before estimating the representative expiry T and applying the time-consistency filter. The Quantitative Project Matrix was not modified; this phase's CI evidence does not establish full static-arbitrage freedom or complete the remaining model-validation work listed above.
