# Options Pricing — Phase 1E market-forward / Black-76 validation

## Objective

Add the market-implied forward and Black-76 layer to the existing Phase 1D surface while preserving its quote identity controls, vertical-spread screen, no-extrapolation interpolation and fixed-log-moneyness calendar-variance adjustment.

This phase does not implement SVI calibration or a complete arbitrage-free projection. Those remain explicit later tasks.

## Methodology source

Based on the IEB Quantitative Finance Master source note "La génesis de la superficie de volatilidad": European put-call parity and forward estimation by strike; robust expiry-level median of near-ATM matched pairs; Black-76 inversion from market mids; strict OTM selection; log-moneyness and total variance; calendar total-variance diagnostics.

The implementation choices are: five nearest matched strikes at most; three valid matched pairs minimum; median absolute deviation (MAD) reported; relative spread threshold 75% (an initial project default selected for this implementation; the source note does not prescribe a numerical threshold); bisection root solver on [1e-4, 5] with 1e-6 tolerance.

## Forward estimate

For matched call and put at strike K and expiry T: F_hat(K,T) = K + exp(rT) * [C_mid(K,T)-P_mid(K,T)].

The expiry-level estimate is the median of up to five valid matched strikes nearest spot. At least three pairs are required. No theoretical-forward fallback is used if this minimum cannot be met. The theoretical forward S exp((r-q)T) is displayed only as a comparison. The displayed implied carry r - ln(F_hat/S)/T is an implied residual, not a physical dividend forecast.

## Black-76 inversion

d1 = [ln(F/K) + sigma^2 T / 2] / (sigma sqrt(T)); d2 = d1 - sigma sqrt(T).

Call = exp(-rT)[F N(d1)-K N(d2)]; Put = exp(-rT)[K N(-d2)-F N(-d1)].

Market IV is the positive sigma whose Black-76 price matches the valid two-sided bid-ask mid. Discounted intrinsic and upper bounds are checked before bisection. The solver rejects a quote if the price is outside bounds or no root is bracketed.

Black-76 is implemented as exp(-rT) times the existing tested BSM kernel evaluated at S=F, r=q=0. This uses the identity between BSM and Black-76 under F = S exp((r-q)T); separate tests check the identity.

## Quote filtering and surface

1. Preserve Phase 1D identity and expiry-time checks; remove all duplicate copies before deriving expiry T.
2. Require positive bid and ask, ask >= bid and relative spread <= 75%; use mid only; do not substitute the last price.
3. Match call and put mid quotes by strike and estimate F.
4. Require at least three valid pairs and use a median of up to five near-ATM pairs.
5. Apply the existing vertical-spread monotonicity screen.
6. Retain strict OTM options only: put K < F, call K >= F.
7. Invert Black-76, compute k = ln(K/F) and w = sigma^2 T.
8. Preserve Phase 1D interpolation, no extrapolation, three-point smoothing and fixed-k non-decreasing calendar total variance adjustment.

## Synthetic validation

CI creates a Python/SciPy fixture using scipy.special.ndtr, not the TypeScript normal CDF. It contains two market-forward scenarios with two maturities each, deliberately distinct market and theoretical forwards, a wide-spread quote and a crossed quote, OTM and ITM calls/puts around the estimated market forward, a baseline term structure and a calendar-stress term structure.

The TypeScript runner checks exact invalid/wide-spread and accepted-point counts, market-forward recovery by expiry, Black-76 implied-volatility recovery, model repricing back to the observed synthetic mid, strict OTM selection and fixed-log-moneyness non-decreasing total variance. A pass establishes agreement for the finite synthetic scenarios only; it is not evidence that live Yahoo quotes are European, current, liquid or arbitrage-free.

## Limitations

- Yahoo Finance is unofficial and data may be delayed or incomplete.
- Put-call parity is exact under European exercise assumptions. American-style single-stock options can include early-exercise premia; discrete dividends, borrow, funding, contract settlement and quote timing mismatches can contaminate the implied forward.
- Flat continuously compounded r is still used; no discount curve is bootstrapped.
- Time-to-expiry remains calendar-days/365 using the provider expiry timestamp; no exchange calendar or precise exercise cut-off is applied.
- 75% relative spread is a configurable threshold, not a calibrated liquidity boundary. No quote-age or minimum volume/open-interest threshold is applied yet.
- The median estimator and MAD diagnostic are robust summaries, not a full robust regression or confidence interval.
- The vertical-spread screen checks monotonicity only. Butterfly convexity, risk-neutral density positivity and complete static-arbitrage constraints are not implemented.
- Calendar grid monotonisation is approximate; it is not a full arbitrage-free projection.
- SVI, parameter constraints, fit diagnostics, model repricing errors and cross-maturity parametric consistency remain Phase 1F.

## Matrix and release status

No Quantitative Project Matrix status is changed by this PR. No merge, publication or deployment is performed by this branch.
