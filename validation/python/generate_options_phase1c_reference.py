#!/usr/bin/env python3
"""Generate CRR and antithetic Monte Carlo reference results from a pinned Python engine."""

from __future__ import annotations

import argparse
import json
import platform
from pathlib import Path
from typing import Any

import numpy
import scipy
from pricing import __version__ as reference_version
from pricing import binomial
from pricing.contracts import ExerciseStyle, OptionType
from pricing.monte_carlo import MCMethod, monte_carlo

REFERENCE_REPOSITORY = "anamankev/options-pricing-engine"
REFERENCE_COMMIT = "9afe48b5f71335102d30151f3c53fc190761823f"
TREE_STEPS = 201
MC_PATHS = 100_000
MC_SEED_BASE = 734_915
OPTION_TYPES = {"call": OptionType.CALL, "put": OptionType.PUT}
EXERCISE_STYLES = {
    "european": ExerciseStyle.EUROPEAN,
    "american": ExerciseStyle.AMERICAN,
}


def generate(scenarios_path: Path) -> dict[str, Any]:
    source = json.loads(scenarios_path.read_text(encoding="utf-8"))
    results: list[dict[str, Any]] = []

    for scenario_index, scenario in enumerate(source["scenarios"]):
        inputs = scenario["inputs"]
        market = {
            "S": inputs["spot"],
            "K": inputs["strike"],
            "T": inputs["timeToExpiry"],
            "r": inputs["riskFreeRate"],
            "q": inputs["dividendYield"],
            "sigma": inputs["volatility"],
        }

        tree_results: dict[str, dict[str, float]] = {}
        for exercise_name, exercise_style in EXERCISE_STYLES.items():
            prices: dict[str, float] = {}
            for option_name, option_type in OPTION_TYPES.items():
                tree = binomial.crr(
                    option_type,
                    **market,
                    n_steps=TREE_STEPS,
                    exercise=exercise_style,
                )
                prices[option_name] = float(tree.value)
            tree_results[exercise_name] = prices

        seed = MC_SEED_BASE + scenario_index
        monte_carlo_results: dict[str, dict[str, Any]] = {}
        for option_name, option_type in OPTION_TYPES.items():
            result = monte_carlo(
                option_type,
                **market,
                n_paths=MC_PATHS,
                seed=seed,
                method=MCMethod.ANTITHETIC,
            )
            monte_carlo_results[option_name] = {
                "estimate": result.estimate,
                "standardError": result.std_error,
                "confidenceInterval95": {
                    "lower": result.ci_low,
                    "upper": result.ci_high,
                },
                "paths": result.n_paths,
                "method": result.method.value,
                "seed": seed,
            }

        results.append(
            {
                "id": scenario["id"],
                "inputs": inputs,
                "crr": tree_results,
                "monteCarlo": monte_carlo_results,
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
        },
        "methodology": {
            "crrSteps": TREE_STEPS,
            "monteCarloPaths": MC_PATHS,
            "monteCarloSeedBase": MC_SEED_BASE,
            "monteCarloMethod": "antithetic",
            "mcComparison": "Independent random streams; compare estimates with combined standard error",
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
        f"Generated {len(result['scenarios'])} Phase 1C scenarios from "
        f"{result['reference']['repository']}@{result['reference']['commit']}"
    )


if __name__ == "__main__":
    main()
