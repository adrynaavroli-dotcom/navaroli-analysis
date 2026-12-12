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

The Black-Scholes pricing and Greek functions reject non-finite inputs and require S, K, σ and T to be positive. The calculator also validates r, q, the exercise style, a positive integer tree step count, an integer Monte Carlo count of at least four, and an optional unsigned 32-bit Monte Carlo seed. Blank tree/simulation-count/seed fields use their documented defaults; a typed zero is rejected for the count and seed.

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

Δt = T/n, u = e^{σ√Δt}, d = 1/u, c = (r−q)Δt, a = σ√Δt. The CRR probability is p = (e^c − d)/(u − d), evaluated in code through the algebraically equivalent stable expression p = e^{−a}·expm1(c+a)/(2·sinh(a)). Per-step discount is e^{−rΔt}.

Terminal nodes: S·u^{n−i}·d^{i}, i = 0…n; payoffs max(S_T − K, 0) and max(K − S_T, 0).

Backward induction: V = e^{−rΔt}[p·V_up + (1 − p)·V_down]. With American exercise each node takes max(continuation, intrinsic value at that node), for both the call and the put. With European exercise only the continuation value is used.

Restrictions enforced by `binomialOptionPrices()`: S > 0, K > 0, σ > 0, T > 0, n > 0, and 0 < p < 1; otherwise it throws. On the page a thrown error is shown beside the Calculate control. Default n = 500; an empty field uses 500, while a typed zero, negative, fractional or non-finite value is rejected.

The Tree tab uses `buildTreeLevels()`, which repeats the same recursion for a small number of display steps chosen in that tab. It checks finite inputs, positive S, K, σ and T, a positive integer step count, and 0 < p < 1. The displayed tree is a separate, coarser tree and its root value is not the n-step price in the Summary.

## 5. Monte Carlo (European only, DER-009) — `monte-carlo.ts`

Terminal value under risk-neutral geometric Brownian motion, simulated in one exact step (no intermediate path):

S_T = S·exp[(r − q − σ²/2)T + σ√T·Z], Z ~ N(0, 1)

Antithetic variates: each draw Z is used as Z and −Z. With requested count M, the code runs ⌊M/2⌋ independent pairs and averages over 2⌊M/2⌋ paths (an odd M loses one simulation). The independent observations are pair-average discounted payoffs A = (Y(Z)+Y(−Z))/2. The same pairs price the call and the put:

C ≈ mean[A_call], P ≈ mean[A_put]

Random numbers: Box-Muller transform (cosine branch). The function accepts an optional unsigned 32-bit seed; a supplied seed uses a deterministic Mulberry32 stream. The Options Pricing page exposes the seed, defaulting to 20261208, and passes it to the calculator. Thus repeated page calculations with the same inputs and seed reproduce the same results. Direct calls to `mcEuropeanPrices()` without a seed remain unseeded. The generator is for repeatable research, not cryptographic use. Default M = 25,000; blank count and seed fields use their defaults. The page and function require an integer path count of at least 4. For odd M, one requested path is unused and both requested and effective path counts are returned.

Statistics: the sample mean is calculated from the pair-average observations. Standard error is the sample standard deviation of those pair averages divided by the square root of the number of pairs. The page reports the normal-approximation 95% interval estimate ± 1.959963984540054 × standard error. This interval is an asymptotic diagnostic, not a coverage guarantee for small samples or highly skewed payoffs.

## 6. Which model is shown as the headline price — `index.ts`

| Exercise style | Headline ("effective") model | Other rows |
|---|---|---|
| European | Black-Scholes | Monte Carlo European, Binomial CRR (European recursion) |
| American | Binomial CRR with early exercise | Black-Scholes and Monte Carlo, both labelled "European (proxy)" |

The exercise style is pre-selected from the asset type and ticker suffix (`inferExerciseStyle()` in `AssetTypeSelector.tsx`) and can be overridden by the user. That pre-selection is a heuristic, not contract data. The Compare tab shows each model's percentage difference from the headline model; it is a display, not a pass/fail test.

## 7. Inputs: user-entered versus market-fetched

| Input | Source |
|---|---|
| S, K, r, q, σ, expiry date, exercise style, binomial steps, MC simulations, MC seed | Typed by the user (defaults: 100, 105, 5%, 0%, 25%, no expiry date / T = 0.25, European, 500, 25,000, 20261208) |
| S | Typed, or filled by "Fetch" with `currentPrice` from `fetch-stock-data` (Yahoo Finance) |
| K, expiry, σ via "Apply" in the Market Data panel | Strike and expiry of the selected Yahoo Finance contract, and Yahoo's own reported implied volatility for it (`fetch-options-chain`). That implied volatility is not computed by this application. |
| σ via realized volatility in the Market Data panel | Realized volatility from `fetch-historical-volatility` (1-year request); method documented in `docs/quant/market-data.md` and the Volatility pages |
| r and q | Never fetched. No rate curve and no dividend schedule are used. |

