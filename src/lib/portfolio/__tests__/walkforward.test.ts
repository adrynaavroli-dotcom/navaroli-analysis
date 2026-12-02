import { describe, expect, it } from 'vitest';
import type { AlignedPanel } from '../../returns';
import { readFileSync } from 'node:fs';
import { walkForward } from '../walkforward';
import { runObservedWalkForward, type Por001Snapshot } from '../observed';

/** Deterministic LCG (Park–Miller) so tests need no random seed handling. */
function lcg(seed: number) {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

function makePanel(T: number, N: number, collinear = false): AlignedPanel {
  const rand = lcg(12345);
  // Unique sequential dates so index lookups are unambiguous.
  const epoch = Date.UTC(2024, 0, 1);
  const dates = Array.from({ length: T }, (_, i) => new Date(epoch + i * 86400000).toISOString().slice(0, 10));
  const values: number[][] = [];
  for (let t = 0; t < T; t++) {
    const row: number[] = [];
    for (let j = 0; j < N; j++) row.push((rand() - 0.5) * 0.02 * (j + 1));
    if (collinear && N >= 2) row[1] = row[0]; // asset 2 = asset 1 → singular covariance
    values.push(row);
  }
  return { dates, tickers: Array.from({ length: N }, (_, j) => `A${j}`), values, dropped: {} };
}

describe('walkForward', () => {
  const opts = { window: 60, rebalance: 21, estimator: 'sample' as const, maxWeight: 1, longOnly: true };

  it('produces non-overlapping origins with feasible weights and no look-ahead', () => {
    const panel = makePanel(300, 3);
    const r = walkForward(panel, opts);
    expect(r.summary.origins).toBeGreaterThan(5);
    expect(r.summary.failed).toBe(0);
    // Origin indices step by rebalance; first origin has a full estimation window (t ≥ window−1).
    const ok = r.origins.filter((o) => o.status === 'OK');
    for (let i = 1; i < r.origins.length; i++) expect(r.origins[i].index - r.origins[i - 1].index).toBe(21);
    for (const o of ok) {
      expect(o.index).toBeGreaterThanOrEqual(59);
      expect(Math.abs(o.weights!.reduce((a, v) => a + v, 0) - 1)).toBeLessThanOrEqual(1e-12);
      expect(o.weights!.every((w) => w >= -1e-12)).toBe(true);
      expect(o.realizedVol!).toBeGreaterThan(0);
      // Holding block is strictly after the estimation date.
      expect(panel.dates.indexOf(o.date)).toBe(o.index);
    }
  });

  it('reports summary metrics with the equal-weight comparison', () => {
    const r = walkForward(makePanel(300, 3), opts);
    expect(r.summary.gmvMeanRealizedVol!).toBeGreaterThan(0);
    expect(r.summary.ewMeanRealizedVol!).toBeGreaterThan(0);
    expect(r.summary.volRatio!).toBeGreaterThan(0);
    expect(r.summary.gmvMeanHhi!).toBeGreaterThanOrEqual(1 / 3 - 1e-12);
    expect(r.summary.gmvMeanTargetWeightChange!).toBeGreaterThanOrEqual(0);
    expect(r.summary.gmvActualTurnover!.mean).toBeGreaterThanOrEqual(0);
    expect(r.summary.ewActualTurnover!.mean).toBeGreaterThan(0); // EW drifts, so rebalancing trades
  });

  it('records failed origins instead of skipping them (collinear assets)', () => {
    const r = walkForward(makePanel(300, 3, true), opts);
    expect(r.summary.failed).toBeGreaterThan(0);
    expect(r.origins.some((o) => o.status === 'SINGULAR')).toBe(true);
  });

  it('supports the EWMA estimator with the same protocol', () => {
    const r = walkForward(makePanel(300, 3), { ...opts, estimator: 'ewma' });
    expect(r.summary.origins).toBeGreaterThan(5);
    expect(r.summary.converged).toBeGreaterThan(0);
  });

  it('rejects window ≤ N for the sample estimator (singular by construction)', () => {
    expect(() => walkForward(makePanel(300, 3), { ...opts, window: 3 })).toThrow(/window > N/);
  });

  it('is deterministic', () => {
    const a = walkForward(makePanel(300, 3), opts);
    const b = walkForward(makePanel(300, 3), opts);
    expect(a.summary).toEqual(b.summary);
    expect(a.origins.map((o) => o.weights)).toEqual(b.origins.map((o) => o.weights));
  });
});

describe('walkForward — buy-and-hold returns and actual turnover (F0 regression)', () => {
  it('matches a hand-computed buy-and-hold block and drifted weights', () => {
    // 2 assets, window 3, rebalance 3; block = returns index+1 .. index+3.
    const L = [[0.01, -0.02], [0.03, 0.01], [-0.01, 0.02], [0.02, -0.01], [-0.03, 0.04], [0.01, 0.005], [0.004, -0.006]];
    const panel: AlignedPanel = { dates: L.map((_, i) => `2024-01-0${i + 1}`), tickers: ['A', 'B'], values: L, dropped: {} };
    const r = walkForward(panel, { window: 3, rebalance: 3, estimator: 'sample', maxWeight: 1, longOnly: true });
    const o = r.origins[0];
    expect(o.status).toBe('OK');
    // Independent recomputation of the definition (EW leg, fixed weights 0.5/0.5).
    let w = [0.5, 0.5]; const rp: number[] = [];
    for (let t = o.index + 1; t <= o.index + 3; t++) {
      const s = L[t].map(Math.exp).map((x) => x - 1);
      const p = w[0] * s[0] + w[1] * s[1];
      rp.push(p); w = [w[0] * (1 + s[0]) / (1 + p), w[1] * (1 + s[1]) / (1 + p)];
    }
    const mu = rp.reduce((a, v) => a + v, 0) / 3;
    const vol = Math.sqrt((rp.reduce((a, v) => a + (v - mu) ** 2, 0) / 2) * 252);
    expect(o.ewRealizedVol!).toBeCloseTo(vol, 14);
    expect(o.ewDriftedWeights![0]).toBeCloseTo(w[0], 14);
    expect(o.ewDriftedWeights![0] + o.ewDriftedWeights![1]).toBeCloseTo(1, 14);
  });

  // Reference values from an independent Python recalculation on the recorded
  // snapshot (POR-001 F0 reconciliation, 2026-11-21). Tolerance 1e-12 absolute.
  const snap = JSON.parse(readFileSync('src/lib/validation/fixtures/por001-snapshot.json', 'utf8')) as Por001Snapshot;
  const s = runObservedWalkForward(snap, 'test').outcome.summary;

  it('observed snapshot: buy-and-hold mean realized volatility', () => {
    expect(Math.abs(s.gmvMeanRealizedVol! - 0.0887169870602708)).toBeLessThan(1e-12);
    expect(Math.abs(s.ewMeanRealizedVol! - 0.1208663441134454)).toBeLessThan(1e-12);
  });

  it('observed snapshot: actual one-way turnover (GMV and EW)', () => {
    expect(s.gmvActualTurnover!.n).toBe(16);
    expect(Math.abs(s.gmvActualTurnover!.mean - 0.0620066745264357)).toBeLessThan(1e-12);
    expect(Math.abs(s.ewActualTurnover!.mean - 0.0168712087132582)).toBeLessThan(1e-12);
    expect(Math.abs(s.gmvMeanTargetWeightChange! - 0.058000289227528805)).toBeLessThan(1e-12);
  });
});

// ───────────────────────── F0.1 M2: failure-aware walk-forward ─────────────────────────
// Synthetic 2-asset panel, window 3, rebalance 2 → origins t = 2, 4, 6, 8; block of t = returns t+1, t+2.
import type { MinVarianceResult } from '../min-variance';
import type { WalkForwardResult } from '../walkforward';

const BASE = [
  [0.01, -0.02], [0.03, 0.01], [-0.01, 0.02], [0.02, -0.01], [-0.03, 0.04], [0.01, 0.005],
  [0.004, -0.006], [-0.02, 0.015], [0.012, 0.007], [-0.005, -0.011], [0.018, 0.009],
];
function m2Panel(over: Record<number, number[]> = {}): AlignedPanel {
  const values = BASE.map((r, i) => over[i] ?? r.slice());
  return { dates: values.map((_, i) => `2024-02-${String(i + 1).padStart(2, '0')}`), tickers: ['A', 'B'], values, dropped: {} };
}
const ok = (w: number[]): MinVarianceResult => ({ status: 'OK', method: 'active-set', weights: w, variance: 1e-4, conditionNumber: 2, iterations: 1, kktResidual: 0 });
const fail = (): MinVarianceResult => ({ status: 'SINGULAR', method: 'active-set', weights: null, variance: null, conditionNumber: null, iterations: 0, kktResidual: null });
const seq = (rs: MinVarianceResult[]) => ({ optimize: (_S: unknown, { k }: { k: number }) => rs[k] });
const M2 = { window: 3, rebalance: 2, estimator: 'sample' as const, maxWeight: 1, longOnly: true };

/** Independent float reference: buy-and-hold over rows, simple returns e^r − 1. */
function bh(start: number[], rows: number[][]) {
  let w = start.slice(); const rp: number[] = [];
  for (const r of rows) {
    const g = r.map(Math.exp); const G = w.reduce((a, v, i) => a + v * g[i], 0);
    rp.push(G - 1); w = w.map((v, i) => (v * g[i]) / G);
  }
  const mu = rp.reduce((a, v) => a + v, 0) / rp.length;
  return { rp, w, vol: Math.sqrt((rp.reduce((a, v) => a + (v - mu) ** 2, 0) / (rp.length - 1)) * 252) };
}
const to1 = (a: number[], b: number[]) => 0.5 * a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0);
const avg = (xs: number[]) => xs.reduce((a, v) => a + v, 0) / xs.length;
const blk = (p: AlignedPanel, t: number) => [p.values[t + 1], p.values[t + 2]];

