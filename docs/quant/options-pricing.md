# Options Pricing Engine — methodology (DER-001, DER-002, DER-003, DER-004, DER-005, DER-009)

Code: `src/lib/options/` · Data functions: `supabase/functions/fetch-stock-data`, `fetch-options-chain`, `fetch-historical-volatility`, `fetch-vol-surface` · UI: `/options-pricing` (`src/pages/OptionsPricing.tsx`, `src/components/options/`) · In-app summary: `src/components/methodology/OptionsPricingMethodology.tsx`

This document describes only what the current source does. It is a description of the implementation, not a validation record. Items that could not be traced to code or recorded evidence are listed under "Gaps".

## 1. Objective and use case

Value European and American vanilla calls and puts on a single underlying with three models shown side by side (Black-Scholes closed form, Cox-Ross-Rubinstein binomial tree, Monte Carlo), report analytic Black-Scholes Greeks, and display an implied-volatility surface built from a live option chain. Intended for education and model comparison. It is not a trading, hedging or risk-reporting system.

## 2. Notation and units

| Symbol | Meaning | Unit inside the models | Unit on the page |
|---|---|---|---|
| S | Spot price | currency | currency |
| K | Strike | currency | currency |
| r | Risk-free rate, continuously compounded, flat | decimal per year | percent (divided by 100) |
| q | Dividend yield, continuous, flat | decimal per year | percent (divided by 100) |
| σ | Volatility, constant | decimal per year | percent (divided by 100) |
| T | Time to expiry | years | expiry date |
| N(·), φ(·) | Standard normal CDF and PDF | — | — |

Time to expiry on the pricing page: T = max((expiry − now) / 365 days, 0), where `expiry` is the date typed by the user parsed by the browser's `Date` and `now` is the current instant (calendar days / 365, intraday fraction included). If no expiry date is entered, T = 0.25 is used. No business-day or trading-calendar convention is applied.

## 3. Black-Scholes (European) — `black-scholes.ts`

d₁ = [ln(S/K) + (r − q + σ²/2)T] / (σ√T), d₂ = d₁ − σ√T

C = S e^{−qT} N(d₁) − K e^{−rT} N(d₂)

P = K e^{−rT} N(−d₂) − S e^{−qT} N(−d₁)

Normal CDF: Abramowitz & Stegun 26.2.17 five-term polynomial approximation for x ≥ 0,
N(x) ≈ 1 − φ(x)(b₁k + b₂k² + b₃k³ + b₄k⁴ + b₅k⁵), k = 1/(1 + 0.2316419x), with b = (0.319381530, −0.356563782, 1.781477937, −1.821255978, 1.330274429), and N(x) = 1 − N(−x) for x < 0. The published error bound for this formula is |ε| < 7.5·10⁻⁸; that bound has not been re-measured in this repository.

The Black-Scholes pricing and Greek functions reject non-finite inputs and require S, K, σ and T to be positive. The calculator also validates r, q, the exercise style, a positive integer tree step count and an integer Monte Carlo count of at least two before starting a calculation. Blank tree/simulation-count fields use their documented defaults; a typed zero is rejected.

### Greeks (DER-002) — `bsGreeks()`

Always the analytic European Black-Scholes sensitivities, also when the exercise style is American.

| Greek | Formula as coded | Scaling of the reported number |
|---|---|---|
| Call delta | e^{−qT} N(d₁) | per 1 unit of spot |
| Put delta | e^{−qT} (N(d₁) − 1) | per 1 unit of spot |
| Gamma | e^{−qT} φ(d₁) / (Sσ√T) | per 1 unit of spot, squared |
| Vega | S e^{−qT} φ(d₁) √T / 100 | per 1 volatility point (0.01 in σ) |
| Call theta | [−S e^{−qT} φ(d₁) σ / (2√T) − rK e^{−rT} N(d₂) + qS e^{−qT} N(d₁)] / 365 | per calendar day |
| Put theta | [−S e^{−qT} φ(d₁) σ / (2√T) + rK e^{−rT} N(−d₂) − qS e^{−qT} N(−d₁)] / 365 | per calendar day |
| Call rho | K e^{−rT} T N(d₂) / 100 | per 1 percentage point of r |
| Put rho | −K e^{−rT} T N(−d₂) / 100 | per 1 percentage point of r |

## 4. CRR binomial tree — `binomial.ts`

Δt = T/n, u = e^{σ√Δt}, d = 1/u, p = (e^{(r−q)Δt} − d) / (u − d), per-step discount e^{−rΔt}.

Terminal nodes: S·u^{n−i}·d^{i}, i = 0…n; payoffs max(S_T − K, 0) and max(K − S_T, 0).

Backward induction: V = e^{−rΔt}[p·V_up + (1 − p)·V_down]. With American exercise each node takes max(continuation, intrinsic value at that node), for both the call and the put. With European exercise only the continuation value is used.

