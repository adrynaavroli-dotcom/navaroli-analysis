import { describe, expect, it } from 'vitest';
import { bsCallPrice, bsPutPrice } from '../black-scholes';
import { estimateMarketForward, type ForwardMarketQuote } from '../market-forward';

function makePairs(forward: number, rate: number, time: number): ForwardMarketQuote[] {
  const strikes = [90, 95, 98, 100, 102, 105, 110];
  return strikes.flatMap((strike) => {
    const undiscountedSpot = forward;
    const call = Math.exp(-rate * time) * bsCallPrice(undiscountedSpot, strike, 0, 0, 0.25, time);
    const put = Math.exp(-rate * time) * bsPutPrice(undiscountedSpot, strike, 0, 0, 0.25, time);
    return [
      { strike, type: 'call' as const, bid: call - 0.01, ask: call + 0.01 },
      { strike, type: 'put' as const, bid: put - 0.01, ask: put + 0.01 },
    ];
  });
}

describe('market-implied forward estimation', () => {
  it('recovers a forward from matched near-ATM call/put mid quotes', () => {
    const forward = 103.25;
    const estimate = estimateMarketForward(makePairs(forward, 0.03, 0.75), {
      spot: 100, riskFreeRate: 0.03, dividendYield: 0.01, timeToExpiry: 0.75,
    });
    expect(estimate).not.toBeNull();
    expect(estimate!.forward).toBeCloseTo(forward, 8);
    expect(estimate!.usedPairs).toBe(5);
    expect(estimate!.pairedStrikes).toBe(7);
  });

  it('uses the nearest strikes and the median so a far-wing outlier does not move the estimate', () => {
    const quotes = makePairs(103.25, 0.03, 0.75);
    const farCall = quotes.find((quote) => quote.strike === 90 && quote.type === 'call')!;
    farCall.bid *= 4;
    farCall.ask *= 4;
    const estimate = estimateMarketForward(quotes, {
      spot: 100, riskFreeRate: 0.03, dividendYield: 0.01, timeToExpiry: 0.75,
    });
    expect(estimate).not.toBeNull();
    expect(estimate!.forward).toBeCloseTo(103.25, 8);
    expect(estimate!.pairForwards.every((pair) => pair.strike !== 90)).toBe(true);
  });

  it('requires a minimum number of valid two-sided matched pairs', () => {
    const quotes = makePairs(103.25, 0.03, 0.75).filter((quote) => quote.strike <= 95);
    const estimate = estimateMarketForward(quotes, {
      spot: 100, riskFreeRate: 0.03, dividendYield: 0.01, timeToExpiry: 0.75,
    });
    expect(estimate).toBeNull();
  });

  it('rejects crossed or excessively wide pair quotes', () => {
    const quotes = makePairs(103.25, 0.03, 0.75);
    quotes[0] = { ...quotes[0], bid: 2, ask: 1 };
    quotes[2] = { ...quotes[2], bid: 0.01, ask: 100 };
    const estimate = estimateMarketForward(quotes, {
      spot: 100, riskFreeRate: 0.03, dividendYield: 0.01, timeToExpiry: 0.75,
    });
    expect(estimate).not.toBeNull();
    expect(estimate!.pairedStrikes).toBeLessThan(7);
  });
});