function identities(r: WalkForwardResult) {
  for (const c of [r.summary.gmv, r.summary.ew]) {
    expect(c.scheduled).toBe(r.summary.origins);
    expect(c.completed + c.insolvent + c.numericallyUnstable + c.noPortfolio + c.terminated).toBe(c.scheduled);
    expect(c.rebalanced + c.held + c.noPortfolio + c.terminated).toBe(c.scheduled);
  }
  expect(r.summary.converged + r.summary.failed).toBe(r.summary.origins);
  // Turnover only on REBALANCED with a prior live portfolio.
  r.origins.forEach((o) => { if (o.portfolioAction !== 'REBALANCED') expect(o.turnover).toBeNull(); });
  r.origins.forEach((o) => { if (o.ewAction !== 'REBALANCED') expect(o.ewTurnover).toBeNull(); });
  const fin = r.origins.filter((o) => o.realizedVol !== null && o.ewRealizedVol !== null);
  expect(r.summary.matched.blocks).toBe(fin.length);
}

describe('walkForward — F0.1 M2 failure-aware state machine', () => {
  it('schedules origins t = 2,4,6,8 on the synthetic panel', () => {
    const r = walkForward(m2Panel(), M2, seq([ok([0.5, 0.5]), ok([0.5, 0.5]), ok([0.5, 0.5]), ok([0.5, 0.5])]));
    expect(r.origins.map((o) => o.index)).toEqual([2, 4, 6, 8]);
    identities(r);
  });

  it('initial optimizer failure → NO_PORTFOLIO; first allocation has no turnover; full vs matched n', () => {
    const p = m2Panel();
    const r = walkForward(p, M2, seq([fail(), ok([0.6, 0.4]), ok([0.3, 0.7]), ok([0.5, 0.5])]));
    const [o0, o1, o2] = r.origins;
    expect([o0.optimizerStatus, o0.portfolioAction, o0.blockOutcome]).toEqual(['FAILURE', 'NO_PORTFOLIO', 'NO_PORTFOLIO']);
    expect(o0.realizedVol).toBeNull(); expect(o0.turnover).toBeNull(); expect(o0.weights).toBeNull();
    expect(o1.portfolioAction).toBe('REBALANCED'); expect(o1.turnover).toBeNull();
    const b1 = bh([0.6, 0.4], blk(p, 4));
    expect(o1.realizedVol!).toBeCloseTo(b1.vol, 13);
    expect(o2.turnover!).toBeCloseTo(to1([0.3, 0.7], b1.w), 14);
    expect(r.summary.gmvActualTurnover!.n).toBe(2);
    expect(r.summary.gmv.noPortfolio).toBe(1);
    expect(r.summary.gmv.meanRealizedVolN).toBe(3);
    expect(r.summary.ew.meanRealizedVolN).toBe(4);
    expect(r.summary.matched.blocks).toBe(3);
    const ewAll = r.origins.map((o) => o.ewRealizedVol!);
    expect(r.summary.ew.meanRealizedVol!).toBeCloseTo(avg(ewAll), 15);
    expect(r.summary.matched.ewMeanRealizedVol!).toBeCloseTo(avg(ewAll.slice(1)), 15);
    expect(r.summary.matched.gmvMeanRealizedVol!).toBeCloseTo(avg(r.origins.slice(1).map((o) => o.realizedVol!)), 15);
    expect(r.summary.volRatio!).toBeCloseTo(r.summary.matched.gmvMeanRealizedVol! / r.summary.matched.ewMeanRealizedVol!, 15);
    expect(r.summary.matched.preTerminalEventOnly).toBe(false);
    identities(r);
  });

  it('consecutive failures hold the same units with continuous drift; recovery trades vs accumulated drift', () => {
    const p = m2Panel();
    const a = [0.7, 0.3], b = [0.2, 0.8];
    const r = walkForward(p, M2, seq([ok(a), fail(), fail(), ok(b)]));
    const [o0, o1, o2, o3] = r.origins;
    const h0 = bh(a, blk(p, 2)), h1 = bh(h0.w, blk(p, 4)), h2 = bh(h1.w, blk(p, 6));
    // Holding the same units across blocks 1..2 equals one buy-and-hold from the block-0 end weights.
    const cont = bh(h0.w, [...blk(p, 4), ...blk(p, 6)]);
    for (const [o, h] of [[o1, h1], [o2, h2]] as const) {
      expect([o.optimizerStatus, o.portfolioAction, o.blockOutcome]).toEqual(['FAILURE', 'HELD', 'COMPLETED']);
      expect(o.realizedVol!).toBeCloseTo(h.vol, 13);
      expect(o.turnover).toBeNull(); expect(o.hhi).toBeNull();
    }
    expect(o2.driftedWeights![0]).toBeCloseTo(cont.w[0], 14);
    expect(o2.driftedWeights![0]).toBeCloseTo(h2.w[0], 14);
    expect(o0.turnover).toBeNull();
    expect(o3.portfolioAction).toBe('REBALANCED');
    expect(o3.turnover!).toBeCloseTo(to1(b, h2.w), 14);
    // Wrong references must differ: last target a, or the drift of only the last HELD block from a.
    expect(Math.abs(o3.turnover! - to1(b, a))).toBeGreaterThan(1e-6);
    expect(Math.abs(o3.turnover! - to1(b, bh(a, blk(p, 6)).w))).toBeGreaterThan(1e-6);
    expect(r.summary.gmvActualTurnover!.n).toBe(1);
    expect(r.summary.gmvMeanTargetWeightChange!).toBeCloseTo(to1(b, a), 15); // target change ≠ actual turnover
    expect(r.summary.gmv.held).toBe(2);
    expect(r.summary.failed).toBe(2);
    identities(r);
  });

  it('final-origin failure while live → HELD + COMPLETED with no exit turnover', () => {
    const r = walkForward(m2Panel(), M2, seq([ok([0.5, 0.5]), ok([0.4, 0.6]), ok([0.6, 0.4]), fail()]));
    const last = r.origins[3];
    expect([last.portfolioAction, last.blockOutcome]).toEqual(['HELD', 'COMPLETED']);
    expect(last.turnover).toBeNull();
    expect(r.summary.gmvActualTurnover!.n).toBe(2);
    identities(r);
  });

  it('EW is rebalanced at every origin with its own drift history, unaffected by GMV failures', () => {
    const p = m2Panel();
    const rFail = walkForward(p, M2, seq([fail(), fail(), ok([0.9, 0.1]), fail()]));
    const rOk = walkForward(p, M2, seq([ok([0.5, 0.5]), ok([0.1, 0.9]), ok([0.5, 0.5]), ok([0.3, 0.7])]));
    let prev: number[] | null = null;
    rFail.origins.forEach((o, i) => {
      expect(o.ewAction).toBe('REBALANCED');
      const h = bh([0.5, 0.5], blk(p, o.index));
      expect(o.ewRealizedVol!).toBeCloseTo(h.vol, 13);
      if (prev) expect(o.ewTurnover!).toBeCloseTo(to1([0.5, 0.5], prev), 14); else expect(o.ewTurnover).toBeNull();
      prev = h.w;
      expect(o.ewRealizedVol).toBe(rOk.origins[i].ewRealizedVol);
      expect(o.ewTurnover).toBe(rOk.origins[i].ewTurnover);
    });
    expect(rFail.summary.ewActualTurnover).toEqual(rOk.summary.ewActualTurnover);
    expect(rFail.summary.ew).toEqual(rOk.summary.ew);
    identities(rFail);
  });

  it('GMV insolvency is terminal for GMV only; later origins TERMINATED; diagnostics continue', () => {
    // Origin t=4 targets [2, −1]; return row 5 = [0, ln 3] gives G_p = 2 − 3 = −1 (stable negative).
    const p = m2Panel({ 5: [0, Math.log(3)] });
    const o = { ...M2, longOnly: false };
    const r = walkForward(p, o, seq([ok([0.5, 0.5]), ok([2, -1]), ok([0.5, 0.5]), fail()]));
    const [o0, o1, o2, o3] = r.origins;
    expect(o0.blockOutcome).toBe('COMPLETED');
    expect([o1.portfolioAction, o1.blockOutcome, o1.realizedVol]).toEqual(['REBALANCED', 'INSOLVENT', null]);
    for (const x of [o2, o3]) {
      expect([x.portfolioAction, x.blockOutcome, x.realizedVol, x.turnover, x.weights, x.hhi]).toEqual(['TERMINATED', 'TERMINATED', null, null, null, null]);
    }
    expect(o2.optimizerStatus).toBe('SUCCESS'); // diagnostics only
    expect(o3.optimizerStatus).toBe('FAILURE');
    expect(r.summary.converged).toBe(3); expect(r.summary.failed).toBe(1);
    expect(r.summary.gmv.terminalEvent).toMatchObject({ outcome: 'INSOLVENT', originIndex: 4, eventDate: p.dates[5] });
    expect(r.summary.gmv).toMatchObject({ insolvent: 1, terminated: 2, completed: 1, rebalanced: 2, volBlocks: 1 });
    expect(r.summary.gmvActualTurnover!.n).toBe(1); // only the t=4 trade
    expect(r.summary.gmvMeanTargetWeightChange!).toBeCloseTo(to1([2, -1], [0.5, 0.5]), 15);
    // EW keeps going on all four origins.
    expect(r.origins.every((x) => x.ewBlockOutcome === 'COMPLETED')).toBe(true);
    expect(r.summary.ew.terminalEvent).toBeNull();
    // Full-period ratio suppressed; labelled pre-terminal matched stats on origin 0 only.
    expect(r.summary.volRatio).toBeNull();
    expect(r.summary.matched).toMatchObject({ blocks: 1, preTerminalEventOnly: true });
    expect(r.summary.matched.volRatio!).toBeCloseTo(o0.realizedVol! / o0.ewRealizedVol!, 15);
    expect(r.summary.ew.meanRealizedVolN).toBe(4);
    identities(r);
  });

  it('EW numeric instability is terminal for EW only; GMV with zero weight on the asset continues', () => {
    // exp(1000) overflows → NUMERICALLY_UNSTABLE for any holder of asset B (never insolvency).
    const p = m2Panel({ 5: [0.001, 1000] });
    const r = walkForward(p, M2, seq([ok([1, 0]), ok([1, 0]), ok([1, 0]), ok([1, 0])]));
    const [o0, o1, o2, o3] = r.origins;
    expect([o1.ewAction, o1.ewBlockOutcome, o1.ewRealizedVol]).toEqual(['REBALANCED', 'NUMERICALLY_UNSTABLE', null]);
    for (const x of [o2, o3]) expect([x.ewAction, x.ewBlockOutcome, x.ewRealizedVol, x.ewTurnover]).toEqual(['TERMINATED', 'TERMINATED', null, null]);
    expect(r.summary.ew.terminalEvent).toMatchObject({ outcome: 'NUMERICALLY_UNSTABLE', originIndex: 4, eventDate: p.dates[5] });
    expect(r.summary.ew).toMatchObject({ numericallyUnstable: 1, terminated: 2, completed: 1, volBlocks: 1 });
    expect(r.origins.every((x) => x.blockOutcome === 'COMPLETED')).toBe(true);
    expect(r.summary.gmv.volBlocks).toBe(4);
    expect(r.summary.ewActualTurnover!.n).toBe(1);
    expect(r.summary.volRatio).toBeNull();
    expect(r.summary.matched).toMatchObject({ blocks: 1, preTerminalEventOnly: true });
    expect(r.summary.matched.gmvMeanRealizedVol).toBe(o0.realizedVol);
    expect(r.summary.gmv.meanRealizedVol!).toBeCloseTo(avg(r.origins.map((x) => x.realizedVol!)), 15);
    identities(r);
  });

  it('long-only targets pass sanitizeLongOnly: tiny residue clipped within cap, material violation rejected → HELD', () => {
    const o = { ...M2, maxWeight: 0.6 };
    const r = walkForward(m2Panel(), o, seq([ok([0.6 + 3e-11, 0.4 - 3e-11]), ok([0.7, 0.3]), ok([0.5, 0.5 + 1e-6]), ok([0.4, 0.6])]));
    const [o0, o1, o2, o3] = r.origins;
    expect(o0.status).toBe('OK');
    expect(o0.weights!.every((w) => w >= 0 && w <= 0.6)).toBe(true);
    expect(Math.abs(o0.weights![0] + o0.weights![1] - 1)).toBeLessThanOrEqual(4 * Number.EPSILON);
    for (const x of [o1, o2]) {
      expect([x.status, x.optimizerStatus, x.portfolioAction, x.blockOutcome, x.weights]).toEqual(['INVALID_SOLVER_OUTPUT', 'FAILURE', 'HELD', 'COMPLETED', null]);
    }
    expect(o3.portfolioAction).toBe('REBALANCED');
    expect(r.summary.converged).toBe(2);
    identities(r);
  });
});