Restrictions enforced by `binomialOptionPrices()`: S > 0, K > 0, σ > 0, T > 0, n > 0, and 0 < p < 1; otherwise it throws. On the page a thrown error is shown beside the Calculate control. Default n = 500; an empty field uses 500, while a typed zero, negative, fractional or non-finite value is rejected.

The Tree tab uses `buildTreeLevels()`, which repeats the same recursion for a small number of display steps chosen in that tab. It checks finite inputs, positive S, K, σ and T, a positive integer step count, and 0 < p < 1. The displayed tree is a separate, coarser tree and its root value is not the n-step price in the Summary.

## 5. Monte Carlo (European only, DER-009) — `monte-carlo.ts`

Terminal value under risk-neutral geometric Brownian motion, simulated in one exact step (no intermediate path):

S_T = S·exp[(r − q − σ²/2)T + σ√T·Z], Z ~ N(0, 1)

Antithetic variates: each draw Z is used as Z and −Z. With requested count M, the code runs ⌊M/2⌋ draws and averages over 2⌊M/2⌋ payoffs (an odd M loses one simulation). The same draws price the call and the put:

C ≈ e^{−rT} · mean[max(S_T − K, 0)], P ≈ e^{−rT} · mean[max(K − S_T, 0)]

Random numbers: Box-Muller transform (cosine branch) on `Math.random()`. The generator is the JavaScript engine's, it is not seeded and cannot be seeded from the page, so two runs with identical inputs give different prices. Default M = 25,000; an empty field uses that default. The page and Monte Carlo function reject non-integer counts and counts below 2. Odd M runs 2⌊M/2⌋ simulations, so one requested simulation is unused.

Not computed: standard error, confidence interval, convergence diagnostics.

## 6. Which model is shown as the headline price — `index.ts`

| Exercise style | Headline ("effective") model | Other rows |
|---|---|---|
| European | Black-Scholes | Monte Carlo European, Binomial CRR (European recursion) |
| American | Binomial CRR with early exercise | Black-Scholes and Monte Carlo, both labelled "European (proxy)" |

The exercise style is pre-selected from the asset type and ticker suffix (`inferExerciseStyle()` in `AssetTypeSelector.tsx`) and can be overridden by the user. That pre-selection is a heuristic, not contract data. The Compare tab shows each model's percentage difference from the headline model; it is a display, not a pass/fail test.

## 7. Inputs: user-entered versus market-fetched

| Input | Source |
|---|---|
| S, K, r, q, σ, expiry date, exercise style, binomial steps, MC simulations | Typed by the user (defaults: 100, 105, 5%, 0%, 25%, no expiry date / T = 0.25, European, 500, 25,000) |
| S | Typed, or filled by "Fetch" with `currentPrice` from `fetch-stock-data` (Yahoo Finance) |
| K, expiry, σ via "Apply" in the Market Data panel | Strike and expiry of the selected Yahoo Finance contract, and Yahoo's own reported implied volatility for it (`fetch-options-chain`). That implied volatility is not computed by this application. |
| σ via realized volatility in the Market Data panel | Realized volatility from `fetch-historical-volatility` (1-year request); method documented in `docs/quant/market-data.md` and the Volatility pages |
| r and q | Never fetched. No rate curve and no dividend schedule are used. |

The volatility smile chart in the Market Data panel (DER-004) plots Yahoo's reported implied volatility by strike for one expiry, keeping contracts with reported IV > 0.1% and volume > 0. No solving, interpolation, smoothing or arbitrage check is applied to it.

## 8. Implied volatility and the 3D surface (DER-003, DER-005) — `vol-surface.ts`, `fetch-vol-surface`

Data (server function `fetch-vol-surface`): Yahoo Finance option chains for the ticker, first 8 listed expirations at most. Per contract the price is the mid (bid + ask)/2 when both are positive, otherwise the last traded price; contracts with no positive price are dropped. Spot is Yahoo's `regularMarketPrice`. T = (expiry timestamp − now) / 365 days; expired dates are skipped. The data is a live snapshot: no timestamp, staleness check or stored copy is kept.

Processing (`buildVolSurface()`), in order:

