import { quantitativeProjectMatrix } from '@/lib/quant-matrix/data';
import { MethodologySection } from './MethodologySection';

const models = quantitativeProjectMatrix.filter(({ id }) => ['COR-001', 'COR-002', 'COR-003'].includes(id));

/** Text sourced from docs/quant/correlation-engine.md and the corresponding matrix entries. */
export function CorrelationMethodology() {
  return <MethodologySection
    title="4. Methodology"
    objective="Estimate trailing covariance and linear co-movement on aligned daily log returns for portfolio management and market-risk analytics."
    formulas={[
      { label: 'Rolling sample covariance', expr: 'Σ̂_t = (1/(W−1)) Σ_{j=t−W+1…t} (r_j − r̄_t)(r_j − r̄_t)ᵀ', note: 'r_j is the vector of daily log returns; r̄_t is its in-window mean. W is the trailing window (20, 60 or 120 observations). Σ̂_t is daily covariance.' },
      { label: 'Pearson correlation', expr: 'ρ̂_ij,t = Σ̂_ij,t / √(Σ̂_ii,t Σ̂_jj,t)', note: 'i and j identify assets. Correlation is dimensionless. Daily variance ≤ 1e−18 makes the corresponding correlation unavailable.' },
      { label: 'EWMA covariance', expr: 'Σ_t = λ Σ_{t−1} + (1−λ) r_{t−1} r_{t−1}ᵀ', note: 'λ = 0.94, fixed. Seed: sample covariance of the first 20 returns. Estimate at t uses returns through t−1.' },
      { label: 'Annualization', expr: 'Σ_annual = 252 · Σ_daily', note: 'The covariance display toggle changes scaling, not correlation.' },
    ]}
    data="Yahoo Finance daily closes for 2–6 assets. Prices are joined on common dates before the Returns Engine computes log returns; no forward-fill. The Assets & window panel shows the price field per asset, dropped dates and quality flags."
    assumptions="Rolling covariance demeans each window and uses W−1. EWMA uses a zero-mean outer product without demeaning in the recursion, one fixed decay for all assets, and a 20-return sample-covariance seed. Pearson measures linear dependence."
    procedure="Returns Engine alignment → rollingCovariance() or ewmaCovariance() → covToCorr() → matrices and pairSeries(). Rolling estimates use W returns through t; warm-up is unavailable for the first W−1 return dates. EWMA uses previous-date returns after its seed. Computations reside in src/lib/correlation/, not in this methodology section."
    validation={<div className="space-y-2">
      <p>Matrix-recorded layer status (not a new validation run): {models.map(m => `${m.id}: ${m.layers.validation}`).join(' · ')}.</p>
      <p>Rolling: synthetic pandas reference, hand-checkable matrices, perfect ±1, zero variance, warm-up, symmetry, bounds and no-look-ahead tests. EWMA: independent NumPy closed-form weighted sum, diagonal agreement with VOL-002, positive definiteness, timing and hand-checkable cases. These checks do not establish predictive performance on live data.</p>
      <p>Recorded evidence: phase4-results.json and cor003-results.json under src/lib/validation/evidence/. Suites: phase4.ts and cor003.ts. Correlation breaches beyond ±1 by more than 1e−12 raise an error, rather than being clipped.</p>
    </div>}
    limitations={<ul className="list-disc space-y-1 pl-5">{models.flatMap(m => m.limitations ?? []).map(text => <li key={text}>{text}</li>)}</ul>}
    version={<div className="space-y-2">
      <p>Model IDs: COR-001 / COR-002 / COR-003. Specification: docs/quant/correlation-engine.md. Independent references: validation/python/benchmark_phase4.py and benchmark_cor003.py.</p>
      <p>COR-003 academic source remains to verify. A methodology-wide implementation version, live snapshot hash and last validated commit are not documented here.</p>
    </div>}
  />;
}
