import { describe, expect, it } from 'vitest';
import {
  binomialOptionPrices,
  buildTreeLevels,
  bsCallPrice,
  bsGreeks,
  bsPutPrice,
  computeValuations,
  mcEuropeanPrices,
  validateOptionInputs,
  type OptionInputs,
} from '../index';
import { impliedVolatility } from '../vol-surface';

const base: OptionInputs = {
  spotPrice: 100,
  strikePrice: 105,
  riskFreeRate: 0.05,
  dividendYield: 0.01,
  volatility: 0.25,
  timeToExpiry: 1.3,
  exerciseStyle: 'european',
  binomialSteps: 500,
  monteCarloSims: 25000,
  monteCarloSeed: 20261208,
};

describe('option input validation', () => {
  it('accepts a finite, valid European option request', () => {
    expect(validateOptionInputs(base)).toBeNull();
    expect(() => computeValuations(base)).not.toThrow();
  });

  it.each([
    [{ ...base, spotPrice: Number.NaN }, 'Spot price'],
    [{ ...base, strikePrice: Number.POSITIVE_INFINITY }, 'Strike price'],
    [{ ...base, dividendYield: Number.NaN }, 'Dividend yield'],
    [{ ...base, volatility: 0 }, 'Volatility'],
    [{ ...base, timeToExpiry: 0 }, 'Time to expiry'],
    [{ ...base, binomialSteps: 2.5 }, 'Binomial steps'],
    [{ ...base, binomialSteps: 0 }, 'Binomial steps'],
    [{ ...base, monteCarloSims: 3 }, 'Monte Carlo simulations'],
    [{ ...base, monteCarloSims: 10.5 }, 'Monte Carlo simulations'],
    [{ ...base, monteCarloSeed: -1 }, 'Monte Carlo seed'],
    [{ ...base, monteCarloSeed: 1.5 }, 'Monte Carlo seed'],
    [{ ...base, monteCarloSeed: 0x100000000 }, 'Monte Carlo seed'],
  ] as const)('rejects invalid input and does not price', (inputs, message) => {
    expect(validateOptionInputs(inputs)).toContain(message);
    expect(() => computeValuations(inputs)).toThrow(message);
  });
});

describe('Black-Scholes', () => {
  it('satisfies European put-call parity with continuous dividend yield', () => {
    const call = bsCallPrice(base.spotPrice, base.strikePrice, base.riskFreeRate, base.dividendYield, base.volatility, base.timeToExpiry);
    const put = bsPutPrice(base.spotPrice, base.strikePrice, base.riskFreeRate, base.dividendYield, base.volatility, base.timeToExpiry);
    const parity = base.spotPrice * Math.exp(-base.dividendYield * base.timeToExpiry)
      - base.strikePrice * Math.exp(-base.riskFreeRate * base.timeToExpiry);
    expect(call - put).toBeCloseTo(parity, 7);
  });

  it('rejects non-finite and non-positive pricing inputs', () => {
    expect(() => bsCallPrice(100, 100, 0.05, Number.NaN, 0.2, 1)).toThrow(/finite/);
    expect(() => bsPutPrice(100, 100, 0.05, 0, 0, 1)).toThrow(/positive/);
  });

  it('analytic delta and vega agree with central finite differences', () => {
    const { callDelta } = bsGreeks(100, 105, 0.05, 0.01, 0.25, 1.3);
    const hS = 0.001;
    const delta = (
      bsCallPrice(100 + hS, 105, 0.05, 0.01, 0.25, 1.3)
      - bsCallPrice(100 - hS, 105, 0.05, 0.01, 0.25, 1.3)
    ) / (2 * hS);
    expect(callDelta).toBeCloseTo(delta, 5);

    const { vega } = bsGreeks(100, 105, 0.05, 0.01, 0.25, 1.3);
    const hVol = 0.0001;
    const vegaPerPoint = (
      bsCallPrice(100, 105, 0.05, 0.01, 0.25 + hVol, 1.3)
      - bsCallPrice(100, 105, 0.05, 0.01, 0.25 - hVol, 1.3)
    ) / (2 * hVol) / 100;
    expect(vega).toBeCloseTo(vegaPerPoint, 4);
  });
});

