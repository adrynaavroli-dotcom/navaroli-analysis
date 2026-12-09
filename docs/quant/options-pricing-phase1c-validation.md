# Options Pricing — Phase 1C validation (CRR and Monte Carlo)

## Scope

This phase validates the existing Cox–Ross–Rubinstein tree implementation and improves the
reproducibility and statistical reporting of European Monte Carlo pricing. It does not validate
smile/surface construction, exotic payoffs or time-dependent volatility models.

## Independent reference and provenance

Reference: [anamankev/options-pricing-engine](https://github.com/anamankev/options-pricing-engine)

- Pinned source commit: `9afe48b5f71335102d30151f3c53fc190761823f`
- Declared license: MIT.
- Reference CRR API: `pricing.binomial.crr`.
- Reference Monte Carlo API: `pricing.monte_carlo.monte_carlo`, using antithetic variates.
- Reference library is installed only in the isolated CI validation job. It is not a production
  dependency and its implementation is not copied into Navaroli.

## CRR benchmark

The six fixed scenarios are shared with Phase 1A/1B. Each is priced as both a call and a put,
under European and American exercise, using 201 time steps. The independent Python fixture records
the reference results; Navaroli must match each price within an absolute tolerance of `1e-8`
currency units.

Both implementations use the CRR martingale probability

`p = (e^{(r-q)\Delta t} - d)/(u-d)`, with
`u = e^{\sigma\sqrt{\Delta t}}` and `d = 1/u`.

Navaroli evaluates the same probability through the numerically more stable identity

`p = e^{-a} \operatorname{expm1}(c+a)/(2\sinh(a))`,
where `a = sigma sqrt(dt)` and `c = (r-q)dt`.

This avoids subtracting two nearly equal exponentials for very small time steps. The probability is
still checked to lie strictly between zero and one; it is never clipped.

### QuantLib convention note

The upstream repository's reconciliation notes explain that QuantLib's
`CoxRossRubinstein` implementation uses a log-drift approximation for its up probability in the
tested setup, rather than the martingale probability written above. Consequently, raw CRR prices
from these two conventions need not match exactly. This phase compares Navaroli against the
pinned reference that uses the same martingale probability; it does not claim that every library's
CRR implementation is numerically identical.

## Monte Carlo design

Navaroli continues to simulate the exact terminal value of a risk-neutral geometric Brownian
motion in one time step. No path discretization is used. It pairs each draw `Z` with `-Z` and
discounts both European payoffs.

The independent observation is the pair-average payoff

`A = (Y(Z)+Y(-Z))/2`.

The point estimate is the sample mean of the pair averages. The standard error is their sample
standard deviation divided by the square root of the number of pairs. The displayed interval is
the normal approximation `estimate ± 1.959963984540054 × standardError`. This is a 95% normal
interval, not a guarantee of 95% coverage for small samples or highly skewed payoffs.

### Reproducibility and path count

- The UI exposes an unsigned 32-bit seed. The same seed and inputs reproduce the same estimate.
- The PRNG is used only for repeatable research runs; it is not a cryptographic random generator.
- Antithetic variates require complete pairs. If an odd count is requested, one path is dropped and
  both the requested and effective path counts are returned.
- At least four paths are required so the standard error can be estimated from at least two
  independent pair averages.
- The public Monte Carlo function retains an optional seed. Existing internal callers that omit
  the new `OptionInputs.monteCarloSeed` field use the documented default seed.

## Independent Monte Carlo comparison

For each scenario and option type, the pinned Python reference and Navaroli each run 100,000
antithetic paths. Both use a fixed recorded seed per scenario but different random-number
generators, so their paths are independent.

The acceptance statistic is

`|estimate_Navaroli - estimate_reference| /
 sqrt(SE_Navaroli^2 + SE_reference^2)`.

It must not exceed 6. Navaroli's Monte Carlo estimate is also compared with its Black–Scholes
European price and must lie within six of its own estimated standard errors. The use of a six-SE
bound makes this a reproducible cross-implementation statistical consistency check, rather than an
assertion that two different random streams should return the same price.

## Reproduction

The Phase 1C fixture is generated in CI from the same pinned upstream revision:

```bash
python -m pip install numpy==2.2.6 scipy==1.15.3 mpmath==1.3.0
python -m pip install --no-deps "git+https://github.com/anamankev/options-pricing-engine@9afe48b5f71335102d30151f3c53fc190761823f"
python validation/python/generate_options_phase1c_reference.py --output /tmp/options-phase1c-reference.json
bun validation/run-options-phase1c.ts /tmp/options-phase1c-reference.json
```

The JSON fixture is temporary and is not committed. All scenario inputs, reference code revision,
path count, seeds and thresholds are committed.

## Validation boundary and limitations

- CRR results are benchmarked for six scenarios, 201 steps, calls and puts, and both exercise
  styles. This is not a comprehensive convergence study across all step counts or parameter
  boundaries.
- Monte Carlo is statistically compared on six scenarios with 100,000 paths per option. Its
  confidence interval relies on a normal approximation and may under-cover for small samples or
  extreme payoffs.
- The seeded generator provides reproducibility, not cryptographic security.
- Original Master notes have not been consulted in this phase. External implementation checks do
  not replace academic verification against the course material.
