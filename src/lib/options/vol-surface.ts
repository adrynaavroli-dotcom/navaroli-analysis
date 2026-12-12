/**
 * Implied Volatility Surface construction.
 *
 * The quote screen applies a vertical-spread monotonicity filter:
 * calls are non-increasing in strike and puts are non-decreasing in strike.
 * It is not a full static-arbitrage test: butterfly convexity and put-call parity
 * are not checked.
 *
 * Calendar total variance is checked at fixed log-moneyness on a common grid,
 * independently of the display axis. This is important because fixed strike is
 * not fixed moneyness when the forward changes with maturity.
 */

import { bsPrice } from './black-scholes';
import { impliedVolatilityBlack76 } from './black76';
import { estimateMarketForward, type MarketForwardEstimate } from './market-forward';

export type SurfaceAxis = 'strike' | 'logMoneyness';

export interface SurfaceQuote {
  strike: number;
  expiration: string;
  timeToExpiry: number;
  type: 'call' | 'put';
  price: number;
  bid: number;
  ask: number;
  volume: number;
  openInterest: number;
  yahooIv: number;
}

export interface SurfacePoint extends SurfaceQuote {
  iv: number;
  logMoneyness: number;
  forward: number;
}

export interface SurfaceForwardEstimate extends MarketForwardEstimate {
  expiration: string;
  timeToExpiry: number;
}

export interface VolSurface {
  x: number[];            // strike or log-moneyness grid
  y: number[];            // time to expiry in years
  z: (number | null)[][]; // implied vol in %; z[yIndex][xIndex]
  priceGrid: (number | null)[][];
  strikeGrid: (number | null)[][];
  expirations: string[];
  points: SurfacePoint[];
  forwards: SurfaceForwardEstimate[];
  axis: SurfaceAxis;
  stats: {
    rawQuotes: number;
    invalidQuotes: number;          // malformed, time-inconsistent or duplicate contracts
    quoteQualityRejected: number;   // no valid two-sided mid or relative bid-ask spread above the threshold
    forwardRejectedExpiries: number; // expiries with too few valid matched near-ATM call/put pairs
    verticalSpreadRejected: number; // call/put price monotonicity only
    wingFiltered: number;           // outside moneyness range or selected OTM wing
    ivRejected: number;              // no valid IV root or IV outside the configured bounds
    solved: number;                  // unique strike points after call/put IV merge
    calendarAdjusted: number;       // nodes raised on the common log-moneyness grid
    atmVol: number | null;
  };
}

const MIN_VOL = 0.005;
const MAX_VOL = 5;
const QUOTE_TIME_TOLERANCE = 1e-10;
const PRICE_BOUND_TOLERANCE = 1e-8;
const DEFAULT_MAX_RELATIVE_SPREAD = 0.75;
const DEFAULT_ATM_PAIR_COUNT = 5;
const DEFAULT_MIN_FORWARD_PAIRS = 3;

