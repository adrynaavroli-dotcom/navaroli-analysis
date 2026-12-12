/**
 * Black's 1976 option model on a forward.
 *
 * The implementation reuses the tested BSM normal-CDF and payoff kernel through
 * the identity Black76(F,K,r,sigma,T) = exp(-rT) * BSM(F,K,0,0,sigma,T).
 */
import { bsPrice } from './black-scholes';

export type Black76OptionType = 'call' | 'put';

const MIN_VOLATILITY = 1e-4;
const MAX_VOLATILITY = 5;
const PRICE_BOUND_TOLERANCE = 1e-8;

function validInputs(
  forward: number,
  strike: number,
  rate: number,
  volatility: number,
  timeToExpiry: number,
): boolean {
  return [forward, strike, rate, volatility, timeToExpiry].every(Number.isFinite)
    && forward > 0 && strike > 0 && volatility > 0 && timeToExpiry > 0;
}

/** Discounted Black-76 price for a European option on a forward. */
export function black76Price(
  forward: number,
  strike: number,
  rate: number,
  volatility: number,
  timeToExpiry: number,
  type: Black76OptionType,
): number {
  if (!validInputs(forward, strike, rate, volatility, timeToExpiry)) {
    throw new Error('Black-76 requires finite inputs and positive F, K, volatility and T.');
  }
  if (type !== 'call' && type !== 'put') throw new Error('Option type must be call or put.');
  return Math.exp(-rate * timeToExpiry)
    * bsPrice(forward, strike, 0, 0, volatility, timeToExpiry, type);
}

/**
 * Invert a European Black-76 price by bisection.
 * The market price must lie strictly inside the discounted no-arbitrage bounds.
 */
export function impliedVolatilityBlack76(
  marketPrice: number,
  forward: number,
  strike: number,
  rate: number,
  timeToExpiry: number,
  type: Black76OptionType,
  tolerance = 1e-6,
  maxIterations = 100,
): number | null {
  if (![marketPrice, forward, strike, rate, timeToExpiry, tolerance, maxIterations]
    .every(Number.isFinite)) return null;
  if (type !== 'call' && type !== 'put') return null;
  if (!(marketPrice > 0) || !(forward > 0) || !(strike > 0) || !(timeToExpiry > 0)
    || !(tolerance > 0) || !Number.isSafeInteger(maxIterations) || maxIterations <= 0) return null;

  const discount = Math.exp(-rate * timeToExpiry);
  const lowerBound = discount * (type === 'call'
    ? Math.max(forward - strike, 0)
    : Math.max(strike - forward, 0));
  const upperBound = discount * (type === 'call' ? forward : strike);

  if (marketPrice < lowerBound - PRICE_BOUND_TOLERANCE || marketPrice >= upperBound) return null;

  let low = MIN_VOLATILITY;
  let high = MAX_VOLATILITY;
  const fLow = black76Price(forward, strike, rate, low, timeToExpiry, type) - marketPrice;
  const fHigh = black76Price(forward, strike, rate, high, timeToExpiry, type) - marketPrice;
  if (!Number.isFinite(fLow) || !Number.isFinite(fHigh) || fLow > 0 || fHigh < 0) return null;

  for (let iteration = 0; iteration < maxIterations; iteration++) {
    const mid = 0.5 * (low + high);
    const error = black76Price(forward, strike, rate, mid, timeToExpiry, type) - marketPrice;
    if (!Number.isFinite(error)) return null;
    if (Math.abs(error) < tolerance || high - low < tolerance) return mid;
    if (error < 0) low = mid;
    else high = mid;
  }
  return 0.5 * (low + high);
}
