#!/usr/bin/env bun
/** Compare market forward, Black-76 IV and surface calendar diagnostics with SciPy fixture. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { black76Price } from "../src/lib/options/black76";
import { buildVolSurface, type SurfaceQuote } from "../src/lib/options/vol-surface";

type ExpectedPoint = { expiration: string; strike: number; type: "call" | "put"; impliedVolatility: number };
type ExpectedForward = { expiration: string; forward: number; timeToExpiry: number };
type Scenario = {
  id: string;
  inputs: { spot: number; riskFreeRate: number; dividendYield: number; axis: "logMoneyness" };
  methodology: {
    maxRelativeSpread: number;
    atmPairCount: number;
    minimumForwardPairs: number;
    expectedInvalidQuotes: number;
    expectedQuoteQualityRejected: number;
    expectedPoints: number;
    calendarStress: boolean;
  };
  quotes: SurfaceQuote[];
  expectedForwards: ExpectedForward[];
  expectedPoints: ExpectedPoint[];
};
type Fixture = {
  schemaVersion: number;
  reference: { method: string; python: string; scipy: string };
  tolerances: { forwardAbsolute: number; ivAbsolute: number; repricingAbsolute: number; calendarVarianceAbsolute: number };
  scenarios: Scenario[];
};

function assertEqual(label: string, actual: number, expected: number): void {
  if (actual !== expected) throw new Error(`${label}: actual=${actual}, expected=${expected}`);
}
function assertWithin(label: string, actual: number, expected: number, tolerance: number): number {
  const error = Math.abs(actual - expected);
  if (!Number.isFinite(actual) || error > tolerance) {
    throw new Error(`${label}: actual=${actual}, expected=${expected}, error=${error}, tolerance=${tolerance}`);
  }
  return error;
}

function main(): void {
  const fixturePath = process.argv[2];
  if (!fixturePath) throw new Error("Usage: bun validation/run-options-phase1e.ts <phase1e-reference.json>");
  const fixture = JSON.parse(readFileSync(resolve(fixturePath), "utf8")) as Fixture;
  if (fixture.schemaVersion !== 1) throw new Error("Unsupported Phase 1E fixture schema.");
  if (!fixture.reference.method.includes("scipy.special.ndtr")) throw new Error("Fixture is not generated with SciPy's independent CDF.");
  if (fixture.scenarios.length !== 2) throw new Error("Expected baseline and calendar-stress scenarios.");

  let forwardComparisons = 0;
  let ivComparisons = 0;
  let repricingComparisons = 0;
  let maxForwardError = 0;
  let maxIvError = 0;
  let maxRepricingError = 0;
  let maxCalendarAdjustedNodes = 0;

  for (const scenario of fixture.scenarios) {
    const surface = buildVolSurface(scenario.quotes, {
      ...scenario.inputs,
      maxRelativeSpread: scenario.methodology.maxRelativeSpread,
      atmPairCount: scenario.methodology.atmPairCount,
      minForwardPairs: scenario.methodology.minimumForwardPairs,
    });
    if (!surface) throw new Error(`${scenario.id}: no surface was built.`);

    assertEqual(`${scenario.id} invalid quotes`, surface.stats.invalidQuotes, scenario.methodology.expectedInvalidQuotes);
    assertEqual(`${scenario.id} quote-quality rejections`, surface.stats.quoteQualityRejected, scenario.methodology.expectedQuoteQualityRejected);
    assertEqual(`${scenario.id} solved OTM points`, surface.points.length, scenario.methodology.expectedPoints);
    assertEqual(`${scenario.id} forward expiry count`, surface.forwards.length, scenario.expectedForwards.length);

    for (const expected of scenario.expectedForwards) {
      const actual = surface.forwards.find((item) => item.expiration === expected.expiration);
      if (!actual) throw new Error(`${scenario.id}: missing forward estimate for ${expected.expiration}`);
      maxForwardError = Math.max(
        maxForwardError,
        assertWithin(`${scenario.id} ${expected.expiration} market forward`, actual.forward, expected.forward, fixture.tolerances.forwardAbsolute),
      );
      if (actual.usedPairs !== scenario.methodology.atmPairCount) {
        throw new Error(`${scenario.id} ${expected.expiration}: expected ${scenario.methodology.atmPairCount} selected ATM pairs, received ${actual.usedPairs}`);
      }
      forwardComparisons++;
    }

    const expected = new Map(scenario.expectedPoints.map((point) => [
      `${point.expiration}|${point.strike}|${point.type}`,
      point.impliedVolatility,
    ]));
    for (const point of surface.points) {
      const key = `${point.expiration}|${point.strike}|${point.type}`;
      const expectedIv = expected.get(key);
      if (expectedIv === undefined) throw new Error(`${scenario.id}: unexpected OTM point ${key}`);
      maxIvError = Math.max(
        maxIvError,
        assertWithin(`${scenario.id} ${key} Black-76 IV`, point.iv, expectedIv, fixture.tolerances.ivAbsolute),
      );
      const repriced = black76Price(point.forward, point.strike, scenario.inputs.riskFreeRate, point.iv, point.timeToExpiry, point.type);
      maxRepricingError = Math.max(
        maxRepricingError,
        assertWithin(`${scenario.id} ${key} Black-76 repricing`, repriced, point.price, fixture.tolerances.repricingAbsolute),
      );
      const isOtm = point.type === "call" ? point.strike >= point.forward : point.strike < point.forward;
      if (!isOtm) throw new Error(`${scenario.id}: ITM quote entered the OTM surface at ${key}`);
      ivComparisons++;
      repricingComparisons++;
    }

    maxCalendarAdjustedNodes = Math.max(maxCalendarAdjustedNodes, surface.stats.calendarAdjusted);
    if (scenario.methodology.calendarStress && surface.stats.calendarAdjusted === 0) {
      throw new Error(`${scenario.id}: expected calendar stress to trigger a total-variance adjustment.`);
    }
    for (let column = 0; column < surface.x.length; column++) {
      let previousVariance: number | null = null;
      for (let row = 0; row < surface.y.length; row++) {
        const iv = surface.z[row][column];
        if (iv === null) continue;
        const variance = (iv / 100) ** 2 * surface.y[row];
        if (previousVariance !== null && variance < previousVariance - fixture.tolerances.calendarVarianceAbsolute) {
          throw new Error(`${scenario.id}: total variance decreased at fixed log-moneyness column ${column}`);
        }
        previousVariance = variance;
      }
    }
  }

  console.log(JSON.stringify({
    result: "PASS",
    reference: fixture.reference,
    scenarios: fixture.scenarios.length,
    comparisons: {
      marketForwards: forwardComparisons,
      impliedVolatilities: ivComparisons,
      marketRepricing: repricingComparisons,
    },
    maximumAbsoluteErrors: {
      marketForward: maxForwardError,
      impliedVolatility: maxIvError,
      repricing: maxRepricingError,
    },
    maximumCalendarAdjustedNodes: maxCalendarAdjustedNodes,
  }, null, 2));
}
main();
