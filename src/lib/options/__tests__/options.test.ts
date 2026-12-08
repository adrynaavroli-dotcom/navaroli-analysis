import { afterEach, describe, expect, it, vi } from 'vitest';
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
};

afterEach(() => vi.restoreAllMocks());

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
    [{ ...base, monteCarloSims: 1 }, 'Monte Carlo simulations'],
    [{ ...base, monteCarloSims: 10.5 }, 'Monte Carlo simulations'],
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
  it('converges to Black-Scholes for a European call within a finite-step tolerance', () => {
    const crr = binomialOptionPrices(100, 105, 0.05, 0.01, 0.25, 1.3, 500, false).call;
    const bsm = bsCallPrice(100, 105, 0.05, 0.01, 0.25, 1.3);
    expect(Math.abs(crr - bsm)).toBeLessThan(0.05);
  });

  it('an American put is not worth less than its European counterpart', () => {
    const european = binomialOptionPrices(100, 110, 0.05, 0, 0.25, 1, 200, false).put;
    const american = binomialOptionPrices(100, 110, 0.05, 0, 0.25, 1, 200, true).put;
    expect(american).toBeGreaterThanOrEqual(european);
  });

  it('rejects invalid probabilities and fractional step counts', () => {
    expect(() => binomialOptionPrices(100, 100, -1, 0, 0.01, 1, 1, false)).toThrow(/probability/);
    expect(() => binomialOptionPrices(100, 100, 0.05, 0, 0.2, 1, 10.5, false)).toThrow(/integer/);
  });

  it('validates display-tree inputs and step counts', () => {
    expect(() => buildTreeLevels(100, 100, 0.05, 0, 0.2, 1, 2.5, false)).toThrow(/integer/);
    expect(() => buildTreeLevels(100, 100, -1, 0, 0.01, 1, 1, false)).toThrow(/probability/);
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
  it('returns finite prices for an explicit, fixed test random stream', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const result = mcEuropeanPrices(100, 105, 0.05, 0.01, 0.25, 1.3, 100);
    expect(Number.isFinite(result.call)).toBe(true);
    expect(Number.isFinite(result.put)).toBe(true);
  });

  it('rejects simulation counts below two and non-integers', () => {
    expect(() => mcEuropeanPrices(100, 100, 0.05, 0, 0.2, 1, 1)).toThrow(/at least 2/);
    expect(() => mcEuropeanPrices(100, 100, 0.05, 0, 0.2, 1, 10.5)).toThrow(/integer/);
  });
});