The volatility smile chart in the Market Data panel (DER-004) plots Yahoo's reported implied volatility by strike for one expiry, keeping contracts with reported IV > 0.1% and volume > 0. No solving, interpolation, smoothing or arbitrage check is applied to it.

## 8. Market-implied volatility and the 3D surface (DER-003, DER-005)

### 8.1 Data source and quote convention

The fetch-vol-surface Edge Function retrieves the first eight available Yahoo Finance expirations. Time to expiry is calculated from the expiry timestamp using calendar days / 365; no exchange-specific exercise, settlement or day-count calendar is applied.

For the surface, only a valid two-sided market is accepted: bid > 0, ask > 0, ask >= bid, and mid = (bid + ask) / 2. Relative spread = (ask - bid) / mid must be <= 75%. A last traded price is not substituted when a valid two-sided market is unavailable. The 75% threshold is an initial configurable project default, not a numerical threshold prescribed by the Master source note and not a universal liquidity standard. Yahoo volume and open interest are retained as diagnostics, but this phase does not yet impose separate minimum volume/open-interest thresholds or quote-age limits.

### 8.2 Market-implied forward from put-call parity

For matched European call and put quotes at the same strike and expiry:

C(K,T) - P(K,T) = D(0,T) [F(0,T) - K]

With a flat, continuously compounded rate D(0,T) = exp(-rT). Therefore:

F_hat(K,T) = K + exp(rT) [C_mid(K,T) - P_mid(K,T)]

The builder matches valid two-sided call/put mid quotes by expiry and strike, computes the strike-level forward, ranks pairs by absolute relative distance |K / S - 1|, and takes the median of up to the five nearest matched pairs. At least three valid matched pairs are required for an expiry. The median absolute deviation (MAD), pair count and pair-level forwards are returned as diagnostics. A missing or unstable forward does not silently fall back to the theoretical spot/carry forward; that expiry is excluded.

The theoretical comparison is F_theoretical = S exp[(r-q)T]. The implied carry reported for context is q_hat = r - ln(F_hat / S) / T. It is a market-implied carry residual, not necessarily a forecast of the physical dividend yield. It may also reflect funding, borrow, early-exercise, quote and microstructure effects.

### 8.3 Black-76 implied volatility

For a forward F, strike K, continuously compounded rate r, volatility sigma and maturity T:

d1 = [ln(F/K) + (sigma^2/2)T] / (sigma sqrt(T))
d2 = d1 - sigma sqrt(T)

C = exp(-rT) [F N(d1) - K N(d2)]
P = exp(-rT) [K N(-d2) - F N(-d1)]

The market IV is the positive sigma solving Black76(F,K,r,sigma,T,type) - mid_market = 0. The solver uses bisection on sigma in [1e-4, 5], tolerance 1e-6 (price error or bracket width), and at most 100 iterations. It first checks discounted no-arbitrage bounds: call exp(-rT) max(F-K,0) <= C < exp(-rT) F; put exp(-rT) max(K-F,0) <= P < exp(-rT) K.

Prices outside the bounds, or without a bracketed root, are rejected. The implementation uses the existing normal-CDF approximation via the forward identity with BSM: Black76(F,K,r,sigma,T) = exp(-rT) times BSM(F,K,0,0,sigma,T).

### 8.4 OTM selection, log-moneyness and surface

Only the strictly out-of-the-money side is used: put when K < F_hat; call when K >= F_hat. This avoids using both sides of the same strike as separate observations. For each accepted quote k = ln(K / F_hat) and w(k,T) = sigma_impl(k,T)^2 T.

The existing Phase 1D processing remains: duplicate and inconsistent-expiry screening; vertical-spread price monotonicity screen; no-extrapolation linear interpolation per expiry; centred three-point smoothing; and non-decreasing total variance on a common fixed-k grid. The 3D display can use strike or log-moneyness. The forward, theoretical-forward comparison, implied carry, selected pair count and MAD are displayed by expiry.

### 8.5 Explicit methodological limits

The market-forward / Black-76 step assumes European put-call parity. Yahoo single-stock options may be American-style; early-exercise premia, discrete dividends, hard-to-borrow effects or mismatched settlement conventions can bias the estimated forward. Results should not be treated as exchange-calibrated forwards.

This phase does not yet implement a term structure of discount factors or a collateral-consistent discount curve; exchange-specific day count, calendars or exact exercise/settlement cut-offs; quote timestamp/freshness checks or dedicated volume/open-interest minimums; weighted forward estimation, robust outlier winsorisation or a full pair-level dispersion gate beyond MAD reporting; butterfly convexity, density positivity or full static-arbitrage projection; parametric SVI calibration or repricing metrics; or a smooth maturity interpolation or an arbitrage-free surface guarantee.

The calendar total-variance correction is an approximate grid adjustment, not an arbitrage-free projection. This phase is a market-data research implementation, not a production volatility surface or a trading/risk system.

## 9. Assumptions

Theoretical: lognormal underlying with constant σ; constant continuously compounded r and q; frictionless, continuous trading; no discrete dividends; no default or borrow cost. CRR additionally assumes the recombining tree with the parameters above. Monte Carlo and Black-Scholes price European exercise only.