1. Group by expiry; forward F₀ = S·e^{(r−q)T} using the r and q typed on the page (flat).
2. Strike-monotonicity filter per expiry and option type: walking strikes upward, a call quote priced more than 1e−6 per unit of strike above the previous kept quote is dropped, and symmetrically a put priced lower. This is the only arbitrage check applied to raw quotes.
3. Keep |ln(K/F₀)| ≤ 0.6; keep calls with K ≥ 0.98·F₀ and puts with K ≤ 1.02·F₀ (out-of-the-money side).
4. Implied volatility by bisection on the Black-Scholes price of section 3: bracket σ ∈ [0.005, 5], stop when |price error| < 1e−6 or bracket width < 1e−6, at most 100 iterations. Quotes below intrinsic value (discounted) or at/above the no-arbitrage upper bound, and quotes without a root in the bracket, are dropped. Solutions with σ ≤ 0.0075 or σ ≥ 4.9 are dropped.
5. Where a call and a put share a strike, their implied volatilities are averaged. An expiry needs at least 4 points; the surface needs at least 2 expiries.
6. Common x-grid of 40 points (strike, or log-moneyness k = ln(K/F₀)) between the median of the expiries' lower bounds and the median of their upper bounds. Per expiry, linear interpolation in x with no extrapolation (outside its own range a cell is empty), followed by a 3-point moving average along x.
7. Calendar adjustment: for each grid column, total variance w = σ²T is forced to be non-decreasing in T by raising the later value to the earlier one. The count of adjusted cells is shown.

There is no interpolation across maturities in the computation; the chart library connects expiries and visually bridges empty cells (`connectgaps`). The hover "Option Price" is the interpolated market price, not a model re-price.

Not implemented, despite the surface being described as filtered: butterfly (convexity in strike) check, put-call parity check, bid-ask or volume/open-interest liquidity filter, a parametric fit (e.g. SVI), and any check after smoothing. The surface is not guaranteed to be free of static arbitrage.

## 9. Assumptions

Theoretical: lognormal underlying with constant σ; constant continuously compounded r and q; frictionless, continuous trading; no discrete dividends; no default or borrow cost. CRR additionally assumes the recombining tree with the parameters above. Monte Carlo and Black-Scholes price European exercise only.

Implementation: Abramowitz-Stegun CDF approximation; finite tree (n steps) and finite simulation count; calendar-day/365 time; percentage inputs divided by 100.

## 10. Validation and diagnostics — current state

- Automated tests for `src/lib/options/` are in `src/lib/options/__tests__/options.test.ts`. They cover put-call parity, finite-difference checks for selected Greeks, CRR convergence and American-vs-European ordering, implied-volatility round trips, finite/invalid input handling, and finite Monte Carlo output under a fixed test random stream. The CI result for the branch must be checked before calling these tests passed.
- No recorded independent benchmark or evidence fixture against a separate pricing library exists for any option model. Internal identities and cross-model convergence tests are not a substitute for an independent implementation benchmark.
- The source headers say the Black-Scholes and binomial modules were "ported from Python" (`pricer/blackscholes.py`, `pricer/binomial.py`); those Python files are not in this repository, so the port cannot be checked here.
- Quantitative Project Matrix: DER-001, DER-002, DER-003, DER-005, DER-009 and DER-004 are IN PROGRESS with the validation layer NOT STARTED. The validation methods listed there (unit tests, independent benchmark, numerical convergence) are planned, not performed.
- Checks still not available: an independent external pricing benchmark; unit tests for the volatility-surface strike filter and calendar adjustment; Monte Carlo standard error, confidence interval and convergence report.
- Only on-screen diagnostic: the model comparison table, plus the surface counters (IVs solved, quotes dropped, calendar fixes).

## 11. Limitations — do not rely on the output when

- Discrete dividends, term structure of rates, or a volatility smile matter for the contract: all three models use one flat σ, r and q.
- American exercise: Black-Scholes, Monte Carlo and all Greeks remain European; only the binomial price reflects early exercise.
- Exotic or path-dependent payoffs, multi-asset options, barriers, Asians, digitals: unsupported.
- Very short expiries, very small σ√T, or deep in-/out-of-the-money parameter combinations: numerical behaviour is not comprehensively tested.
- A Monte Carlo figure is needed with a stated precision: no standard error is reported and results are not repeatable.
- Implied volatilities of American-style equity options: they are solved with the European formula, with a flat user-typed r and q and a possibly stale last price.
- The surface is used as an arbitrage-free input to another model: see section 8.
- Payoff tab, multi-leg strategies: premiums of the additional legs are heuristic scalings of the headline premium (`PayoffDiagram.tsx`), not model prices at those strikes.
- Yahoo Finance data is unofficial, may be delayed, and coverage outside US listings is limited.

## 12. Reproducibility and version

- Black-Scholes, Greeks, binomial prices and implied-volatility solving are deterministic for fixed inputs. Monte Carlo is not (unseeded generator). Any result that uses an expiry date depends on the moment of calculation.
- No model version identifier, frozen data snapshot, snapshot hash or last-validated commit exists for the option models. None is claimed here.
- Academic references recorded in the Quantitative Project Matrix for these entries have not been cross-checked against this implementation in this document.

## Gaps

| Gap | Status |
|---|---|
| Unit tests and independent numerical benchmark | Not available |
| Monte Carlo seed, standard error, convergence | Not implemented |
| Butterfly / parity / liquidity checks on the surface | Not implemented |
| Original Python source of the port | Not in repository |
| Model version and data snapshot | Not defined |
