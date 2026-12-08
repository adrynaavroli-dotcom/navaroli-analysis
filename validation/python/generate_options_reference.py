#!/usr/bin/env python3
"""Generate a deterministic BSM/Greeks/IV fixture from the pinned independent oracle.

The oracle is installed separately in CI from:
  anamankev/options-pricing-engine@9afe48b5f71335102d30151f3c53fc190761823f

This script does not copy or modify the oracle implementation. It serializes its outputs for
comparison with Navaroli's TypeScript implementation.
"""

from __future__ import annotations

import argparse
import json
import platform
from pathlib import Path
from typing import Any

import numpy
import scipy
from pricing import __version__ as reference_version
from pricing import black_scholes, implied_vol
from pricing.contracts import OptionType

REFERENCE_REPOSITORY = "anamankev/options-pricing-engine"
REFERENCE_COMMIT = "9afe48b5f71335102d30151f3c53fc190761823f"
OPTION_TYPES = {"call": OptionType.CALL, "put": OptionType.PUT}


def _reference_greeks(option_type: OptionType, inputs: dict[str, float]) -> dict[str, float]:
    market = {
        "S": inputs["spot"],
        "K": inputs["strike"],
        "T": inputs["timeToExpiry"],
        "r": inputs["riskFreeRate"],
        "q": inputs["dividendYield"],
        "sigma": inputs["volatility"],
    }
    return {
        "deltaPerSpotUnit": float(black_scholes.delta(option_type, **market)),
        "gammaPerSpotUnitSquared": float(black_scholes.gamma(option_type, **market)),
        "vegaPerVolatilityUnit": float(black_scholes.vega(option_type, **market)),
        "thetaPerYear": float(black_scholes.theta(option_type, **market)),
        "rhoPerRateUnit": float(black_scholes.rho(option_type, **market)),
    }


def generate(scenarios_path: Path) -> dict[str, Any]:
    source = json.loads(scenarios_path.read_text(encoding="utf-8"))
    results: list[dict[str, Any]] = []

    for scenario in source["scenarios"]:
        inputs = scenario["inputs"]
        market = {
            "S": inputs["spot"],
            "K": inputs["strike"],
            "T": inputs["timeToExpiry"],
            "r": inputs["riskFreeRate"],
            "q": inputs["dividendYield"],
            "sigma": inputs["volatility"],
        }
        prices: dict[str, float] = {}
        greeks: dict[str, dict[str, float]] = {}
        implied_volatilities: dict[str, dict[str, Any]] = {}

        for name, option_type in OPTION_TYPES.items():
            price = float(black_scholes.price(option_type, **market))
            iv_result = implied_vol.implied_volatility_result(
                option_type,
                price,
                S=market["S"],
                K=market["K"],
                T=market["T"],
                r=market["r"],
                q=market["q"],
                method=implied_vol.IVMethod.SAFEGUARDED_NEWTON,
            )
            if not iv_result.converged or iv_result.sigma is None:
                raise RuntimeError(
                    f"Reference IV did not converge for {scenario['id']} {name}: "
                    f"{iv_result.reason.value}"
                )

            prices[name] = price
            greeks[name] = _reference_greeks(option_type, inputs)
            implied_volatilities[name] = {
                "sigma": float(iv_result.sigma),
                "method": iv_result.method.value,
                "converged": iv_result.converged,
                "iterations": iv_result.iterations,
            }

        results.append(
            {
                "id": scenario["id"],
                "inputs": inputs,
                "prices": prices,
                "greeks": greeks,
                "impliedVolatilities": implied_volatilities,
            }
        )

    return {
        "schemaVersion": 1,
        "reference": {
            "repository": REFERENCE_REPOSITORY,
            "commit": REFERENCE_COMMIT,
            "license": "MIT",
            "packageVersion": reference_version,
            "python": platform.python_version(),
            "numpy": numpy.__version__,
            "scipy": scipy.__version__,
            "greekUnits": {
                "delta": "per 1.00 spot unit",
                "gamma": "per 1.00 spot unit squared",
                "vega": "per 1.00 absolute volatility (sigma) change",
                "theta": "per year, defined as -dV/dT",
                "rho": "per 1.00 absolute risk-free-rate change",
            },
        },
        "scenarios": results,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    root = Path(__file__).resolve().parents[2]
    parser.add_argument(
        "--scenarios",
        type=Path,
        default=root / "validation/options-reference/scenarios.json",
    )
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()

    result = generate(args.scenarios)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(
        f"Generated {len(result['scenarios'])} scenarios from "
        f"{result['reference']['repository']}@{result['reference']['commit']}"
    )


if __name__ == "__main__":
    main()
