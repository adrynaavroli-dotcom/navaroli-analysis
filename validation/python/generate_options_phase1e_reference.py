#!/usr/bin/env python3
"""Generate independent Black-76/market-forward reference fixtures with SciPy."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from scipy.special import ndtr


def black76(forward: float, strike: float, rate: float, sigma: float, t: float, kind: str) -> float:
    root_t = t ** 0.5
    d1 = ( __import__("math").log(forward / strike) + 0.5 * sigma * sigma * t) / (sigma * root_t)
    d2 = d1 - sigma * root_t
    discount = __import__("math").exp(-rate * t)
    if kind == "call":
        return discount * (forward * float(ndtr(d1)) - strike * float(ndtr(d2)))
    return discount * (strike * float(ndtr(-d2)) - forward * float(ndtr(-d1)))


def build_scenario(name: str, spot: float, rate: float, expiries: list[dict], calendar_stress: bool) -> dict:
    strikes = [85.0, 90.0, 95.0, 98.0, 100.0, 102.0, 105.0, 110.0, 115.0, 120.0]
    quotes: list[dict] = []
    expected_points: list[dict] = []
    expected_forwards: list[dict] = []

    for expiry_index, expiry in enumerate(expiries):
        forward = expiry["forward"]
        t = expiry["timeToExpiry"]
        sigma = expiry["volatility"]
        expected_forwards.append({"expiration": expiry["expiration"], "forward": forward, "timeToExpiry": t})
        for strike in strikes:
            for kind in ("call", "put"):
                theoretical = black76(forward, strike, rate, sigma, t, kind)
                bid = theoretical * 0.99
                ask = theoretical * 1.01
                quote = {
                    "strike": strike,
                    "expiration": expiry["expiration"],
                    "timeToExpiry": t,
                    "type": kind,
                    "price": theoretical,
                    "bid": bid,
                    "ask": ask,
                    "volume": 150,
                    "openInterest": 1200,
                    "yahooIv": sigma,
                }

                # One crossed quote is deliberately injected and should be rejected as invalid.
                if expiry_index == 0 and strike == 120.0 and kind == "call":
                    quote["bid"] = theoretical * 1.02
                    quote["ask"] = theoretical * 0.98
                # One wide-spread quote is valid numerically but is rejected by the relative-spread screen.
                if expiry_index == 1 and strike == 85.0 and kind == "put":
                    quote["bid"] = theoretical * 0.8
                    quote["ask"] = theoretical * 2.2

                quotes.append(quote)

                is_otm = (kind == "call" and strike >= forward) or (kind == "put" and strike < forward)
                rejected_fixture_quote = (
                    expiry_index == 0 and strike == 120.0 and kind == "call"
                ) or (
                    expiry_index == 1 and strike == 85.0 and kind == "put"
                )
                if is_otm and not rejected_fixture_quote:
                    expected_points.append({
                        "expiration": expiry["expiration"],
                        "strike": strike,
                        "type": kind,
                        "impliedVolatility": sigma,
                    })

    return {
        "id": name,
        "inputs": {
            "spot": spot,
            "riskFreeRate": rate,
            "dividendYield": 0.015,
            "axis": "logMoneyness",
        },
        "methodology": {
            "maxRelativeSpread": 0.75,
            "atmPairCount": 5,
            "minimumForwardPairs": 3,
            "expectedInvalidQuotes": 1,
            "expectedQuoteQualityRejected": 1,
            "expectedPoints": len(expected_points),
            "calendarStress": calendar_stress,
        },
        "quotes": quotes,
        "expectedForwards": expected_forwards,
        "expectedPoints": expected_points,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    spot = 100.0
    rate = 0.04
    baseline = build_scenario(
        "baseline-market-forward",
        spot,
        rate,
        [
            {"expiration": "2027-06-18", "timeToExpiry": 0.5, "forward": 102.5, "volatility": 0.23},
            {"expiration": "2027-12-17", "timeToExpiry": 1.0, "forward": 104.0, "volatility": 0.22},
        ],
        False,
    )
    stress = build_scenario(
        "calendar-stress-market-forward",
        spot,
        rate,
        [
            {"expiration": "2027-06-18", "timeToExpiry": 0.5, "forward": 102.5, "volatility": 0.32},
            {"expiration": "2027-12-17", "timeToExpiry": 1.0, "forward": 104.0, "volatility": 0.18},
        ],
        True,
    )
    fixture = {
        "schemaVersion": 1,
        "reference": {
            "method": "Independent Black-76 formula with scipy.special.ndtr",
            "python": "3.12",
            "scipy": "1.15.3",
        },
        "tolerances": {
            "forwardAbsolute": 1e-8,
            "ivAbsolute": 2e-5,
            "repricingAbsolute": 2e-5,
            "calendarVarianceAbsolute": 1e-9,
        },
        "scenarios": [baseline, stress],
    }
    Path(args.output).write_text(json.dumps(fixture, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
