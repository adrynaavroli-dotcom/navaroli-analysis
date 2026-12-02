/**
 * Walk-forward out-of-sample evaluation of the GMV portfolio — POR-001.
 * Spec: docs/quant/minimum-variance.md §Walk-forward.
 *
 * Protocol (same no-look-ahead discipline as VOL-005):
 *   - Origins are non-overlapping blocks of `rebalance` trading days.
 *   - At origin t the covariance is estimated with returns up to and including
 *     index t only: sample → trailing window of `window` returns ending at t;
 *     EWMA → the ex-ante EWMA estimate at t+1 (which uses returns ≤ t).
 *   - Capital is allocated to the target weights at t and held buy-and-hold
 *     (no intra-block rebalancing) over returns t+1..t+R. Daily simple portfolio
 *     returns r_p = Σ w_drift·(exp(r_log)−1) are computed with weights drifting
 *     each day; realized volatility is the sample std (n−1) × √252 of those
 *     simple returns. (≤ v1.0.0 used Σ w·r_log with fixed weights, an
 *     approximation of a daily constant-mix portfolio.)
 *   - GMV and equal weight (EW) are two independent strategies on the same
 *     origin calendar. Each keeps its own holdings, drift, turnover and
 *     terminal state (F0.1): EW is evaluated on every scheduled origin,
 *     whatever happens to the GMV optimizer.
 *   - Three GMV dimensions are kept apart on purpose: optimizerStatus (did the
 *     solver produce an accepted target), portfolioAction (what the strategy
 *     did) and blockOutcome (what happened to capital over the block).
 *   - Optimizer failure with live holdings → HELD: the same units keep
 *     drifting through the block (no trade, no turnover). Failure before any
 *     allocation → NO_PORTFOLIO.
 *   - Actual one-way turnover ½Σ|target − pre-trade drifted| is recorded only
 *     on a rebalance of an existing live portfolio; the reference is the drift
 *     accumulated since the last trade (across HELD blocks), never the last
 *     successful target. No turnover on first allocation or final exit.
 *   - Insolvency / NUMERICALLY_UNSTABLE drift is terminal (no recapitalisation):
 *     that block has the terminal outcome and no volatility; later origins are
 *     TERMINATED. The optimizer still runs at TERMINATED origins so its
 *     diagnostics (status, converged/failed counts) cover every scheduled
 *     origin, but it never creates an action, weights or turnover there.
 *
 * Passing this evaluation means the protocol was executed correctly, NOT that
 * GMV beats equal weight; the realized numbers are reported as they come out.
 */
import type { AlignedPanel } from '../returns';
import { rollingCovariance, type Matrix } from '../correlation';
import { ewmaCovariance } from '../correlation/ewma';
import { TRADING_DAYS } from '../volatility/types';
import { gmvClosedForm, gmvLongOnly, type MinVarianceResult, type MinVarianceStatus } from './min-variance';
import { BUDGET_TOL, driftGross, equalWeights, hhi, sanitizeLongOnly, turnover } from './metrics';

export interface WalkForwardOptions {
  /** Estimation window in returns (sample estimator). */
  window: number;
  /** Holding period between rebalances, in trading days. */
  rebalance: number;
  estimator: 'sample' | 'ewma';
  /** Per-asset cap for the long-only QP. */
  maxWeight: number;
  /** true → long-only active-set QP; false → unconstrained closed form. */
  longOnly: boolean;
}

export const DEFAULT_WALKFORWARD: WalkForwardOptions = { window: 120, rebalance: 21, estimator: 'sample', maxWeight: 1, longOnly: true };

/** Optimizer status at an origin; INVALID_SOLVER_OUTPUT = solver said OK but its weights failed validation. */
export type OptimizerStatus = MinVarianceStatus | 'INVALID_SOLVER_OUTPUT';
export type PortfolioAction = 'REBALANCED' | 'HELD' | 'NO_PORTFOLIO' | 'TERMINATED';
export type BlockOutcome = 'COMPLETED' | 'INSOLVENT' | 'NUMERICALLY_UNSTABLE' | 'NO_PORTFOLIO' | 'TERMINATED';

export interface WalkForwardOrigin {
  /** Date of the last return used for estimation. */
  date: string;
  index: number;
  /** Detailed GMV optimizer status (kept for compatibility); 'OK' only for an accepted target. */
  status: OptimizerStatus;
  optimizerStatus: 'SUCCESS' | 'FAILURE';
  portfolioAction: PortfolioAction;
  blockOutcome: BlockOutcome;
  /** Accepted (sanitized) GMV target weights; null when the optimizer failed. */
  weights: number[] | null;
  conditionNumber: number | null;
  /** Annualized GMV realized volatility; finite only when blockOutcome is COMPLETED. */
  realizedVol: number | null;
  /** Actual one-way GMV turnover at this origin; null when no trade of a live portfolio happened. */
  turnover: number | null;
  hhi: number | null;
  /** GMV weights at the end of the block (held or rebalanced); null unless COMPLETED. */
  driftedWeights: number[] | null;
  ewAction: 'REBALANCED' | 'TERMINATED';
  ewBlockOutcome: BlockOutcome;
  /** Equal-weight realized volatility over the same block; finite only when ewBlockOutcome is COMPLETED. */
  ewRealizedVol: number | null;
  ewTurnover: number | null;
  ewDriftedWeights: number[] | null;
}

