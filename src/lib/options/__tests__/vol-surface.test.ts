import { describe, expect, it } from 'vitest';
import { bsCallPrice, bsPutPrice } from '../black-scholes';
import { buildVolSurface, impliedVolatility, type SurfaceQuote } from '../vol-surface';

const SPOT = 100;
const R = 0.02;
const Q = 0.01;
const STRIKES = [90, 95, 98, 100, 102, 105, 110];

function makeQuotes(expiries: Array<{ date: string; t: number; volatility: number }>): SurfaceQuote[] {
  return expiries.flatMap(({ date, t, volatility }) =>
    STRIKES.flatMap((strike) => (['call', 'put'] as const).map((type) => {
      const price = type === 'call'
        ? bsCallPrice(SPOT, strike, R, Q, volatility, t)
        : bsPutPrice(SPOT, strike, R, Q, volatility, t);
      return {
        strike, expiration: date, timeToExpiry: t, type, price,
        bid: Math.max(price - 0.01, 0), ask: price + 0.01,
        volume: 100, openInterest: 500, yahooIv: volatility,
      };
    })),
  );
}
const normalQuotes = () => makeQuotes([
  { date: '2027-06-18', t: 0.5, volatility: 0.25 },
  { date: '2027-12-17', t: 1, volatility: 0.22 },
]);
const opts = { spot: SPOT, riskFreeRate: R, dividendYield: Q, axis: 'logMoneyness' as const };

describe('implied volatility surface', () => {
  it.each([
    ['call', 105, 0.75, 0.32],
    ['put', 95, 1.25, 0.28],
  ] as const)('recovers a Black-Scholes %s volatility', (type, strike, t, sigma) => {
    const price = type === 'call'
      ? bsCallPrice(100, strike, 0.05, 0.01, sigma, t)
      : bsPutPrice(100, strike, 0.05, 0.01, sigma, t);
    expect(impliedVolatility(price, 100, strike, 0.05, 0.01, t, type)).toBeCloseTo(sigma, 4);
  });

  it('rejects invalid quote fields, crossed markets and non-ISO expiries', () => {
    const quotes = normalQuotes();
    quotes[0] = { ...quotes[0], bid: 2, ask: 1 };
    quotes[1] = { ...quotes[1], strike: Number.NaN };
    quotes[2] = { ...quotes[2], expiration: '2027-02-30' };
    const surface = buildVolSurface(quotes, opts);
    expect(surface).not.toBeNull();
    expect(surface!.stats.invalidQuotes).toBe(3);
  });

  it('excludes all copies of duplicate same-side contracts', () => {
    const quotes = normalQuotes();
    quotes.push({ ...quotes[0] });
    const surface = buildVolSurface(quotes, opts);
    expect(surface).not.toBeNull();
    expect(surface!.stats.invalidQuotes).toBe(2);
  });

  it('rejects both copies when a duplicate has inconsistent time to expiry', () => {
    const quotes = normalQuotes();
    quotes.push({
      ...quotes[0],
      timeToExpiry: quotes[0].timeToExpiry + 1e-5,
    });

    const surface = buildVolSurface(quotes, opts);
    expect(surface).not.toBeNull();
    expect(surface!.stats.invalidQuotes).toBe(2);
    expect(surface!.points.some((point) =>
      point.expiration === quotes[0].expiration
      && point.strike === quotes[0].strike
      && point.type === quotes[0].type,
    )).toBe(false);
  });

  it('excludes quotes whose time to expiry is inconsistent within an expiry', () => {
    const quotes = normalQuotes();
    quotes.push({ ...quotes[0], strike: 93, timeToExpiry: quotes[0].timeToExpiry + 1e-5 });
    const surface = buildVolSurface(quotes, opts);
    expect(surface).not.toBeNull();
    expect(surface!.stats.invalidQuotes).toBe(1);
  });

  it('applies the vertical-spread monotonicity screen', () => {
    const quotes = normalQuotes();
    const call100 = quotes.find(q => q.expiration === '2027-06-18' && q.type === 'call' && q.strike === 100)!;
    const call102 = quotes.find(q => q.expiration === '2027-06-18' && q.type === 'call' && q.strike === 102)!;
    call102.price = call100.price + 0.5;
    call102.bid = call102.price - 0.01;
    call102.ask = call102.price + 0.01;
    const surface = buildVolSurface(quotes, opts);
    expect(surface).not.toBeNull();
    expect(surface!.stats.verticalSpreadRejected).toBe(1);
  });

  it('does not extrapolate outside the available quote range', () => {
    const surface = buildVolSurface(normalQuotes(), opts);
    expect(surface).not.toBeNull();
    expect(surface!.z.some(row => row.some(value => value === null))).toBe(true);
  });

  it('enforces non-decreasing total variance at fixed log-moneyness', () => {
    const quotes = makeQuotes([
      { date: '2027-06-18', t: 0.5, volatility: 0.35 },
      { date: '2027-12-17', t: 1, volatility: 0.14 },
    ]);
    const surface = buildVolSurface(quotes, opts);
    expect(surface).not.toBeNull();
    expect(surface!.stats.calendarAdjusted).toBeGreaterThan(0);
    for (let column = 0; column < surface!.x.length; column++) {
      let previous: number | null = null;
      for (let row = 0; row < surface!.y.length; row++) {
        const iv = surface!.z[row][column];
        if (iv === null) continue;
        const variance = (iv / 100) ** 2 * surface!.y[row];
        if (previous !== null) expect(variance + 1e-9).toBeGreaterThanOrEqual(previous);
        previous = variance;
      }
    }
  });

  it('applies the same calendar constraint irrespective of display axis', () => {
    const quotes = makeQuotes([
      { date: '2027-06-18', t: 0.5, volatility: 0.35 },
      { date: '2027-12-17', t: 1, volatility: 0.14 },
    ]);
    const byMoneyness = buildVolSurface(quotes, opts);
    const byStrike = buildVolSurface(quotes, { ...opts, axis: 'strike' });
    expect(byMoneyness).not.toBeNull();
    expect(byStrike).not.toBeNull();
    expect(byMoneyness!.stats.calendarAdjusted).toBe(byStrike!.stats.calendarAdjusted);
  });

  it('rejects invalid surface options', () => {
    expect(buildVolSurface(normalQuotes(), { ...opts, spot: 0 })).toBeNull();
    expect(buildVolSurface(normalQuotes(), { ...opts, gridSize: 1 })).toBeNull();
  });
});
