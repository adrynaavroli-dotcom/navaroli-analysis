#!/usr/bin/env bun
/**
 * Independent CRR and Monte Carlo validation.
 *
 * CRR is compared path-for-path by model convention against a pinned Python implementation.
 * Monte Carlo uses independent random streams and is compared through the combined standard error.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { bsCallPrice, bsPutPrice } from "../src/lib/options/black-scholes";
import { binomialOptionPrices } from "../src/lib/options/binomial";
import { mcEuropeanPrices } from "../src/lib/options/monte-carlo";

const EXPECTED_REFERENCE_COMMIT = "9afe48b5f71335102d30151f3c53fc190761823f";
const CRR_STEPS = 201;
const MC_PATHS = 100_000;
const MC_SEED_BASE = 734_915;
const TREE_ABS_TOL = 1e-8;
const MC_MAX_COMBINED_Z = 6;

type OptionType = "call" | "put";
type ExerciseStyle = "european" | "american";
type Inputs = {
  spot: number;
  strike: number;
  timeToExpiry: number;
  riskFreeRate: number;
  dividendYield: number;
  volatility: number;
};
type TreePrices = Record<OptionType, number>;
type MonteCarloReference = {
  estimate: number;
  standardError: number;
  confidenceInterval95: { lower: number; upper: number };
  paths: number;
  method: string;
  seed: number;
};
type Scenario = {
  id: string;
  inputs: Inputs;
  crr: Record<ExerciseStyle, TreePrices>;
  monteCarlo: Record<OptionType, MonteCarloReference>;
};
type Fixture = {
  schemaVersion: number;
  reference: { repository: string; commit: string };
  methodology: {
    crrSteps: number;
    monteCarloPaths: number;
    monteCarloSeedBase: number;
    monteCarloMethod: string;
  };
  scenarios: Scenario[];
};

function assertFinite(label: string, value: number): void {
  if (!Number.isFinite(value)) throw new Error(`${label}: non-finite value ${value}`);
}

function assertWithinAbsolute(label: string, actual: number, expected: number, tolerance: number): number {
  assertFinite(label, actual);
  const error = Math.abs(actual - expected);
  if (error > tolerance) {
    throw new Error(`${label}: actual=${actual}, expected=${expected}, absError=${error}, tolerance=${tolerance}`);
  }
  return error;
}

function main(): void {
  const fixturePath = process.argv[2];
  if (!fixturePath) {
    throw new Error("Usage: bun validation/run-options-phase1c.ts <phase1c-reference.json>");
  }

  const fixture = JSON.parse(readFileSync(resolve(fixturePath), "utf8")) as Fixture;
  if (fixture.schemaVersion !== 1) throw new Error("Unsupported Phase 1C fixture schema.");
  if (fixture.reference.repository !== "anamankev/options-pricing-engine") {
    throw new Error("Unexpected Phase 1C reference repository.");
  }
  if (fixture.reference.commit !== EXPECTED_REFERENCE_COMMIT) {
    throw new Error("Phase 1C fixture is not pinned to the reviewed reference commit.");
  }
  if (fixture.scenarios.length !== 6) throw new Error("Expected six Phase 1C scenarios.");
  if (fixture.methodology.crrSteps !== CRR_STEPS) throw new Error("Unexpected CRR reference step count.");
  if (fixture.methodology.monteCarloPaths !== MC_PATHS) throw new Error("Unexpected Monte Carlo reference path count.");
  if (fixture.methodology.monteCarloSeedBase !== MC_SEED_BASE) throw new Error("Unexpected Monte Carlo reference seed.");
  if (fixture.methodology.monteCarloMethod !== "antithetic") throw new Error("Unexpected reference Monte Carlo method.");

  let crrComparisons = 0;
  let maxCrrAbsError = 0;
  let mcComparisons = 0;
  let maxMcCombinedZ = 0;
  let maxMcVsBlackScholesZ = 0;

  for (const [scenarioIndex, scenario] of fixture.scenarios.entries()) {
    const { spot, strike, timeToExpiry: t, riskFreeRate: r, dividendYield: q, volatility } =
      scenario.inputs;

    for (const exerciseStyle of ["european", "american"] as const) {
      const navaroliTree = binomialOptionPrices(
        spot, strike, r, q, volatility, t, CRR_STEPS, exerciseStyle === "american",
      );
      for (const optionType of ["call", "put"] as const) {
        const error = assertWithinAbsolute(
          `${scenario.id} CRR ${exerciseStyle} ${optionType}`,
          navaroliTree[optionType],
          scenario.crr[exerciseStyle][optionType],
          TREE_ABS_TOL,
        );
        maxCrrAbsError = Math.max(maxCrrAbsError, error);
        crrComparisons += 1;
      }
    }

    const seed = MC_SEED_BASE + scenarioIndex;
    const navaroliMc = mcEuropeanPrices(
      spot, strike, r, q, volatility, t, MC_PATHS, seed,
    );
    const analyticCall = bsCallPrice(spot, strike, r, q, volatility, t);
    const analyticPut = bsPutPrice(spot, strike, r, q, volatility, t);

    for (const optionType of ["call", "put"] as const) {
      const reference = scenario.monteCarlo[optionType];
      if (reference.method !== "antithetic" || reference.paths !== MC_PATHS || reference.seed !== seed) {
        throw new Error(`${scenario.id} ${optionType}: reference Monte Carlo metadata mismatch.`);
      }

      const estimate = navaroliMc[optionType];
      const standardError = navaroliMc[optionType === "call" ? "callStatistics" : "putStatistics"].standardError;
      const combinedSe = Math.sqrt(standardError ** 2 + reference.standardError ** 2);
      if (!(combinedSe > 0) || !Number.isFinite(combinedSe)) {
        throw new Error(`${scenario.id} ${optionType}: invalid combined Monte Carlo standard error.`);
      }
      const combinedZ = Math.abs(estimate - reference.estimate) / combinedSe;
      if (combinedZ > MC_MAX_COMBINED_Z) {
        throw new Error(
          `${scenario.id} ${optionType}: independent MC estimates differ by ${combinedZ} combined SE (limit ${MC_MAX_COMBINED_Z}).`,
        );
      }
      maxMcCombinedZ = Math.max(maxMcCombinedZ, combinedZ);

      const analyticPrice = optionType === "call" ? analyticCall : analyticPut;
      const ownZ = Math.abs(estimate - analyticPrice) / standardError;
      if (ownZ > MC_MAX_COMBINED_Z) {
        throw new Error(
          `${scenario.id} ${optionType}: Navaroli MC differs from analytic BSM by ${ownZ} SE (limit ${MC_MAX_COMBINED_Z}).`,
        );
      }
      maxMcVsBlackScholesZ = Math.max(maxMcVsBlackScholesZ, ownZ);
      mcComparisons += 1;
    }
  }

  console.log(JSON.stringify({
    result: "PASS",
    reference: fixture.reference,
    scenarios: fixture.scenarios.length,
    crr: {
      comparisons: crrComparisons,
      steps: CRR_STEPS,
      exerciseStyles: ["european", "american"],
      absoluteTolerance: TREE_ABS_TOL,
      maximumAbsoluteError: maxCrrAbsError,
    },
    monteCarlo: {
      comparisons: mcComparisons,
      method: "antithetic",
      requestedPaths: MC_PATHS,
      maximumCombinedStandardizedDifference: maxMcCombinedZ,
      maximumDifferenceFromAnalyticBsmInOwnStandardErrors: maxMcVsBlackScholesZ,
      standardizedDifferenceLimit: MC_MAX_COMBINED_Z,
    },
  }, null, 2));
}

main();
