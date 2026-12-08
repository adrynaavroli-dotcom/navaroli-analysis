#!/usr/bin/env bun
/**
 * Cross-runtime benchmark: Navaroli TypeScript vs the independently generated Python fixture.
 *
 * Run:
 *   bun validation/run-options-reference.ts /path/to/options-reference.json
 *
 * The fixture is generated in CI from the pinned upstream repository. No reference package is
 * installed in the production application or added to package.json.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { bsCallPrice, bsGreeks, bsPutPrice } from "../src/lib/options/black-scholes";
import { impliedVolatility } from "../src/lib/options/vol-surface";

const EXPECTED_REFERENCE_COMMIT = "9afe48b5f71335102d30151f3c53fc190761823f";
const PRICE_ABS_TOL = 1e-5;
const GREEK_TOL = {
  delta: 1e-7,
  gamma: 1e-10,
  vega: 1e-8,
  theta: 2e-9,
  rho: 1e-7,
};
const IV_ABS_TOL = 2e-6;

type OptionType = "call" | "put";
type Inputs = {
  spot: number;
  strike: number;
  timeToExpiry: number;
  riskFreeRate: number;
  dividendYield: number;
  volatility: number;
};
type ReferenceGreeks = {
  deltaPerSpotUnit: number;
  gammaPerSpotUnitSquared: number;
  vegaPerVolatilityUnit: number;
  thetaPerYear: number;
  rhoPerRateUnit: number;
};
type BenchmarkCase = {
  id: string;
  inputs: Inputs;
  prices: Record<OptionType, number>;
  greeks: Record<OptionType, ReferenceGreeks>;
  impliedVolatilities: Record<OptionType, { sigma: number; converged: boolean }>;
};
type Fixture = {
  schemaVersion: number;
  reference: { repository: string; commit: string; packageVersion: string };
  scenarios: BenchmarkCase[];
};

function assertWithin(label: string, actual: number, expected: number, tolerance: number): number {
  const error = Math.abs(actual - expected);
  if (!Number.isFinite(actual) || error > tolerance) {
    throw new Error(
      `${label}: actual=${actual}, expected=${expected}, absError=${error}, tolerance=${tolerance}`,
    );
  }
  return error;
}

function main(): void {
  const fixturePath = process.argv[2];
  if (!fixturePath) {
    throw new Error("Usage: bun validation/run-options-reference.ts <reference-fixture.json>");
  }

  const fixture = JSON.parse(readFileSync(resolve(fixturePath), "utf8")) as Fixture;
  if (fixture.schemaVersion !== 1) throw new Error("Unsupported benchmark fixture schema.");
  if (fixture.reference.repository !== "anamankev/options-pricing-engine") {
    throw new Error("Unexpected reference repository in benchmark fixture.");
  }
  if (fixture.reference.commit !== EXPECTED_REFERENCE_COMMIT) {
    throw new Error("Reference fixture was not generated from the pinned commit.");
  }
  if (fixture.scenarios.length !== 6) {
    throw new Error(`Expected 6 benchmark scenarios, received ${fixture.scenarios.length}.`);
  }

  let maxPriceError = 0;
  let maxGreekError = { delta: 0, gamma: 0, vega: 0, theta: 0, rho: 0 };
  let maxIvError = 0;
  let comparisons = 0;

  for (const scenario of fixture.scenarios) {
    const { spot, strike, timeToExpiry: t, riskFreeRate: r, dividendYield: q, volatility } =
      scenario.inputs;

    const callPrice = bsCallPrice(spot, strike, r, q, volatility, t);
    const putPrice = bsPutPrice(spot, strike, r, q, volatility, t);
    maxPriceError = Math.max(
      maxPriceError,
      assertWithin(`${scenario.id} call price`, callPrice, scenario.prices.call, PRICE_ABS_TOL),
      assertWithin(`${scenario.id} put price`, putPrice, scenario.prices.put, PRICE_ABS_TOL),
    );
    comparisons += 2;

    const actualGreeks = bsGreeks(spot, strike, r, q, volatility, t);
    const callRef = scenario.greeks.call;
    const putRef = scenario.greeks.put;
    const greekComparisons: Array<[keyof typeof GREEK_TOL, number, number]> = [
      ["delta", actualGreeks.callDelta, callRef.deltaPerSpotUnit],
      ["delta", actualGreeks.putDelta, putRef.deltaPerSpotUnit],
      ["gamma", actualGreeks.gamma, callRef.gammaPerSpotUnitSquared],
      ["vega", actualGreeks.vega, callRef.vegaPerVolatilityUnit / 100],
      ["theta", actualGreeks.callTheta, callRef.thetaPerYear / 365],
      ["theta", actualGreeks.putTheta, putRef.thetaPerYear / 365],
      ["rho", actualGreeks.callRho, callRef.rhoPerRateUnit / 100],
      ["rho", actualGreeks.putRho, putRef.rhoPerRateUnit / 100],
    ];

    for (const [name, actual, expected] of greekComparisons) {
      const error = assertWithin(
        `${scenario.id} ${name}`,
        actual,
        expected,
        GREEK_TOL[name],
      );
      maxGreekError[name] = Math.max(maxGreekError[name], error);
      comparisons += 1;
    }

    for (const optionType of ["call", "put"] as const) {
      const refPrice = scenario.prices[optionType];
      const referenceIv = scenario.impliedVolatilities[optionType];
      if (!referenceIv.converged) {
        throw new Error(`${scenario.id} ${optionType}: reference IV did not converge.`);
      }
      assertWithin(
        `${scenario.id} reference ${optionType} IV round-trip`,
        referenceIv.sigma,
        volatility,
        1e-10,
      );

      const actualIv = impliedVolatility(
        refPrice,
        spot,
        strike,
        r,
        q,
        t,
        optionType,
      );
      if (actualIv === null) {
        throw new Error(`${scenario.id} ${optionType}: Navaroli IV solver returned null.`);
      }
      const error = assertWithin(
        `${scenario.id} Navaroli ${optionType} IV from reference price`,
        actualIv,
        volatility,
        IV_ABS_TOL,
      );
      maxIvError = Math.max(maxIvError, error);
      comparisons += 1;
    }
  }

  console.log(
    JSON.stringify(
      {
        result: "PASS",
        reference: fixture.reference,
        scenarios: fixture.scenarios.length,
        comparisons,
        tolerances: {
          priceAbsolute: PRICE_ABS_TOL,
          greeksAbsolute: GREEK_TOL,
          impliedVolatilityAbsolute: IV_ABS_TOL,
        },
        maximumAbsoluteErrors: {
          price: maxPriceError,
          greeks: maxGreekError,
          impliedVolatility: maxIvError,
        },
      },
      null,
      2,
    ),
  );
}

main();
