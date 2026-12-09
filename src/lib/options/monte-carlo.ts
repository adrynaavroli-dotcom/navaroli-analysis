/**
 * European option Monte Carlo pricing with antithetic variates.
 *
 * The independent sampling units are antithetic pair averages, not individual paths.
 * Standard errors and 95% normal-approximation intervals are therefore computed from
 * pair averages. The requested path count is rounded down to an even effective count.
 */

const Z_95 = 1.959963984540054;
const MAX_SEED = 0xffffffff;

export interface MonteCarloStatistics {
  standardError: number;
  confidenceInterval95: { lower: number; upper: number };
}

export interface MonteCarloPrices {
  call: number;
  put: number;
  callStatistics: MonteCarloStatistics;
  putStatistics: MonteCarloStatistics;
  simulationsRequested: number;
  simulationsUsed: number;
  seed: number | null;
}

interface RunningStatistics {
  count: number;
  mean: number;
  sumSquaredDeviations: number;
}

function createRandom(seed?: number): () => number {
  if (seed === undefined) return Math.random;

  // Mulberry32: compact deterministic 32-bit PRNG for reproducible numerical experiments.
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussianRandom(random: () => number): number {
  let u = 0;
  while (u === 0) u = random();
  const v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function addSample(stats: RunningStatistics, value: number): void {
  stats.count += 1;
  const delta = value - stats.mean;
  stats.mean += delta / stats.count;
  stats.sumSquaredDeviations += delta * (value - stats.mean);
}

function summarize(stats: RunningStatistics): MonteCarloStatistics {
  const sampleVariance = stats.sumSquaredDeviations / (stats.count - 1);
  const standardError = Math.sqrt(sampleVariance / stats.count);
  return {
    standardError,
    confidenceInterval95: {
      lower: stats.mean - Z_95 * standardError,
      upper: stats.mean + Z_95 * standardError,
    },
  };
}

export function mcEuropeanPrices(
  s: number,
  k: number,
  r: number,
  q: number,
  sigma: number,
  t: number,
  simulations: number = 25000,
  seed?: number,
): MonteCarloPrices {
  if (![s, k, r, q, sigma, t].every(Number.isFinite)) {
    throw new Error('All option inputs must be finite numbers.');
  }
  if (s <= 0 || k <= 0) throw new Error('S and K must be > 0');
  if (sigma <= 0) throw new Error('Volatility must be > 0');
  if (t <= 0) throw new Error('Time to expiry must be > 0');
  if (!Number.isSafeInteger(simulations) || simulations < 4) {
    throw new Error('Monte Carlo simulations must be an integer of at least 4.');
  }
  if (seed !== undefined && (!Number.isSafeInteger(seed) || seed < 0 || seed > MAX_SEED)) {
    throw new Error('Monte Carlo seed must be an unsigned 32-bit integer.');
  }

  const pairCount = Math.floor(simulations / 2);
  const simulationsUsed = pairCount * 2;
  const drift = (r - q - 0.5 * sigma * sigma) * t;
  const diffusion = sigma * Math.sqrt(t);
  const discount = Math.exp(-r * t);
  const random = createRandom(seed);
  const callStats: RunningStatistics = { count: 0, mean: 0, sumSquaredDeviations: 0 };
  const putStats: RunningStatistics = { count: 0, mean: 0, sumSquaredDeviations: 0 };

  for (let i = 0; i < pairCount; i++) {
    const z = gaussianRandom(random);
    const stUp = s * Math.exp(drift + diffusion * z);
    const stDown = s * Math.exp(drift - diffusion * z);

    const callPairAverage =
      0.5 * discount * (Math.max(stUp - k, 0) + Math.max(stDown - k, 0));
    const putPairAverage =
      0.5 * discount * (Math.max(k - stUp, 0) + Math.max(k - stDown, 0));

    addSample(callStats, callPairAverage);
    addSample(putStats, putPairAverage);
  }

  return {
    call: callStats.mean,
    put: putStats.mean,
    callStatistics: summarize(callStats),
    putStatistics: summarize(putStats),
    simulationsRequested: simulations,
    simulationsUsed,
    seed: seed ?? null,
  };
}