export interface TurnoverStats { mean: number; median: number; min: number; max: number; n: number }

export interface TerminalEvent {
  outcome: 'INSOLVENT' | 'NUMERICALLY_UNSTABLE';
  /** Origin whose block contained the event. */
  originIndex: number;
  originDate: string;
  /** Date of the return on which drift failed. */
  eventDate: string;
  reason: string;
}

/** Per-strategy coverage. Identities: scheduled = completed+insolvent+numericallyUnstable+noPortfolio+terminated = rebalanced+held+noPortfolio+terminated. */
export interface StrategyCoverage {
  scheduled: number;
  completed: number;
  insolvent: number;
  numericallyUnstable: number;
  noPortfolio: number;
  terminated: number;
  rebalanced: number;
  held: number;
  /** Completed blocks with ≥ 2 finite daily returns (finite volatility). */
  volBlocks: number;
  /** Mean realized vol over this strategy's own volBlocks (full schedule); n = meanRealizedVolN. */
  meanRealizedVol: number | null;
  meanRealizedVolN: number;
  terminalEvent: TerminalEvent | null;
}

/** Statistics on exactly the origins where BOTH strategies have finite volatility. */
export interface MatchedStats {
  blocks: number;
  gmvMeanRealizedVol: number | null;
  ewMeanRealizedVol: number | null;
  volRatio: number | null;
  /** True when a terminal event occurred: these are pre-event statistics, not a full-period comparison. */
  preTerminalEventOnly: boolean;
}

export interface WalkForwardSummary {
  /** Scheduled origins. */
  origins: number;
  /** Optimizer diagnostics: origins = converged + failed. */
  converged: number;
  failed: number;
  /** Matched-sample means (same origins as volRatio); full-schedule means live in gmv/ew coverage. */
  gmvMeanRealizedVol: number | null;
  ewMeanRealizedVol: number | null;
  /** Full-period comparable GMV/EW ratio on the matched sample; null if either strategy hit a terminal event. */
  volRatio: number | null;
  gmvMeanHhi: number | null;
  /** Mean one-way change between consecutive ACCEPTED targets (ignores drift; not actual turnover). */
  gmvMeanTargetWeightChange: number | null;
  /** Actual one-way turnover: new target vs pre-trade drifted weights. */
  gmvActualTurnover: TurnoverStats | null;
  ewActualTurnover: TurnoverStats | null;
  gmv: StrategyCoverage;
  ew: StrategyCoverage;
  matched: MatchedStats;
}

export interface WalkForwardResult {
  tickers: string[];
  options: WalkForwardOptions;
  origins: WalkForwardOrigin[];
  summary: WalkForwardSummary;
}

/** Test seam: inject the optimizer outcome per origin (scheduled index k, return index t). */
export interface WalkForwardDeps {
  optimize?: (S: Matrix, ctx: { k: number; t: number; options: WalkForwardOptions }) => MinVarianceResult;
}

type BlockResult =
  | { outcome: 'COMPLETED'; vol: number; drifted: number[] }
  | { outcome: 'INSOLVENT' | 'NUMERICALLY_UNSTABLE'; eventIndex: number; reason: string };

/**
 * Buy-and-hold block over returns [from, to): starting weights (target or
 * carried drift) drift daily with milestone-1 driftGross on LOG returns. A
 * non-OK drift ends the block with a terminal outcome instead of throwing.
 * Volatility: sample std (n−1) × √252 of daily simple portfolio returns.
 */
function holdBlock(panel: AlignedPanel, start: number[], from: number, to: number): BlockResult {
  let w = start;
  const pr: number[] = [];
  for (let t = from; t < to; t++) {
    const d = driftGross(w, panel.values[t]);
    if (d.status !== 'OK') return { outcome: d.status, eventIndex: t, reason: d.reason ?? d.status };
    pr.push(d.portfolioReturn!);
    w = d.weights!;
  }
  const n = pr.length;
  const mu = pr.reduce((a, v) => a + v, 0) / n;
  const v = n >= 2 ? pr.reduce((a, r) => a + (r - mu) * (r - mu), 0) / (n - 1) : NaN;
  return { outcome: 'COMPLETED', vol: Math.sqrt(v * TRADING_DAYS), drifted: w };
}