describe('CRR binomial tree', () => {
  it('satisfies European put-call parity on the same lattice', () => {
    const result = binomialOptionPrices(100, 100, 0.05, 0.02, 0.2, 1, 200, false);
    const parity = 100 * Math.exp(-0.02) - 100 * Math.exp(-0.05);
    expect(result.call - result.put).toBeCloseTo(parity, 10);
  });

  it('American options are not worth less than European options', () => {
    const european = binomialOptionPrices(100, 110, 0.05, 0.02, 0.2, 1, 200, false);
    const american = binomialOptionPrices(100, 110, 0.05, 0.02, 0.2, 1, 200, true);
    expect(american.call).toBeGreaterThanOrEqual(european.call);
    expect(american.put).toBeGreaterThanOrEqual(european.put);
  });

  it('does not exercise a non-dividend-paying American call early', () => {
    const european = binomialOptionPrices(100, 100, 0.05, 0, 0.2, 1, 200, false);
    const american = binomialOptionPrices(100, 100, 0.05, 0, 0.2, 1, 200, true);
    expect(american.call).toBeCloseTo(european.call, 10);
  });

  it('converges toward the Black-Scholes European price as steps increase', () => {
    const result = binomialOptionPrices(
      base.spotPrice, base.strikePrice, base.riskFreeRate, base.dividendYield,
      base.volatility, base.timeToExpiry, 1000, false,
    );
    expect(Math.abs(result.call - bsCallPrice(100, 105, 0.05, 0.01, 0.25, 1.3))).toBeLessThan(0.01);
    expect(Math.abs(result.put - bsPutPrice(100, 105, 0.05, 0.01, 0.25, 1.3))).toBeLessThan(0.01);
  });

  it('rejects invalid risk-neutral probabilities instead of clipping them', () => {
    expect(() => binomialOptionPrices(100, 100, 0.5, 0, 0.01, 1, 1, false)).toThrow(/probability/);
  });

  it('validates display-tree inputs and step counts', () => {
    expect(() => buildTreeLevels(100, 100, 0.05, 0, 0.2, 1, 2.5, false)).toThrow(/integer/);
  });
});

describe('implied volatility', () => {
  it('recovers the volatility used to generate a Black-Scholes market price', () => {
    const marketPrice = bsCallPrice(100, 105, 0.05, 0.01, 0.32, 0.75);
    const solved = impliedVolatility(marketPrice, 100, 105, 0.05, 0.01, 0.75, 'call');
    expect(solved).not.toBeNull();
    expect(solved!).toBeCloseTo(0.32, 4);
  });

  it('returns null for non-finite inputs or invalid solver settings', () => {
    expect(impliedVolatility(5, 100, 100, Number.NaN, 0, 1, 'call')).toBeNull();
    expect(impliedVolatility(5, 100, 100, 0.05, 0, 1, 'call', 0, 100)).toBeNull();
    expect(impliedVolatility(5, 100, 100, 0.05, 0, 1, 'call', 1e-6, 0)).toBeNull();
  });
});

describe('Monte Carlo', () => {
  it('is reproducible for a fixed seed', () => {
    const first = mcEuropeanPrices(100, 100, 0.05, 0.02, 0.2, 1, 20000, 2026);
    const repeated = mcEuropeanPrices(100, 100, 0.05, 0.02, 0.2, 1, 20000, 2026);
    expect(first).toEqual(repeated);
  });

  it('reports the effective number of paths when the requested count is odd', () => {
    const result = mcEuropeanPrices(100, 100, 0.05, 0.02, 0.2, 1, 20001, 44);
    expect(result.simulationsRequested).toBe(20001);
    expect(result.simulationsUsed).toBe(20000);
    expect(result.seed).toBe(44);
  });

  it('reports standard errors and 95% confidence intervals for both payoffs', () => {
    const result = mcEuropeanPrices(100, 100, 0.05, 0.02, 0.2, 1, 50000, 2026);
    const z95 = 1.959963984540054;
    expect(result.callStatistics.standardError).toBeGreaterThan(0);
    expect(result.putStatistics.standardError).toBeGreaterThan(0);
    expect(result.callStatistics.confidenceInterval95.lower)
      .toBeCloseTo(result.call - z95 * result.callStatistics.standardError, 12);
    expect(result.callStatistics.confidenceInterval95.upper)
      .toBeCloseTo(result.call + z95 * result.callStatistics.standardError, 12);
    expect(result.putStatistics.confidenceInterval95.lower)
      .toBeCloseTo(result.put - z95 * result.putStatistics.standardError, 12);
    expect(result.putStatistics.confidenceInterval95.upper)
      .toBeCloseTo(result.put + z95 * result.putStatistics.standardError, 12);
  });

  it('agrees with the independent Black-Scholes values within five estimated standard errors', () => {
    const result = mcEuropeanPrices(100, 100, 0.05, 0.02, 0.2, 1, 100000, 2026);
    const expectedCall = bsCallPrice(100, 100, 0.05, 0.02, 0.2, 1);
    const expectedPut = bsPutPrice(100, 100, 0.05, 0.02, 0.2, 1);
    expect(Math.abs(result.call - expectedCall)).toBeLessThan(5 * result.callStatistics.standardError);
    expect(Math.abs(result.put - expectedPut)).toBeLessThan(5 * result.putStatistics.standardError);
  });

  it('rejects insufficient simulations and invalid seeds', () => {
    expect(() => mcEuropeanPrices(100, 100, 0.05, 0.02, 0.2, 1, 3, 10)).toThrow(/at least 4/);
    expect(() => mcEuropeanPrices(100, 100, 0.05, 0.02, 0.2, 1, 100, -1)).toThrow(/seed/);
    expect(() => mcEuropeanPrices(100, 100, 0.05, 0.02, 0.2, 1, 100, 2.5)).toThrow(/seed/);
  });
});
