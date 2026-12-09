/**
 * Facts approved for publication in the public Methodology sections.
 *
 * The internal Quant Matrix (plans, priorities, next actions, Master references) is not part
 * of the app, so public pages must not import it. These literals are the only matrix-derived
 * values shown publicly; src/lib/quant-matrix/__tests__/matrix.test.ts fails if they drift
 * from the internal matrix. Add a value here only after it is approved for publication.
 */
export const CORRELATION_PUBLIC_FACTS = {
  validationLayer: { 'COR-001': 'COMPLETED', 'COR-002': 'COMPLETED', 'COR-003': 'COMPLETED' },
  limitations: [
    'Sample covariance is noisy when W is small relative to N (not positive definite if W ≤ N)',
    'Equal weights within the window; abrupt changes when observations leave the window',
    'Inner-join alignment: returns spanning a missing date cover a longer interval for every asset',
    'Undefined (shown as unavailable) when an asset has zero variance in the window (daily variance ≤ 1e-18)',
    'Pearson correlation captures linear dependence only; unstable in short windows',
    'Values beyond ±1 by more than 1e-12 raise an error instead of being clipped',
    'λ = 0.94 fixed (RiskMetrics), not estimated; one λ for all assets and pairs',
    'Early estimates depend on the 20-return seed covariance',
    'Zero-mean update: assumes daily mean ≈ 0',
    'Forecast quality (OOS) not evaluated here',
  ],
} as const;

export const OPTIONS_PUBLIC_FACTS = {
  validationLayer: {
    'DER-001': 'NOT STARTED', 'DER-002': 'NOT STARTED', 'DER-003': 'NOT STARTED',
    'DER-004': 'NOT STARTED', 'DER-005': 'NOT STARTED', 'DER-009': 'NOT STARTED',
  },
  status: {
    'DER-001': 'IN PROGRESS', 'DER-002': 'IN PROGRESS', 'DER-003': 'IN PROGRESS',
    'DER-004': 'IN PROGRESS', 'DER-005': 'IN PROGRESS', 'DER-009': 'IN PROGRESS',
  },
} as const;

/** "ID: value · ID: value", in the order the IDs are declared. */
export const joinFacts = (facts: Record<string, string>) =>
  Object.entries(facts).map(([id, value]) => `${id}: ${value}`).join(' · ');