function stats(xs: number[]): TurnoverStats | null {
  if (!xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return { mean: xs.reduce((a, v) => a + v, 0) / xs.length, median: s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2, min: s[0], max: s[s.length - 1], n: xs.length };
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, v) => a + v, 0) / xs.length : null);

/** Accept solver output only if valid: long-only via sanitizeLongOnly (cap preserved), otherwise finite and fully invested. */
function acceptTarget(res: MinVarianceResult, o: WalkForwardOptions): { status: OptimizerStatus; weights: number[] | null } {
  if (res.status !== 'OK' || !res.weights) return { status: res.status === 'OK' ? 'INVALID_SOLVER_OUTPUT' : res.status, weights: null };
  if (o.longOnly) {
    const s = sanitizeLongOnly(res.weights, o.maxWeight);
    return s.status === 'OK' ? { status: 'OK', weights: s.weights } : { status: 'INVALID_SOLVER_OUTPUT', weights: null };
  }
  const w = res.weights;
  const ok = w.length > 0 && w.every(Number.isFinite) && Math.abs(w.reduce((a, v) => a + v, 0) - 1) <= BUDGET_TOL;
  return ok ? { status: 'OK', weights: w.slice() } : { status: 'INVALID_SOLVER_OUTPUT', weights: null };
}

/** Running state of one strategy: live drifted holdings or a terminal event. */
interface StrategyState { holdings: number[] | null; terminal: TerminalEvent | null }

function runBlock(panel: AlignedPanel, st: StrategyState, start: number[], t: number, R: number):
  { outcome: BlockOutcome; vol: number | null; drifted: number[] | null } {
  const b = holdBlock(panel, start, t + 1, t + 1 + R);
  if (b.outcome === 'COMPLETED') {
    st.holdings = b.drifted;
    return { outcome: 'COMPLETED', vol: Number.isFinite(b.vol) ? b.vol : null, drifted: b.drifted };
  }
  st.holdings = null;
  st.terminal = { outcome: b.outcome, originIndex: t, originDate: panel.dates[t], eventDate: panel.dates[b.eventIndex], reason: b.reason };
  return { outcome: b.outcome, vol: null, drifted: null };
}

function coverage(rows: { action: PortfolioAction; outcome: BlockOutcome; vol: number | null }[], terminal: TerminalEvent | null): StrategyCoverage {
  const count = (f: (r: (typeof rows)[number]) => boolean) => rows.filter(f).length;
  const vols = rows.filter((r) => r.outcome === 'COMPLETED' && r.vol !== null && Number.isFinite(r.vol)).map((r) => r.vol!);
  return {
    scheduled: rows.length,
    completed: count((r) => r.outcome === 'COMPLETED'),
    insolvent: count((r) => r.outcome === 'INSOLVENT'),
    numericallyUnstable: count((r) => r.outcome === 'NUMERICALLY_UNSTABLE'),
    noPortfolio: count((r) => r.outcome === 'NO_PORTFOLIO'),
    terminated: count((r) => r.outcome === 'TERMINATED'),
    rebalanced: count((r) => r.action === 'REBALANCED'),
    held: count((r) => r.action === 'HELD'),
    volBlocks: vols.length,
    meanRealizedVol: mean(vols),
    meanRealizedVolN: vols.length,
    terminalEvent: terminal,
  };
}

