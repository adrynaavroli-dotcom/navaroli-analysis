import type { ReactNode } from 'react';
import { quantitativeProjectMatrix } from '@/lib/quant-matrix/data';
import { MethodologySection } from './MethodologySection';

const MODEL_IDS = ['DER-001', 'DER-002', 'DER-003', 'DER-004', 'DER-005', 'DER-009'];
const models = quantitativeProjectMatrix.filter(({ id }) => MODEL_IDS.includes(id));

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="space-y-1">
    <h5 className="font-medium text-foreground">{title}</h5>
    {children}
  </div>
);
const List = ({ items }: { items: ReactNode[] }) => (
  <ul className="list-disc space-y-1 pl-5">{items.map((item, i) => <li key={i}>{item}</li>)}</ul>
);

/**
 * Presentation only. Text mirrors docs/quant/options-pricing.md, which describes the code in
 * src/lib/options/ as implemented; it is not a validation record. Layer status is read from the
 * Quant Matrix so this section never asserts more validation than is recorded there.
 */
export function OptionsPricingMethodology() {
  return <MethodologySection
    title="Methodology"
    objective="Value European and American vanilla calls and puts on one underlying with three models side by side (Black-Scholes closed form, CRR binomial tree, Monte Carlo), report analytic Black-Scholes Greeks, and display an implied-volatility surface from a live option chain. Intended for education and model comparison; not a trading, hedging or risk-reporting system."
    formulas={[
      { label: 'Notation', expr: 'S spot · K strike · r risk-free rate · q dividend yield · σ volatility · T years to expiry · N, φ standard normal CDF, PDF', note: 'r, q and σ are typed in percent and divided by 100; inside the models they are flat, continuously compounded annual decimals.' },
      { label: 'Black-Scholes d₁, d₂', expr: 'd₁ = [ln(S/K) + (r − q + σ²/2)T] / (σ√T)     d₂ = d₁ − σ√T' },
      { label: 'Black-Scholes call and put (European, continuous dividend yield)', expr: 'C = S e^(−qT) N(d₁) − K e^(−rT) N(d₂)     P = K e^(−rT) N(−d₂) − S e^(−qT) N(−d₁)' },
      { label: 'Normal CDF approximation', expr: 'N(x) ≈ 1 − φ(x)(b₁k + b₂k² + b₃k³ + b₄k⁴ + b₅k⁵),  k = 1/(1 + 0.2316419x),  x ≥ 0;  N(x) = 1 − N(−x),  x < 0', note: 'Abramowitz & Stegun 26.2.17. Published error bound |ε| < 7.5·10⁻⁸; not re-measured in this repository.' },
      { label: 'Delta and gamma (per 1 unit of spot)', expr: 'Δ_call = e^(−qT) N(d₁)     Δ_put = e^(−qT)(N(d₁) − 1)     Γ = e^(−qT) φ(d₁) / (Sσ√T)' },
      { label: 'Vega (per 1 volatility point)', expr: 'ν = S e^(−qT) φ(d₁) √T / 100' },
      { label: 'Theta (per calendar day)', expr: 'Θ_call = [−S e^(−qT) φ(d₁)σ/(2√T) − rK e^(−rT) N(d₂) + qS e^(−qT) N(d₁)] / 365     Θ_put = [−S e^(−qT) φ(d₁)σ/(2√T) + rK e^(−rT) N(−d₂) − qS e^(−qT) N(−d₁)] / 365' },
      { label: 'Rho (per 1 percentage point of r)', expr: 'ρ_call = K e^(−rT) T N(d₂) / 100     ρ_put = −K e^(−rT) T N(−d₂) / 100', note: 'All Greeks are the European Black-Scholes sensitivities, also when the exercise style is American.' },
      { label: 'CRR binomial tree', expr: 'Δt = T/n     u = e^(σ√Δt)     d = 1/u     p = (e^((r−q)Δt) − d)/(u − d)     V = e^(−rΔt)[p·V_up + (1 − p)·V_down]', note: 'Terminal nodes S·u^(n−i)·d^i with payoffs max(S_T − K, 0) and max(K − S_T, 0). American exercise: each node takes max(continuation, intrinsic), for calls and puts. European: continuation only.' },
      { label: 'Monte Carlo (European only)', expr: 'S_T = S·exp[(r − q − σ²/2)T + σ√T·Z],  Z ~ N(0,1)     C ≈ e^(−rT)·mean[max(S_T − K, 0)]     P ≈ e^(−rT)·mean[max(K − S_T, 0)]', note: 'Exact one-step terminal GBM; no intermediate path. Antithetic pairs (Z, −Z) are sampled and statistics use the pair-average payoff as the independent observation.' },
      { label: 'Black-76 on the market-implied forward', expr: 'd₁ = [ln(F/K) + σ²T/2] / (σ√T)     d₂ = d₁ − σ√T     C = e^(−rT)[F N(d₁) − K N(d₂)]     P = e^(−rT)[K N(−d₁) − F N(−d₂)]' },
      { label: 'Forward from European put-call parity', expr: 'F̂(K,T) = K + e^(rT)[C_mid(K,T) − P_mid(K,T)]     F̂_T = median of up to 5 nearest matched strikes', note: 'At least three valid two-sided call/put pairs are required. The theoretical comparison remains F = S e^((r−q)T).' },
      { label: 'Market implied volatility and surface', expr: 'solve Black76(F̂,K,r,σ,T,type) − mid_market = 0     k = ln(K/F̂)     w = σ²T', note: 'Bisection on σ ∈ [1e−4, 5], price/bracket tolerance 1e−6, at most 100 iterations. Only the strict OTM option is retained: put if K < F̂, call if K ≥ F̂.' },
    ]}
    data={<div className="space-y-3">
      <Group title="Entered by the user">
        <p>Strike, risk-free rate, dividend yield, volatility, expiry date, exercise style, binomial steps, Monte Carlo simulations and a 32-bit Monte Carlo seed (default 20261208). The rate and dividend yield are never fetched; no rate curve or dividend schedule is used.</p>
      </Group>
      <Group title="Fetched from the market (Yahoo Finance)">
        <List items={[
          'Spot: current price returned by the "Fetch" button.',
          'Market Data panel, "Apply": strike and expiry of the selected contract and Yahoo\'s own reported implied volatility for it. That implied volatility is not computed by this application.',
          'Market Data panel, realized volatility: from the historical-volatility function (1-year request).',
          'Volatility smile chart: Yahoo\'s reported implied volatility by strike for one expiry, keeping contracts with reported IV above 0.1% and volume above 0. No solving, interpolation, smoothing or arbitrage check is applied to it.',
          '3D surface: option chains for at most the first 8 listed expirations. Only valid two-sided bid/ask mids are used; quotes with a relative spread above 75% are excluded and last traded prices are not substituted. The forward is estimated per expiry from matched call/put mids. Live snapshot; no timestamp, staleness check or stored copy.',
        ]} />
      </Group>
      <Group title="Conventions">
        <List items={[
          'Time to expiry: T = (expiry − now) / 365 calendar days, intraday fraction included. With no expiry date entered, T = 0.25. No business-day or trading calendar.',
          'Vega per 1 volatility point, rho per 1 percentage point of rate, theta per calendar day (annual theta / 365); delta and gamma unscaled.',
          'Exercise style is pre-selected from asset type and ticker suffix as a heuristic, not from contract data, and can be overridden.',
        ]} />
      </Group>
    </div>}
    assumptions={<div className="space-y-3">
      <Group title="Theoretical model">
        <p>Lognormal underlying with constant volatility; constant continuously compounded rate and dividend yield; frictionless continuous trading; no discrete dividends, default or borrow cost. Black-Scholes and Monte Carlo price European exercise only; the CRR tree is recombining with the factors above.</p>
      </Group>
      <Group title="Numerical approximations">
        <p>Polynomial normal CDF; finite tree (n steps); finite simulation count; bisection tolerance 1e−6 for implied volatility; linear interpolation and a 3-point moving average on the surface.</p>
      </Group>
    </div>}
    procedure={<div className="space-y-3">
      <Group title="Headline price">
        <p>European style: Black-Scholes is the headline; Monte Carlo and the binomial tree (European recursion) are shown for comparison. American style: the binomial tree with early exercise is the headline; Black-Scholes and Monte Carlo are shown as "European (proxy)". The Compare tab reports each model's percentage difference from the headline; it is a display, not a pass/fail test.</p>
      </Group>
      <Group title="Binomial tree">
        <p>Default 500 steps. The calculator requires finite numerical inputs, positive S, K, σ and T, a positive integer step count, and a valid risk-neutral probability 0 &lt; p &lt; 1; invalid input displays a validation error beside Calculate. The Tree tab draws a separate, coarser tree with its own positive integer step count and the same probability check, so its root is not the headline n-step price.</p>
      </Group>
      <Group title="Monte Carlo">
        <p>Default 25,000 simulations. The page exposes an unsigned 32-bit seed (default 20261208) and supplies it to the Monte Carlo engine; fixed inputs and a fixed seed reproduce the same result. Normal draws use a Box-Muller transform; a seeded page calculation uses a deterministic Mulberry32 stream. The random generator is intended for reproducible numerical work, not cryptographic use. The estimator pairs Z and −Z. The independent observations are the pair-average discounted payoffs; standard error is their sample standard deviation divided by the square root of the number of pairs. The page shows a 95% normal-approximation interval, not a guarantee of 95% coverage. Counts must be integers of at least 4; an odd requested count uses 2⌊M/2⌋ paths, so the unused path is shown in the effective count.</p>
      </Group>
      <Group title="3D implied-volatility surface, in order">
        <ol className="list-decimal space-y-1 pl-5">
          <li>Group contracts by expiry, remove duplicate same-side contracts and quotes with inconsistent time-to-expiry.</li>
          <li>Require positive two-sided bid and ask, non-crossed market and mid = (bid + ask)/2. Exclude relative bid-ask spreads above 75%; never substitute last traded price for a missing two-sided market.</li>
          <li>Match call/put quotes at equal strikes. Estimate F̂(K,T) = K + e^(rT)(C_mid − P_mid); use the median of up to five matched strikes nearest spot and require at least three valid pairs. Expiries without this minimum are excluded and diagnosed.</li>
          <li>Calculate market IV by inverting Black-76 with the estimated forward. Check discounted call/put no-arbitrage bounds and require a bracketed root on σ ∈ [1e−4, 5].</li>
          <li>Retain only strict OTM quotes: puts K &lt; F̂ and calls K ≥ F̂. Calculate k = ln(K/F̂) and w = σ²T.</li>
          <li>Apply the existing vertical-spread monotonicity screen (not a butterfly-convexity proof). Require at least four unique strikes per expiry and at least two expiries.</li>
          <li>Build a 40-point common grid, interpolate linearly without extrapolation, and smooth each expiry slice with a centred 3-point moving average.</li>
          <li>On a common fixed-k grid, make w(k,T) non-decreasing across available maturities. This is an approximate grid adjustment, not a complete arbitrage-free projection.</li>
        </ol>
        <p>No interpolation across maturities is computed. Empty grid cells are not connected in the chart. The hover "Option Price" is an interpolated OTM market quote, not a model re-price. Yahoo option quotes may be stale or illiquid; no freshness or liquidity filter is applied.</p>
      </Group>
      <p>Computations reside in src/lib/options/ and the data functions, not in this methodology section.</p>
    </div>}
    validation={<div className="space-y-2">
      <p>Matrix-recorded validation layer (not a new validation run): {models.map(m => `${m.id}: ${m.layers.validation}`).join(' · ')}. Model status: {models.map(m => `${m.id}: ${m.status}`).join(' · ')}.</p>
      <p>Matrix-recorded validation layer (shown above) is not being changed by this implementation. Independent CI benchmarks are configured against the pinned MIT-licensed `anamankev/options-pricing-engine` reference: Phase 1A/1B covers European BSM prices, selected Greeks and IV; Phase 1C covers CRR on six fixed scenarios (calls/puts, European/American) and independent antithetic MC estimates compared using combined standard errors. These fixed-grid checks are numerical evidence, not a universal proof of model correctness.</p>
      <p>Phase 1D adds surface-specific tests for quote validation, duplicate handling (including duplicates reporting different times to expiry), vertical-spread monotonicity, no-extrapolation and calendar total variance at fixed log-moneyness. Its independent SciPy benchmark passed on 10 December 2026: 28 IV comparisons over two scenarios, maximum absolute IV error 6.8754e-7 against a 2e-5 tolerance. On commit `06942ca6292e263519be58b5e2faabc8f9fc08e5`, the full CI attempt passed, including TypeScript, 333/333 Vitest tests and production build. Quantitative Project Matrix statuses are unchanged; remaining model-validation limitations are listed below.</p>
      <p>Still outstanding: empirical Monte Carlo interval coverage across repeated seeds; broader CRR convergence across step counts and parameter boundaries; butterfly convexity, put-call parity, quote freshness/liquidity and parametric SVI calibration.</p>
      <p>On-screen diagnostics include the model comparison table, MC standard errors and 95% normal-approximation intervals, effective/requested path counts and seed, plus surface counters.</p>
    </div>}
    limitations={<List items={[
      'One flat σ, r and q in all three models: unreliable when discrete dividends, the term structure of rates or the volatility smile matter.',
      'American exercise: only the binomial price reflects early exercise; Black-Scholes, Monte Carlo and every Greek remain European.',
      'Unsupported: exotic or path-dependent payoffs, barriers, Asians, digitals, multi-asset options.',
      'Very short expiries, very small σ√T, or deep in-/out-of-the-money combinations: numerical behaviour is not comprehensively tested.',
      'Monte Carlo 95% intervals are normal approximations and may under-cover for small samples or highly skewed payoffs; the seeded generator is reproducible but not cryptographically secure.',
      'Surface: the European put-call parity forward may be biased for American-style single-stock options, discrete dividends, borrow/funding or settlement mismatches. The rate is flat and maturity uses calendar-days/365.',
      'Surface: market forward estimation uses European put-call parity, which may be biased for American-style single-stock options, discrete dividends or settlement mismatches. The 75% relative-spread limit is an initial project default (not specified numerically in the Master note); no quote-age or minimum volume/open-interest filter is applied. Vertical-spread monotonicity does not test butterfly convexity or density positivity. There is no SVI fit, repricing validation or full static-arbitrage projection. Calendar grid adjustment does not guarantee an arbitrage-free surface.',
      'Payoff tab, multi-leg strategies: premiums of the additional legs are heuristic scalings of the headline premium, not model prices at those strikes.',
      'Yahoo Finance data is unofficial, may be delayed, and coverage outside US listings is limited.',
    ]} />}
    version={<div className="space-y-2">
      <p>Model IDs: {MODEL_IDS.join(' / ')}. Technical document: docs/quant/options-pricing.md. Code: src/lib/options/.</p>
      <p>Deterministic for fixed inputs: Black-Scholes, Greeks, binomial prices and implied-volatility solving. Monte Carlo on the Options Pricing page is reproducible for fixed inputs and seed; direct function calls without the optional seed remain unseeded. Any result using an expiry date depends on the moment of calculation; market-fetched values are live snapshots.</p>
      <p>No model version identifier, frozen data snapshot, snapshot hash or last-validated commit exists for the option models; none is claimed. Academic references listed in the Quant Matrix have not been cross-checked against this implementation here.</p>
    </div>}
  />;
}