/** Inverse Black-Scholes by bisection. Returns null when no valid root is bracketed. */
export function impliedVolatility(
  marketPrice: number,
  s: number,
  k: number,
  r: number,
  q: number,
  t: number,
  type: 'call' | 'put',
  tol = 1e-6,
  maxIter = 100,
): number | null {
  if (![marketPrice, s, k, r, q, t, tol, maxIter].every(Number.isFinite)) return null;
  if (type !== 'call' && type !== 'put') return null;
  if (!(marketPrice > 0) || !(s > 0) || !(k > 0) || !(t > 0)
    || !(tol > 0) || !Number.isSafeInteger(maxIter) || maxIter <= 0) return null;

  const discountedSpot = s * Math.exp(-q * t);
  const discountedStrike = k * Math.exp(-r * t);
  const intrinsic = type === 'call'
    ? Math.max(discountedSpot - discountedStrike, 0)
    : Math.max(discountedStrike - discountedSpot, 0);
  const upperBound = type === 'call' ? discountedSpot : discountedStrike;

  if (marketPrice < intrinsic - PRICE_BOUND_TOLERANCE || marketPrice >= upperBound) return null;

  let lo = MIN_VOL;
  let hi = MAX_VOL;
  const fLo = bsPrice(s, k, r, q, lo, t, type) - marketPrice;
  const fHi = bsPrice(s, k, r, q, hi, t, type) - marketPrice;
  if (!Number.isFinite(fLo) || !Number.isFinite(fHi) || fLo > 0 || fHi < 0) return null;

  for (let i = 0; i < maxIter; i++) {
    const mid = 0.5 * (lo + hi);
    const fMid = bsPrice(s, k, r, q, mid, t, type) - marketPrice;
    if (!Number.isFinite(fMid)) return null;
    if (Math.abs(fMid) < tol || hi - lo < tol) return mid;
    if (fMid < 0) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

/** Validate the numerical and identity fields received from the external quote feed. */
function isValidSurfaceQuote(quote: SurfaceQuote): boolean {
  if (!quote || typeof quote !== 'object') return false;
  if (typeof quote.expiration !== 'string' || !isIsoDate(quote.expiration)) return false;
  if (quote.type !== 'call' && quote.type !== 'put') return false;

  const numericFields = [
    quote.strike, quote.timeToExpiry, quote.price, quote.bid, quote.ask,
    quote.volume, quote.openInterest, quote.yahooIv,
  ];
  return numericFields.every(Number.isFinite)
    && quote.strike > 0
    && quote.timeToExpiry > 0
    && quote.price > 0
    && quote.bid >= 0
    && quote.ask >= 0
    && !(quote.bid > 0 && quote.ask > 0 && quote.bid > quote.ask)
    && quote.volume >= 0
    && quote.openInterest >= 0
    && quote.yahooIv >= 0;
}

/** Drop quotes violating call-price non-increase or put-price non-decrease with strike. */
function verticalSpreadFilter(quotes: SurfaceQuote[]): { kept: SurfaceQuote[]; rejected: number } {
  const kept: SurfaceQuote[] = [];
  let rejected = 0;

  (['call', 'put'] as const).forEach((type) => {
    const slice = quotes.filter((quote) => quote.type === type)
      .sort((a, b) => a.strike - b.strike);
    let previous: SurfaceQuote | null = null;

    for (const quote of slice) {
      if (previous) {
        const strikeChange = quote.strike - previous.strike;
        if (strikeChange > 0) {
          const slope = (quote.price - previous.price) / strikeChange;
          const violatesMonotonicity =
            (type === 'call' && slope > 1e-6)
            || (type === 'put' && slope < -1e-6);
          if (violatesMonotonicity) {
            rejected++;
            continue;
          }
        }
      }
      kept.push(quote);
      previous = quote;
    }
  });

  return { kept, rejected };
}

function interpolate(
  xs: number[],
  ys: (number | null)[],
  target: number,
): number | null {
  if (!Number.isFinite(target) || xs.length === 0 || xs.length !== ys.length) return null;
  if (target < xs[0] || target > xs[xs.length - 1]) return null;

  if (xs.length === 1) return target === xs[0] ? ys[0] : null;

  for (let i = 1; i < xs.length; i++) {
    if (target <= xs[i]) {
      const left = ys[i - 1];
      const right = ys[i];
      if (left === null || right === null) return null;
      const width = xs[i] - xs[i - 1];
      if (!(width > 0)) return null;
      const weight = (target - xs[i - 1]) / width;
      return left * (1 - weight) + right * weight;
    }
  }
  return ys[ys.length - 1];
}

/** Centred 3-point moving average. Missing cells remain missing and are never bridged. */
function smoothRow(row: (number | null)[]): (number | null)[] {
  return row.map((value, index) => {
    if (value === null) return null;
    const neighbours = [row[index - 1], value, row[index + 1]]
      .filter((item): item is number => typeof item === 'number');
    return neighbours.reduce((sum, item) => sum + item, 0) / neighbours.length;
  });
}

export interface BuildSurfaceOptions {
  spot: number;
  riskFreeRate: number;       // flat, continuously compounded annual decimal
  dividendYield: number;      // used only for the theoretical-forward comparison
  axis: SurfaceAxis;
  gridSize?: number;
  moneynessRange?: number;    // keep |log(K/F_market)| <= range
  maxRelativeSpread?: number; // default 0.75, as an example threshold in the Master notes
  atmPairCount?: number;      // default 5 nearest matched strikes
  minForwardPairs?: number;   // default 3 valid matched strikes
}

function marketMid(quote: SurfaceQuote): number | null {
  if (!Number.isFinite(quote.bid) || !Number.isFinite(quote.ask)
    || quote.bid <= 0 || quote.ask <= 0 || quote.ask < quote.bid) return null;
  const mid = (quote.bid + quote.ask) / 2;
  return Number.isFinite(mid) && mid > 0 ? mid : null;
}

function relativeSpread(quote: SurfaceQuote, mid: number): number {
  return (quote.ask - quote.bid) / mid;
}

export function buildVolSurface(
  quotes: SurfaceQuote[],
  opts: BuildSurfaceOptions,
): VolSurface | null {
  if (!opts || !Array.isArray(quotes)) return null;

  const {
    spot, riskFreeRate: r, dividendYield: q, axis,
  } = opts;
  const gridSize = opts.gridSize ?? 40;
  const moneynessRange = opts.moneynessRange ?? 0.6;
  const maxRelativeSpread = opts.maxRelativeSpread ?? DEFAULT_MAX_RELATIVE_SPREAD;
  const atmPairCount = opts.atmPairCount ?? DEFAULT_ATM_PAIR_COUNT;
  const minForwardPairs = opts.minForwardPairs ?? DEFAULT_MIN_FORWARD_PAIRS;

  if (![spot, r, q, gridSize, moneynessRange, maxRelativeSpread, atmPairCount, minForwardPairs]
    .every(Number.isFinite)) return null;
  if (!(spot > 0) || !Number.isSafeInteger(gridSize) || gridSize < 2
    || !(moneynessRange > 0) || !(maxRelativeSpread >= 0)
    || !Number.isSafeInteger(atmPairCount) || atmPairCount < 1
    || !Number.isSafeInteger(minForwardPairs) || minForwardPairs < 1
    || minForwardPairs > atmPairCount
    || (axis !== 'strike' && axis !== 'logMoneyness')) return null;

  const validQuotes = quotes.filter(isValidSurfaceQuote);
  let invalidQuotes = quotes.length - validQuotes.length;
  if (validQuotes.length === 0) return null;

  const byExpiry = new Map<string, SurfaceQuote[]>();
  for (const quote of validQuotes) {
    const expiryQuotes = byExpiry.get(quote.expiration) ?? [];
    expiryQuotes.push(quote);
    byExpiry.set(quote.expiration, expiryQuotes);
  }

  const expirations = [...byExpiry.keys()].sort();
  if (expirations.length < 2) return null;

  let quoteQualityRejected = 0;
  let forwardRejectedExpiries = 0;
  let verticalSpreadRejected = 0;
  let wingFiltered = 0;
  let ivRejected = 0;
  const forwards: SurfaceForwardEstimate[] = [];
  const slices: {
    expiration: string;
    t: number;
    forward: number;
    points: SurfacePoint[];
  }[] = [];

  for (const expiration of expirations) {
    const expiryQuotes = byExpiry.get(expiration)!;

    // Exclude every copy of a duplicated same-expiry, same-side, same-strike contract
    // before calculating the representative expiry T.
    const contractCounts = new Map<string, number>();
    for (const quote of expiryQuotes) {
      const key = `${quote.type}:${quote.strike}`;
      contractCounts.set(key, (contractCounts.get(key) ?? 0) + 1);
    }
    const nonDuplicateQuotes = expiryQuotes.filter((quote) =>
      contractCounts.get(`${quote.type}:${quote.strike}`) === 1,
    );
    invalidQuotes += expiryQuotes.length - nonDuplicateQuotes.length;
    if (nonDuplicateQuotes.length === 0) continue;

    const t = median(nonDuplicateQuotes.map((quote) => quote.timeToExpiry));
    const timeConsistent = nonDuplicateQuotes.filter(
      (quote) => Math.abs(quote.timeToExpiry - t) <= QUOTE_TIME_TOLERANCE,
    );
    invalidQuotes += nonDuplicateQuotes.length - timeConsistent.length;
    if (timeConsistent.length === 0) continue;

    // The Master methodology uses mid quotes. Last traded prices are not substituted
    // when a valid two-sided market is unavailable.
    const marketQuotes: SurfaceQuote[] = [];
    for (const quote of timeConsistent) {
      const mid = marketMid(quote);
      if (mid === null || relativeSpread(quote, mid) > maxRelativeSpread) {
        quoteQualityRejected++;
        continue;
      }
      marketQuotes.push({ ...quote, price: mid });
    }
    if (marketQuotes.length === 0) continue;

    // Market forward from matched call/put pairs, using the median of the nearest
    // near-ATM strikes. q is retained only to compare with the spot/carry forward.
    const forwardEstimate = estimateMarketForward(marketQuotes, {
      spot,
      riskFreeRate: r,
      dividendYield: q,
      timeToExpiry: t,
      atmPairCount,
      minPairs: minForwardPairs,
      maxRelativeSpread,
    });
    if (!forwardEstimate) {
      forwardRejectedExpiries++;
      continue;
    }
    const forward = forwardEstimate.forward;

    const filtered = verticalSpreadFilter(marketQuotes);
    verticalSpreadRejected += filtered.rejected;

    const points: SurfacePoint[] = [];
    for (const quote of filtered.kept) {
      const logMoneyness = Math.log(quote.strike / forward);
      const isOtm = quote.type === 'call'
        ? quote.strike >= forward
        : quote.strike < forward;
      if (!isOtm || Math.abs(logMoneyness) > moneynessRange) {
        wingFiltered++;
        continue;
      }

      const iv = impliedVolatilityBlack76(
        quote.price, forward, quote.strike, r, t, quote.type,
      );
      if (iv === null) {
        ivRejected++;
        continue;
      }
      // quote.price is deliberately overwritten with the valid market mid above.
      points.push({ ...quote, iv, logMoneyness, forward });
    }

    const slicePoints = points.sort((a, b) => a.strike - b.strike);
    if (slicePoints.length >= 4) {
      slices.push({ expiration, t, forward, points: slicePoints });
      forwards.push({ expiration, timeToExpiry: t, ...forwardEstimate });
    }
  }

  if (slices.length < 2) return null;
  slices.sort((a, b) => a.t - b.t);
  for (let i = 1; i < slices.length; i++) {
    if (slices[i].t - slices[i - 1].t <= QUOTE_TIME_TOLERANCE) {
      return null;
    }
  }

  const allPoints = slices.flatMap((slice) => slice.points);
  const displayCoordinate = (point: SurfacePoint) =>
    axis === 'strike' ? point.strike : point.logMoneyness;
  const displayLowers = slices.map((slice) =>
    Math.min(...slice.points.map(displayCoordinate)),
  );
  const displayUppers = slices.map((slice) =>
    Math.max(...slice.points.map(displayCoordinate)),
  );
  const xMin = median(displayLowers);
  const xMax = median(displayUppers);
  if (!(xMax > xMin)) return null;

  const x = Array.from(
    { length: gridSize },
    (_, index) => xMin + ((xMax - xMin) * index) / (gridSize - 1),
  );
  const y = slices.map((slice) => slice.t);

  // The calendar constraint is defined at fixed log-moneyness. Build a common
  // log-moneyness grid for both display modes, interpolate and smooth each slice.
  const calendarLowers = slices.map((slice) =>
    Math.min(...slice.points.map((point) => point.logMoneyness)),
  );
  const calendarUppers = slices.map((slice) =>
    Math.max(...slice.points.map((point) => point.logMoneyness)),
  );
  const calendarMin = median(calendarLowers);
  const calendarMax = median(calendarUppers);
  if (!(calendarMax > calendarMin)) return null;

  const calendarX = Array.from(
    { length: gridSize },
    (_, index) => calendarMin + ((calendarMax - calendarMin) * index) / (gridSize - 1),
  );
  const calendarRows = slices.map((slice) => {
    const points = [...slice.points].sort((a, b) => a.logMoneyness - b.logMoneyness);
    return smoothRow(calendarX.map((coordinate) =>
      interpolate(
        points.map((point) => point.logMoneyness),
        points.map((point) => point.iv * 100),
        coordinate,
      ),
    ));
  });

  // Necessary calendar condition: w(k,T) must be non-decreasing with maturity
  // at each fixed k. This grid adjustment does not imply full static-arbitrage freedom.
  let calendarAdjusted = 0;
  for (let column = 0; column < calendarX.length; column++) {
    let previousVariance: number | null = null;
    for (let row = 0; row < calendarRows.length; row++) {
      const ivPercent = calendarRows[row][column];
      if (ivPercent === null) continue;
      let totalVariance = (ivPercent / 100) ** 2 * y[row];
      if (previousVariance !== null && totalVariance < previousVariance - 1e-9) {
        totalVariance = previousVariance;
        calendarRows[row][column] = Math.sqrt(totalVariance / y[row]) * 100;
        calendarAdjusted++;
      }
      previousVariance = totalVariance;
    }
  }

  const z = axis === 'logMoneyness'
    ? calendarRows
    : slices.map((slice, row) => x.map((strike) => {
      if (!(strike > 0)) return null;
      return interpolate(
        calendarX,
        calendarRows[row],
        Math.log(strike / slice.forward),
      );
    }));

  const priceGrid: (number | null)[][] = [];
  const strikeGrid: (number | null)[][] = [];
  for (const slice of slices) {
    const points = [...slice.points].sort((a, b) => displayCoordinate(a) - displayCoordinate(b));
    const pointXs = points.map(displayCoordinate);
    const prices = points.map((point) => point.price);
    priceGrid.push(x.map((coordinate) => interpolate(pointXs, prices, coordinate)));
    strikeGrid.push(axis === 'strike'
      ? x.map((strike) => strike)
      : x.map((logMoneyness) => slice.forward * Math.exp(logMoneyness)));
  }

  const nearestAtm = slices[0].points.reduce<SurfacePoint | null>((best, point) => {
    if (!best) return point;
    return Math.abs(point.logMoneyness) < Math.abs(best.logMoneyness) ? point : best;
  }, null);

  return {
    x,
    y,
    z,
    priceGrid,
    strikeGrid,
    expirations: slices.map((slice) => slice.expiration),
    points: allPoints,
    forwards,
    axis,
    stats: {
      rawQuotes: quotes.length,
      invalidQuotes,
      quoteQualityRejected,
      forwardRejectedExpiries,
      verticalSpreadRejected,
      wingFiltered,
      ivRejected,
      solved: allPoints.length,
      calendarAdjusted,
      atmVol: nearestAtm ? nearestAtm.iv * 100 : null,
    },
  };
}