export function walkForward(panel: AlignedPanel, o: WalkForwardOptions = DEFAULT_WALKFORWARD, deps: WalkForwardDeps = {}): WalkForwardResult {
  const T = panel.dates.length;
  const n = panel.tickers.length;
  if (o.window < 2 || o.rebalance < 2) throw new Error('window and rebalance must be ≥ 2');
  if (o.estimator === 'sample' && o.window <= n) throw new Error(`Sample covariance needs window > N (${o.window} ≤ ${n}): matrix would be singular`);

  // Precompute both covariance paths once; each origin then reads the estimate
  // that uses returns ≤ t only (see header for the exact timing convention).
  const covPath: (Matrix | null)[] =
    o.estimator === 'ewma'
      ? ewmaCovariance(panel).cov.map((_, i, arr) => (i + 1 < arr.length ? arr[i + 1] : null))
      : rollingCovariance(panel, o.window).cov;
  const optimize = deps.optimize ?? ((S: Matrix) => (o.longOnly ? gmvLongOnly(S, o.maxWeight) : gmvClosedForm(S)));

  const ew = equalWeights(n);
  const gmv: StrategyState = { holdings: null, terminal: null };
  const eq: StrategyState = { holdings: null, terminal: null };
  const origins: WalkForwardOrigin[] = [];
  const targetChange: number[] = [], gmvActual: number[] = [], ewActual: number[] = [];
  let lastTarget: number[] | null = null;
  let k = 0;
  // Holding block of origin t: returns t+1 .. t+R, so the last valid origin has t + R ≤ T − 1.
  for (let t = 0; t + o.rebalance < T; t += o.rebalance) {
    const S = covPath[t];
    if (!S) continue; // warm-up: no estimate available yet (not a scheduled origin)

    // ── GMV ── optimizer status is independent of what happens to capital.
    const res = optimize(S, { k: k++, t, options: o });
    const acc = acceptTarget(res, o);
    let action: PortfolioAction, outcome: BlockOutcome, vol: number | null = null, drifted: number[] | null = null, to: number | null = null;
    if (gmv.terminal) {
      action = 'TERMINATED'; outcome = 'TERMINATED';
    } else if (acc.weights) {
      if (gmv.holdings) { to = turnover(gmv.holdings, acc.weights); gmvActual.push(to); }
      if (lastTarget) targetChange.push(turnover(lastTarget, acc.weights));
      lastTarget = acc.weights;
      action = 'REBALANCED';
      ({ outcome, vol, drifted } = runBlock(panel, gmv, acc.weights, t, o.rebalance));
    } else if (gmv.holdings) {
      action = 'HELD';
      ({ outcome, vol, drifted } = runBlock(panel, gmv, gmv.holdings, t, o.rebalance));
    } else {
      action = 'NO_PORTFOLIO'; outcome = 'NO_PORTFOLIO';
    }

    // ── Equal weight ── rebalanced every live origin, own drift/turnover/terminal state.
    let ewAction: 'REBALANCED' | 'TERMINATED' = 'TERMINATED', ewOutcome: BlockOutcome = 'TERMINATED';
    let ewVol: number | null = null, ewDrifted: number[] | null = null, ewTo: number | null = null;
    if (!eq.terminal) {
      if (eq.holdings) { ewTo = turnover(eq.holdings, ew); ewActual.push(ewTo); }
      ewAction = 'REBALANCED';
      ({ outcome: ewOutcome, vol: ewVol, drifted: ewDrifted } = runBlock(panel, eq, ew, t, o.rebalance));
    }

    origins.push({
      date: panel.dates[t], index: t,
      status: acc.status, optimizerStatus: acc.weights ? 'SUCCESS' : 'FAILURE',
      portfolioAction: action, blockOutcome: outcome,
      // Post-terminal origins keep optimizer diagnostics (status, condition number)
      // but expose no target weights: a solver success there implies no trade.
      weights: action === 'TERMINATED' ? null : acc.weights, conditionNumber: res.conditionNumber,
      realizedVol: vol, turnover: to,
      hhi: action === 'REBALANCED' && acc.weights ? hhi(acc.weights) : null,
      driftedWeights: drifted,
      ewAction, ewBlockOutcome: ewOutcome, ewRealizedVol: ewVol, ewTurnover: ewTo, ewDriftedWeights: ewDrifted,
    });
  }

  const gmvCov = coverage(origins.map((x) => ({ action: x.portfolioAction, outcome: x.blockOutcome, vol: x.realizedVol })), gmv.terminal);
  const ewCov = coverage(origins.map((x) => ({ action: x.ewAction, outcome: x.ewBlockOutcome, vol: x.ewRealizedVol })), eq.terminal);
  const fin = (v: number | null) => v !== null && Number.isFinite(v);
  const matchedRows = origins.filter((x) => fin(x.realizedVol) && fin(x.ewRealizedVol));
  const mG = mean(matchedRows.map((x) => x.realizedVol!));
  const mE = mean(matchedRows.map((x) => x.ewRealizedVol!));
  const ratio = mG !== null && mE ? mG / mE : null;
  const terminalSeen = gmv.terminal !== null || eq.terminal !== null;
  const converged = origins.filter((x) => x.optimizerStatus === 'SUCCESS').length;

  return {
    tickers: panel.tickers,
    options: o,
    origins,
    summary: {
      origins: origins.length,
      converged,
      failed: origins.length - converged,
      gmvMeanRealizedVol: mG,
      ewMeanRealizedVol: mE,
      volRatio: terminalSeen ? null : ratio,
      gmvMeanHhi: mean(origins.filter((x) => x.hhi !== null).map((x) => x.hhi!)),
      gmvMeanTargetWeightChange: mean(targetChange),
      gmvActualTurnover: stats(gmvActual),
      ewActualTurnover: stats(ewActual),
      gmv: gmvCov,
      ew: ewCov,
      matched: { blocks: matchedRows.length, gmvMeanRealizedVol: mG, ewMeanRealizedVol: mE, volRatio: ratio, preTerminalEventOnly: terminalSeen },
    },
  };
}
