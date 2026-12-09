/**
 * Options Pricing Engine
 * Orchestrates Black-Scholes, Binomial CRR, and Monte Carlo models
 */

import { bsCallPrice, bsPutPrice } from './black-scholes';
import { binomialOptionPrices } from './binomial';
import { mcEuropeanPrices, type MonteCarloStatistics } from './monte-carlo';

export { bsCallPrice, bsPutPrice, bsGreeks, type OptionGreeks } from './black-scholes';
export { binomialOptionPrices, buildTreeLevels, type TreeNode } from './binomial';
export { mcEuropeanPrices, type MonteCarloPrices, type MonteCarloStatistics } from './monte-carlo';

export type ExerciseStyle = 'european' | 'american';

export interface ModelResult {
  label: string;
  call: number | null;
  put: number | null;
  callStatistics?: MonteCarloStatistics;
  putStatistics?: MonteCarloStatistics;
  simulationsRequested?: number;
  simulationsUsed?: number;
  seed?: number | null;
}

export interface OptionInputs {
  spotPrice: number;
  strikePrice: number;
  riskFreeRate: number;
  dividendYield: number;
  volatility: number;
  timeToExpiry: number;
  exerciseStyle: ExerciseStyle;
  binomialSteps: number;
  monteCarloSims: number;
  monteCarloSeed?: number;
}

export interface ValuationOutput {
  effectiveMethod: string;
  effectiveLabel: string;
  models: Record<string, ModelResult>;
}

export function validateOptionInputs(inputs: OptionInputs): string | null {
  const {
    spotPrice,
    strikePrice,
    riskFreeRate,
    dividendYield,
    volatility,
    timeToExpiry,
    exerciseStyle,
    binomialSteps,
    monteCarloSims,
    monteCarloSeed,
  } = inputs;

  if (!Number.isFinite(spotPrice) || spotPrice <= 0) return 'Spot price must be a finite positive number.';
  if (!Number.isFinite(strikePrice) || strikePrice <= 0) return 'Strike price must be a finite positive number.';
  if (!Number.isFinite(riskFreeRate)) return 'Risk-free rate must be a finite number.';
  if (!Number.isFinite(dividendYield)) return 'Dividend yield must be a finite number.';
  if (!Number.isFinite(volatility) || volatility <= 0) return 'Volatility must be a finite positive number.';
  if (!Number.isFinite(timeToExpiry) || timeToExpiry <= 0) return 'Time to expiry must be a finite positive number.';
  if (exerciseStyle !== 'european' && exerciseStyle !== 'american') return 'Exercise style must be European or American.';
  if (!Number.isSafeInteger(binomialSteps) || binomialSteps <= 0) return 'Binomial steps must be a positive integer.';
  if (!Number.isSafeInteger(monteCarloSims) || monteCarloSims < 4) return 'Monte Carlo simulations must be an integer of at least 4.';
  if (monteCarloSeed !== undefined && (
    !Number.isSafeInteger(monteCarloSeed) || monteCarloSeed < 0 || monteCarloSeed > 0xffffffff
  )) return 'Monte Carlo seed must be an unsigned 32-bit integer.';
  return null;
}

export function computeValuations(inputs: OptionInputs): ValuationOutput {
  const inputError = validateOptionInputs(inputs);
  if (inputError) throw new Error(inputError);

  const {
    spotPrice: s,
    strikePrice: k,
    riskFreeRate: r,
    dividendYield: q,
    volatility: sigma,
    timeToExpiry: t,
    exerciseStyle,
    binomialSteps,
    monteCarloSims,
    monteCarloSeed,
  } = inputs;

  const isAmerican = exerciseStyle === 'american';
  const models: Record<string, ModelResult> = {};

  models['Black-Scholes'] = {
    label: isAmerican ? 'Black-Scholes European (proxy)' : 'Black-Scholes European',
    call: bsCallPrice(s, k, r, q, sigma, t),
    put: bsPutPrice(s, k, r, q, sigma, t),
  };

  const mc = mcEuropeanPrices(
    s, k, r, q, sigma, t, monteCarloSims, monteCarloSeed ?? DEFAULT_MC_SEED,
  );
  models['Monte Carlo'] = {
    label: isAmerican ? 'Monte Carlo European (proxy)' : 'Monte Carlo European',
    call: mc.call,
    put: mc.put,
    callStatistics: mc.callStatistics,
    putStatistics: mc.putStatistics,
    simulationsRequested: mc.simulationsRequested,
    simulationsUsed: mc.simulationsUsed,
    seed: mc.seed,
  };

  const bin = binomialOptionPrices(s, k, r, q, sigma, t, binomialSteps, isAmerican);
  models['Binomial'] = {
    label: `Binomial CRR (${binomialSteps} steps)`,
    call: bin.call,
    put: bin.put,
  };

  const effectiveMethod = isAmerican ? 'Binomial' : 'Black-Scholes';

  return {
    effectiveMethod,
    effectiveLabel: models[effectiveMethod].label,
    models,
  };
}

export const DEFAULT_BINOMIAL_STEPS = 500;
export const DEFAULT_MC_SIMULATIONS = 25000;
export const DEFAULT_MC_SEED = 20261208;
