import { describe, expect, it } from 'vitest';
import { bsCallPrice, bsPutPrice } from '../black-scholes';
import { black76Price, impliedVolatilityBlack76 } from '../black76';

describe('Black-76 forward option pricing', () => {
  it.each(['call', 'put'] as const)('matches Black-Scholes by the forward identity for a %s', (type) => {
    const spot = 100;
    const strike = 105;
    const rate = 0.04;
    const dividend = 0.015;
    const time = 0.8;
    const volatility = 0.27;
    const forward = spot * Math.exp((rate - dividend) * time);
    const blackScholes = type === 'call'
      ? bsCallPrice(spot, strike, rate, dividend, volatility, time)
      : bsPutPrice(spot, strike, rate, dividend, volatility, time);
    expect(black76Price(forward, strike, rate, volatility, time, type))
      .toBeCloseTo(blackScholes, 10);
  });

  it.each(['call', 'put'] as const)('recovers a %s implied volatility from Black-76 price', (type) => {
    const price = black76Price(102.5, 100, 0.03, 0.31, 0.7, type);
    const solved = impliedVolatilityBlack76(price, 102.5, 100, 0.03, 0.7, type);
    expect(solved).not.toBeNull();
    expect(solved).toBeCloseTo(0.31, 5);
  });

  it('rejects prices outside discounted no-arbitrage bounds', () => {
    expect(impliedVolatilityBlack76(0.01, 100, 90, 0.05, 1, 'call')).toBeNull();
    expect(impliedVolatilityBlack76(100, 100, 90, 0.05, 1, 'call')).toBeNull();
  });

  it('rejects invalid solver settings and non-finite inputs', () => {
    expect(impliedVolatilityBlack76(5, 100, 100, Number.NaN, 1, 'call')).toBeNull();
    expect(impliedVolatilityBlack76(5, 100, 100, 0.05, 1, 'call', 0, 100)).toBeNull();
    expect(() => black76Price(100, 100, 0.05, 0, 1, 'call')).toThrow(/positive/);
  });
});
