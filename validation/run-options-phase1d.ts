#!/usr/bin/env bun
/** Compare surface quote processing and IV recovery with an independent SciPy fixture. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildVolSurface, type SurfaceQuote } from "../src/lib/options/vol-surface";

type ExpectedPoint = { expiration:string; strike:number; impliedVolatility:number };
type Scenario = {
  id:string;
  inputs:{spot:number; riskFreeRate:number; dividendYield:number};
  quotes:SurfaceQuote[];
  expectedPoints:ExpectedPoint[];
};
type Fixture = {
  schemaVersion:number;
  reference:{method:string; python:string; numpy:string; scipy:string};
  methodology:{
    scenarios:number; expectedUniquePointsPerScenario:number;
    duplicateSameSideCopiesRejected:number; crossedQuotesRejected:number;
    timeInconsistentQuotesRejected:number; verticalSpreadViolationsRejected:number;
    ivAbsoluteTolerance:number;
  };
  scenarios:Scenario[];
};

function assertEqual(label:string,actual:number,expected:number):void {
  if(actual!==expected) throw new Error(`${label}: actual=${actual}, expected=${expected}`);
}
function assertWithin(label:string,actual:number,expected:number,tolerance:number):number {
  const error=Math.abs(actual-expected);
  if(!Number.isFinite(actual)||error>tolerance)
    throw new Error(`${label}: actual=${actual}, expected=${expected}, absError=${error}, tolerance=${tolerance}`);
  return error;
}

function main():void {
  const fixturePath=process.argv[2];
  if(!fixturePath) throw new Error("Usage: bun validation/run-options-phase1d.ts <phase1d-reference.json>");
  const fixture=JSON.parse(readFileSync(resolve(fixturePath),"utf8")) as Fixture;
  if(fixture.schemaVersion!==1) throw new Error("Unsupported Phase 1D fixture schema.");
  if(!fixture.reference.method.includes("scipy.special.ndtr"))
    throw new Error("Fixture is not generated with the independent SciPy CDF.");
  if(fixture.scenarios.length!==fixture.methodology.scenarios)
    throw new Error("Scenario count does not match fixture metadata.");
  if(fixture.methodology.expectedUniquePointsPerScenario!==14)
    throw new Error("Unexpected expected point count.");

  let pointComparisons=0, maxIvError=0, maxCalendarAdjusted=0;
  for(const scenario of fixture.scenarios) {
    const surface=buildVolSurface(scenario.quotes,{
      ...scenario.inputs, axis:"logMoneyness", gridSize:41,
    });
    if(!surface) throw new Error(`${scenario.id}: no surface was built.`);

    assertEqual(`${scenario.id} unique solved surface points`,surface.stats.solved,
      fixture.methodology.expectedUniquePointsPerScenario);
    assertEqual(`${scenario.id} malformed/duplicate quote count`,surface.stats.invalidQuotes,
      fixture.methodology.duplicateSameSideCopiesRejected
      +fixture.methodology.crossedQuotesRejected+fixture.methodology.timeInconsistentQuotesRejected);
    assertEqual(`${scenario.id} vertical-spread rejection count`,surface.stats.verticalSpreadRejected,
      fixture.methodology.verticalSpreadViolationsRejected);

    const expected=new Map(scenario.expectedPoints.map(point=>[
      `${point.expiration}|${point.strike}`,point.impliedVolatility,
    ]));
    for(const point of surface.points) {
      const key=`${point.expiration}|${point.strike}`;
      const expectedIv=expected.get(key);
      if(expectedIv===undefined) throw new Error(`${scenario.id}: unexpected point ${key}.`);
      const error=assertWithin(`${scenario.id} ${key} IV`,point.iv,expectedIv,fixture.methodology.ivAbsoluteTolerance);
      maxIvError=Math.max(maxIvError,error);
      pointComparisons++;
    }

    maxCalendarAdjusted=Math.max(maxCalendarAdjusted,surface.stats.calendarAdjusted);
    for(let column=0;column<surface.x.length;column++) {
      let previousVariance:number|null=null;
      for(let row=0;row<surface.y.length;row++) {
        const iv=surface.z[row][column];
        if(iv===null) continue;
        const variance=(iv/100)**2*surface.y[row];
        if(previousVariance!==null&&variance<previousVariance-1e-9)
          throw new Error(`${scenario.id}: calendar total variance decreased at column ${column}.`);
        previousVariance=variance;
      }
    }
  }

  console.log(JSON.stringify({
    result:"PASS",reference:fixture.reference,scenarios:fixture.scenarios.length,
    pointComparisons,ivAbsoluteTolerance:fixture.methodology.ivAbsoluteTolerance,
    maximumIvAbsoluteError:maxIvError,
    quoteControls:{
      malformedAndDuplicateQuotesRejectedPerScenario:
        fixture.methodology.duplicateSameSideCopiesRejected+fixture.methodology.crossedQuotesRejected
        +fixture.methodology.timeInconsistentQuotesRejected,
      verticalSpreadViolationsRejectedPerScenario:fixture.methodology.verticalSpreadViolationsRejected,
    },
    maximumCalendarAdjustedNodes:maxCalendarAdjusted,
    calendarTotalVariance:"non-decreasing at each fixed log-moneyness column",
  },null,2));
}
main();