Implementation: Abramowitz-Stegun CDF approximation; finite tree (n steps) and finite simulation count; calendar-day/365 time; percentage inputs divided by 100.

## 10. Validation and diagnostics — current state

- Automated option-model tests are in `src/lib/options/__tests__/options.test.ts`; surface-specific tests are in `src/lib/options/__tests__/vol-surface.test.ts`. The latter cover IV recovery, malformed and crossed quotes, duplicate contracts, inconsistent T within an expiry, vertical-spread monotonicity, no-extrapolation behaviour and calendar total variance at fixed log-moneyness.
- Phase 1A/1B and 1C independent CI reference jobs use `anamankev/options-pricing-engine` pinned at commit `9afe48b5f71335102d30151f3c53fc190761823f` (MIT). Phase 1A/1B compares European BSM prices, selected Greeks and IV; Phase 1C compares CRR prices and independent antithetic MC estimates. These fixed-grid checks are not a universal proof of model correctness.
- Phase 1D adds a separate synthetic reference generated in Python using NumPy and SciPy's `scipy.special.ndtr`. It compares recovered IVs, unique point counts, invalid/duplicate and vertical-spread rejection counts, and calendar total variance. The fixture includes a baseline smile input and a deliberately decreasing total-variance term structure.
- Phase 1D independent benchmark passed on 10 December 2026 in PR #4 workflow run `48514419514` (attempt 2), commit `06942ca6292e263519be58b5e2faabc8f9fc08e5`: 2 synthetic scenarios, 28 IV comparisons, maximum absolute IV error `6.875395775485238e-7` against `2e-5`, and 39 maximum calendar-adjusted nodes. The same run passed TypeScript, 333/333 Vitest tests (including 11 surface tests), the existing regression benchmarks and the production build. The initial run attempt had a transient Supabase test-container port conflict; rerunning only that failed job succeeded. See `docs/quant/options-pricing-phase1d-validation.md` for fixture design and tolerances.
- The source headers say the Black-Scholes and binomial modules were "ported from Python" (`pricer/blackscholes.py`, `pricer/binomial.py`); those Python files are not in this repository, so the port cannot be checked here.
- Quantitative Project Matrix statuses are not changed by this phase. DER-001, DER-002, DER-003, DER-005, DER-009 and DER-004 remain in their matrix-recorded states until validation evidence is reviewed.
- Checks still not available: empirical Monte Carlo confidence-interval coverage across repeated seeds; broad CRR convergence across many step counts and parameter-boundary cases; butterfly convexity, put-call parity, quote freshness/liquidity and parametric SVI validation.
- On-screen diagnostics distinguish invalid/duplicate quotes, vertical-spread rejections, wing/moneyness exclusions, IV-solver exclusions, solved unique strikes and calendar adjustments.

## 11. Limitations — do not rely on the output when

- Discrete dividends, term structure of rates, or a volatility smile matter for the contract: all three models use one flat σ, r and q.
- American exercise: Black-Scholes, Monte Carlo and all Greeks remain European; only the binomial price reflects early exercise.
- Exotic or path-dependent payoffs, multi-asset options, barriers, Asians, digitals: unsupported.
- Very short expiries, very small σ√T, or deep in-/out-of-the-money parameter combinations: numerical behaviour is not comprehensively tested.
- The displayed Monte Carlo interval is interpreted as a guaranteed 95% coverage interval: it is a normal approximation and may under-cover for small samples or highly skewed payoffs.
- Yahoo single-stock options may be American-style: the market-forward estimate relies on European put-call parity and can be biased by early exercise, discrete dividends, borrow/funding or settlement differences. The surface also assumes a flat continuously compounded rate and calendar-days/365 maturity.
- The surface is used as an arbitrage-free input to another model: see section 8.
- Payoff tab, multi-leg strategies: premiums of the additional legs are heuristic scalings of the headline premium (`PayoffDiagram.tsx`), not model prices at those strikes.
- Yahoo Finance data is unofficial, may be delayed, and coverage outside US listings is limited.

## 12. Reproducibility and version

- Black-Scholes, Greeks, binomial prices and implied-volatility solving are deterministic for fixed inputs. On the Options Pricing page, Monte Carlo is deterministic for fixed inputs and seed; direct calls to the optional-seed function without a seed remain unseeded. Any result that uses an expiry date depends on the moment of calculation.
- No model version identifier, frozen data snapshot, snapshot hash or last-validated commit exists for the option models. None is claimed here.
- Academic references recorded in the Quantitative Project Matrix for these entries have not been cross-checked against this implementation in this document.

## Gaps

| Gap | Status |
|---|---|
| Options unit tests | Added; PR CI result pending review |
| Empirical Monte Carlo interval coverage study | Not implemented |
| Butterfly convexity, density positivity, quote freshness and volume/open-interest thresholds | Not implemented |\n| SVI calibration and model repricing | Not implemented |
| SVI calibration and model repricing | Not implemented |
| Original Python source of the port | Not in repository |
| Model version and data snapshot | Not defined |
