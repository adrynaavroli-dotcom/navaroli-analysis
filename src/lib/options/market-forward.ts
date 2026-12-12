/**
 * Market-implied forward estimation from European put-call parity.
 *
 * For matched call/put mids at a common strike:
 * F(K,T) = K + exp(rT) * (C_mid - P_mid).
 * The expiry estimate is the median of up to five matched strikes nearest spot.
 */
export interface ForwardMarketQuote {
  strike: number;
  type: 'call' | 'put';
  bid: number;
  ask: number;
}

export interface ForwardEstimateOptions {
  spot: number;
  riskFreeRate: number;
  dividendYield: number;
  timeToExpiry: number;
  atmPairCount?: number;
  minPairs?: number;
  maxRelativeSpread?: number;
}

export interface MarketForwardEstimate {
  forward: number;
  theoreticalForward: number;
  impliedCarry: number;
  pairedStrikes: number;
  usedPairs: number;
  medianAbsoluteDeviation: number;
  pairForwards: Array<{ strike: number; forward: number; relativeDistanceToSpot: number }>;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function midAndRelativeSpread(quote: ForwardMarketQuote, maxRelativeSpread: number): number | null {
  if (![quote.strike, quote.bid, quote.ask].every(Number.isFinite)
    || quote.strike <= 0 || quote.bid <= 0 || quote.ask <= 0 || quote.ask < quote.bid) return null;
  const mid = (quote.bid + quote.ask) / 2;
  const relativeSpread = (quote.ask - quote.bid) / mid;
  return Number.isFinite(relativeSpread) && relativeSpread <= maxRelativeSpread ? mid : null;
}

/** Return null if there are too few valid, matched, near-ATM call/put pairs. */
export function estimateMarketForward(
  quotes: ForwardMarketQuote[],
  options: ForwardEstimateOptions,
): MarketForwardEstimate | null {
  const {
    spot, riskFreeRate, dividendYield, timeToExpiry,
    atmPairCount = 5, minPairs = 3, maxRelativeSpread = 0.75,
  } = options;

  if (![spot, riskFreeRate, dividendYield, timeToExpiry, atmPairCount, minPairs, maxRelativeSpread]
    .every(Number.isFinite)
    || spot <= 0 || timeToExpiry <= 0
    || !Number.isSafeInteger(atmPairCount) || atmPairCount < 1
    || !Number.isSafeInteger(minPairs) || minPairs < 1 || minPairs > atmPairCount
    || maxRelativeSpread < 0) return null;

  const byStrike = new Map<number, { call?: number; put?: number }>();
  for (const quote of quotes) {
    const mid = midAndRelativeSpread(quote, maxRelativeSpread);
    if (mid === null) continue;
    const pair = byStrike.get(quote.strike) ?? {};
    if (quote.type === 'call') pair.call = mid;
    else if (quote.type === 'put') pair.put = mid;
    byStrike.set(quote.strike, pair);
  }

  const candidates: MarketForwardEstimate['pairForwards'] = [];
  const discountGrowth = Math.exp(riskFreeRate * timeToExpiry);
  for (const [strike, pair] of byStrike) {
    if (pair.call === undefined || pair.put === undefined) continue;
    const forward = strike + discountGrowth * (pair.call - pair.put);
    if (!Number.isFinite(forward) || forward <= 0) continue;
    candidates.push({
      strike,
      forward,
      relativeDistanceToSpot: Math.abs(strike / spot - 1),
    });
  }

  candidates.sort((a, b) =>
    a.relativeDistanceToSpot - b.relativeDistanceToSpot || a.strike - b.strike,
  );
  const selected = candidates.slice(0, atmPairCount);
  if (selected.length < minPairs) return null;

  const forward = median(selected.map((pair) => pair.forward));
  const medianAbsoluteDeviation = median(selected.map((pair) => Math.abs(pair.forward - forward)));
  if (!Number.isFinite(forward) || forward <= 0) return null;

  return {
    forward,
    theoreticalForward: spot * Math.exp((riskFreeRate - dividendYield) * timeToExpiry),
    impliedCarry: riskFreeRate - Math.log(forward / spot) / timeToExpiry,
    pairedStrikes: candidates.length,
    usedPairs: selected.length,
    medianAbsoluteDeviation,
    pairForwards: selected,
  };
}
