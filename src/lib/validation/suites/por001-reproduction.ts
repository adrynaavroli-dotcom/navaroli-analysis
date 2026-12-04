/** Cross-runtime comparison of the complete POR-001 observed record, excluding only run metadata. */
export interface ReproductionDifference { path: string; expected: unknown; actual: unknown }

export interface Por001CompareOptions {
  /** Absolute tolerance for floating-point numbers (0 = exact IEEE equality). */
  numericAbs?: number;
}

const EXACT_INTEGER_KEYS = new Set([
  'index', 'origins', 'converged', 'failed', 'n', 'priceRows', 'window', 'rebalance', 'minOrigins',
  'scheduled', 'completed', 'insolvent', 'numericallyUnstable', 'noPortfolio', 'terminated',
  'rebalanced', 'held', 'volBlocks', 'meanRealizedVolN', 'blocks', 'originIndex',
]);

/**
 * The GMV engine uses IEEE arithmetic (+−×÷, √) with fixed summation order.
 * Only run metadata ($.evaluatedAt, $.runtimeMs) is volatile.
 * Structural values, states, dates and integer counts always compare exact.
 * Floating-point leaves compare exact by default (same-runtime) or within
 * an explicit named tolerance (numericAbs) for cross-runtime / version checks.
 */
export function por001ObservedDifferences(
  actual: unknown,
  expected: unknown,
  opts: Por001CompareOptions = {},
): ReproductionDifference[] {
  const tol = opts.numericAbs ?? 0;
  const differences: ReproductionDifference[] = [];
  const visit = (a: unknown, e: unknown, path: string, key = '') => {
    if (path === '$.runtimeMs' || path === '$.evaluatedAt') return;
    if (a !== null && e !== null && typeof a === 'object' && typeof e === 'object') {
      if (Array.isArray(a) !== Array.isArray(e)) { differences.push({ path, expected: e, actual: a }); return; }
      const aa = a as Record<string, unknown>, ee = e as Record<string, unknown>;
      if (Array.isArray(a) && Array.isArray(e) && a.length !== e.length)
        differences.push({ path: `${path}.length`, expected: e.length, actual: a.length });
      for (const k of new Set([...Object.keys(aa), ...Object.keys(ee)])) visit(aa[k], ee[k], `${path}.${k}`, k);
      return;
    }
    if (Object.is(a, e)) return;
    if (typeof a === 'number' && typeof e === 'number' && !EXACT_INTEGER_KEYS.has(key) && tol > 0) {
      if (Number.isFinite(a) && Number.isFinite(e) && Math.abs(a - e) <= tol) return;
    }
    differences.push({ path, expected: e, actual: a });
  };
  visit(actual, expected, '$');
  return differences;
}

export interface ScheduleEntryLike {
  index: number;
  date: string;
  status: string;
  optimizerStatus: string;
  weights: number[] | null;
}

export interface ScheduleGateResult {
  ok: boolean;
  errors: string[];
  maxWeightAbsError: number;
}

export function compareScheduleAgainstFrozen(
  live: ScheduleEntryLike[],
  frozen: ScheduleEntryLike[],
  opts: { weightTol?: number; requireExactHash?: boolean; liveHash?: string; frozenHash?: string } = {},
): ScheduleGateResult {
  const weightTol = opts.weightTol ?? 1e-12;
  const errors: string[] = [];
  let maxWeightAbsError = 0;

  if (live.length !== frozen.length) {
    errors.push(`schedule.length: expected ${frozen.length}, got ${live.length}`);
    return { ok: false, errors, maxWeightAbsError };
  }
  for (let i = 0; i < frozen.length; i++) {
    const a = live[i]!;
    const e = frozen[i]!;
    if (a.index !== e.index) errors.push(`schedule[${i}].index: expected ${e.index}, got ${a.index}`);
    if (a.date !== e.date) errors.push(`schedule[${i}].date: expected ${e.date}, got ${a.date}`);
    if (a.status !== e.status) errors.push(`schedule[${i}].status: expected ${e.status}, got ${a.status}`);
    if (a.optimizerStatus !== e.optimizerStatus) {
      errors.push(`schedule[${i}].optimizerStatus: expected ${e.optimizerStatus}, got ${a.optimizerStatus}`);
    }
    if ((a.weights === null) !== (e.weights === null)) {
      errors.push(`schedule[${i}].weights: nullability mismatch`);
    } else if (a.weights !== null && e.weights !== null) {
      if (a.weights.length !== e.weights.length) {
        errors.push(`schedule[${i}].weights.length: expected ${e.weights.length}, got ${a.weights.length}`);
      } else {
        for (let j = 0; j < e.weights.length; j++) {
          const av = a.weights[j]!;
          const ev = e.weights[j]!;
          if (!Number.isFinite(av) || !Number.isFinite(ev)) {
            errors.push(`schedule[${i}].weights[${j}]: non-finite weight`);
            continue;
          }
          const err = Math.abs(av - ev);
          if (err > maxWeightAbsError) maxWeightAbsError = err;
          if (err > weightTol) {
            errors.push(`schedule[${i}].weights[${j}]: absErr=${err.toExponential(3)} > ${weightTol.toExponential(1)}`);
          }
        }
      }
    }
  }
  if (opts.requireExactHash && opts.liveHash !== opts.frozenHash) {
    errors.push(`scheduleSha256 (same-runtime): expected ${opts.frozenHash}, got ${opts.liveHash}`);
  }
  return { ok: errors.length === 0, errors, maxWeightAbsError };
}

