#!/usr/bin/env python3
"""Generate deterministic synthetic option-chain quotes with SciPy's independent normal CDF."""
from __future__ import annotations
import argparse, json, platform
from pathlib import Path
from typing import Any
import numpy
import scipy
from scipy.special import ndtr

STRIKES = [90.0, 95.0, 98.0, 100.0, 102.0, 105.0, 110.0]
SCENARIOS = [
    {"id":"baseline","spot":100.0,"riskFreeRate":0.02,"dividendYield":0.01,
     "expiries":[{"date":"2027-06-18","timeToExpiry":0.5,"volatility":0.25},
                 {"date":"2027-12-17","timeToExpiry":1.0,"volatility":0.22}]},
    {"id":"calendar-stress","spot":100.0,"riskFreeRate":0.02,"dividendYield":0.01,
     "expiries":[{"date":"2027-06-18","timeToExpiry":0.5,"volatility":0.35},
                 {"date":"2027-12-17","timeToExpiry":1.0,"volatility":0.14}]},
]

def bsm_price(option_type: str, spot: float, strike: float, rate: float,
              dividend: float, volatility: float, maturity: float) -> float:
    root_t = numpy.sqrt(maturity)
    d1 = (numpy.log(spot / strike) + (rate - dividend + 0.5 * volatility**2) * maturity) / (volatility * root_t)
    d2 = d1 - volatility * root_t
    if option_type == "call":
        return float(spot * numpy.exp(-dividend*maturity)*ndtr(d1)
                     - strike*numpy.exp(-rate*maturity)*ndtr(d2))
    return float(strike*numpy.exp(-rate*maturity)*ndtr(-d2)
                 - spot*numpy.exp(-dividend*maturity)*ndtr(-d1))

def generate() -> dict[str, Any]:
    results = []
    for scenario in SCENARIOS:
        spot, rate, dividend = scenario["spot"], scenario["riskFreeRate"], scenario["dividendYield"]
        quotes, expected_points = [], []
        for expiry in scenario["expiries"]:
            date, maturity, volatility = expiry["date"], expiry["timeToExpiry"], expiry["volatility"]
            forward = spot * numpy.exp((rate - dividend) * maturity)
            for strike in STRIKES:
                # The market-forward surface retains exactly one strict OTM option per strike.
                # The intentionally corrupted short-expiry K=102 call is rejected by the
                # vertical-spread screen and its put is ITM, so neither enters the surface.
                otm_type = "put" if strike < forward else "call"
                corrupted_vertical_quote = expiry["date"] == "2027-06-18" and strike == 102.0 and otm_type == "call"
                if not corrupted_vertical_quote:
                    expected_points.append({"expiration":date,"strike":strike,"impliedVolatility":volatility})
                for option_type in ("call","put"):
                    price = bsm_price(option_type,spot,strike,rate,dividend,volatility,maturity)
                    quotes.append({"strike":strike,"expiration":date,"timeToExpiry":maturity,
                                   "type":option_type,"price":price,"bid":max(price-0.01,0.0),
                                   "ask":price+0.01,"volume":100,"openInterest":500,"yahooIv":volatility})
        # Both copies of a duplicate same-side contract must be excluded.
        quotes.append(dict(quotes[0]))
        # Crossed market.
        quotes.append({**quotes[2],"strike":115.0,"bid":2.0,"ask":1.0})
        # T inconsistent with the other contracts at this expiry.
        quotes.append({**quotes[4],"strike":93.0,"timeToExpiry":quotes[4]["timeToExpiry"]+1e-5})
        # A call quote that breaks vertical-spread price monotonicity.
        expiry = scenario["expiries"][0]
        call_100 = next(x for x in quotes if x["expiration"]==expiry["date"] and x["type"]=="call" and x["strike"]==100.0)
        call_102 = next(x for x in quotes if x["expiration"]==expiry["date"] and x["type"]=="call" and x["strike"]==102.0)
        call_102["price"] = call_100["price"] + 0.5
        # The surface now uses the two-sided mid, so mutate bid/ask as well.
        call_102["bid"] = call_102["price"] - 0.01
        call_102["ask"] = call_102["price"] + 0.01
        results.append({"id":scenario["id"],
                        "inputs":{"spot":spot,"riskFreeRate":rate,"dividendYield":dividend},
                        "quotes":quotes,"expectedPoints":expected_points})
    return {
        "schemaVersion":1,
        "reference":{"method":"Independent Black-Scholes closed form using scipy.special.ndtr",
                     "python":platform.python_version(),"numpy":numpy.__version__,"scipy":scipy.__version__},
        "methodology":{"strikes":STRIKES,"scenarios":len(results),
                       "expectedUniquePointsPerScenario":len(STRIKES)*2-1,
                       "duplicateSameSideCopiesRejected":2,"crossedQuotesRejected":1,
                       "timeInconsistentQuotesRejected":1,"verticalSpreadViolationsRejected":1,
                       "ivAbsoluteTolerance":2e-5},
        "scenarios":results}

def main() -> None:
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output",type=Path,required=True)
    args=parser.parse_args()
    result=generate()
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(result,indent=2)+"\n",encoding="utf-8")
    print(f"Generated {len(result['scenarios'])} independent Phase 1D surface fixtures")

if __name__=="__main__":
    main()