export interface OutcomeComparisonResult {
  ok: boolean;
  differences: ReproductionDifference[];
  maxErrorsByCategory: {
    performance: number;
    turnover: number;
    driftedWeights: number;
    other: number;
  };
}

export function compareWalkForwardOutcomes(
  actual: unknown,
  expected: unknown,
  tol = 1e-12,
): OutcomeComparisonResult {
  const differences: ReproductionDifference[] = [];
  const maxErrorsByCategory = { performance: 0, turnover: 0, driftedWeights: 0, other: 0 };

  const classify = (path: string): keyof typeof maxErrorsByCategory => {
    if (path.includes('driftedWeights') || path.includes('ewDriftedWeights')) return 'driftedWeights';
    if (path.toLowerCase().includes('turnover') || path.includes('TargetWeightChange')) return 'turnover';
    if (path.toLowerCase().includes('vol') || path.toLowerCase().includes('ratio')) return 'performance';
    return 'other';
  };

  const visit = (a: unknown, e: unknown, path: string, key = '') => {
    if (a !== null && e !== null && typeof a === 'object' && typeof e === 'object') {
      if (Array.isArray(a) !== Array.isArray(e)) { differences.push({ path, expected: e, actual: a }); return; }
      const aa = a as Record<string, unknown>, ee = e as Record<string, unknown>;
      if (Array.isArray(a) && Array.isArray(e) && a.length !== e.length) {
        differences.push({ path: `${path}.length`, expected: e.length, actual: a.length });
        return;
      }
      for (const k of new Set([...Object.keys(aa), ...Object.keys(ee)])) visit(aa[k], ee[k], `${path}.${k}`, k);
      return;
    }
    if (Object.is(a, e)) return;
    if (typeof a === 'number' && typeof e === 'number' && !EXACT_INTEGER_KEYS.has(key)) {
      const err = Math.abs(a - e);
      const cat = classify(path);
      if (err > maxErrorsByCategory[cat]) maxErrorsByCategory[cat] = err;
      if (Number.isFinite(a) && Number.isFinite(e) && err <= tol) return;
    }
    differences.push({ path, expected: e, actual: a });
  };
  visit(actual, expected, '$');
  return { ok: differences.length === 0, differences, maxErrorsByCategory };
}

/**
 * Verify that when transitioning observed evidence across implementation versions
 * (e.g. @1.1.0 → @1.2.0 / por001.observed.v2), every overlapping field in the old
 * record is preserved within `tol` (exact for strings, booleans, dates, counts).
 */
export function checkVersionTransitionOverlap(
  newObserved: unknown,
  oldObserved: unknown,
  tol = 1e-12,
): ReproductionDifference[] {
  const differences: ReproductionDifference[] = [];
  const IGNORED_ON_TRANSITION = new Set([
    '$.runtimeMs', '$.evaluatedAt', '$.implementationVersion', '$.schemaVersion',
  ]);
  const visit = (a: unknown, e: unknown, path: string, key = '') => {
    if (IGNORED_ON_TRANSITION.has(path)) return;
    if (e !== null && typeof e === 'object') {
      if (a === null || typeof a !== 'object' || Array.isArray(a) !== Array.isArray(e)) {
        differences.push({ path, expected: e, actual: a });
        return;
      }
      const aa = a as Record<string, unknown>, ee = e as Record<string, unknown>;
      if (Array.isArray(a) && Array.isArray(e) && a.length !== e.length) {
        differences.push({ path: `${path}.length`, expected: e.length, actual: a.length });
        return;
      }
      // Only check keys present in the OLD record (new schema may add fields).
      for (const k of Object.keys(ee)) visit(aa[k], ee[k], `${path}.${k}`, k);
      return;
    }
    if (Object.is(a, e)) return;
    if (typeof a === 'number' && typeof e === 'number' && !EXACT_INTEGER_KEYS.has(key)) {
      if (Number.isFinite(a) && Number.isFinite(e) && Math.abs(a - e) <= tol) return;
    }
    differences.push({ path, expected: e, actual: a });
  };
  visit(newObserved, oldObserved, '$');
  return differences;
}

/** Safe summary formatter that never throws when volRatio is null after a terminal event. */
export function formatVolRatioSummary(summary: {
  gmvMeanRealizedVol: number | null;
  ewMeanRealizedVol: number | null;
  volRatio: number | null;
}): string {
  const gmvStr = summary.gmvMeanRealizedVol !== null ? `${(summary.gmvMeanRealizedVol * 100).toFixed(2)}%` : 'n/a';
  const ewStr = summary.ewMeanRealizedVol !== null ? `${(summary.ewMeanRealizedVol * 100).toFixed(2)}%` : 'n/a';
  const ratioStr = summary.volRatio !== null ? `ratio ${summary.volRatio.toFixed(3)}` : 'not comparable after terminal event';
  return `GMV ${gmvStr} vs EW ${ewStr} (${ratioStr})`;
}
