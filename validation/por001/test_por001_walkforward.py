"""Deterministic contract and hand-calculated tests for the POR-001 Python reference."""
from __future__ import annotations

import copy
import json
import math
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import por001_walkforward as ref  # noqa: E402


def dates(n: int) -> list[str]:
    return [f"2024-01-{i + 1:02d}" for i in range(n)]


def snapshot(a: list[float], b: list[float]) -> dict:
    ds = dates(len(a))
    return {
        "meta": {"tickers": ["A", "B"]},
        "series": {
            "A": {"dates": ds, "closes": a},
            "B": {"dates": ds, "closes": b},
        },
    }


def entry(index: int, date: str, status: str = "SUCCESS", weights=None) -> dict:
    if weights is None and status == "SUCCESS":
        weights = [0.5, 0.5]
    return {"index": index, "date": date, "status": "OK" if status == "SUCCESS" else "SINGULAR",
            "optimizerStatus": status, "weights": weights}


class ScheduleContractTests(unittest.TestCase):
    def setUp(self) -> None:
        self.ds = dates(4)

    def test_canonical_success_and_failure_statuses_are_valid(self) -> None:
        ref.validate_schedule([entry(0, self.ds[1], "SUCCESS", [0.6, 0.4])], ["A", "B"], self.ds, 1)
        ref.validate_schedule([entry(0, self.ds[1], "FAILURE", None)], ["A", "B"], self.ds, 1)

    def test_success_without_weights_is_reserved_for_post_terminal_diagnostics(self) -> None:
        schedule = [entry(0, self.ds[1], "SUCCESS", None)]
        schedule[0]["weights"] = None
        ref.validate_schedule(schedule, ["A", "B"], self.ds, 1)
        with self.assertRaisesRegex(ValueError, "only after a GMV terminal event"):
            ref.evaluate_walkforward_physical_units(
                ["A", "B"], self.ds,
                {"A": [100.0, 100.0, 110.0, 120.0], "B": [100.0, 100.0, 90.0, 80.0]},
                schedule, 1,
            )

    def test_failed_and_unknown_statuses_are_rejected_without_aliasing(self) -> None:
        for status in ("FAILED", "UNKNOWN", "success", None):
            with self.subTest(status=status), self.assertRaisesRegex(ValueError, "optimizerStatus invalid"):
                ref.validate_schedule([entry(0, self.ds[1], status, None)], ["A", "B"], self.ds, 1)

    def test_malformed_dates_indexes_and_weights_fail_closed(self) -> None:
        invalid = [
            entry(-1, self.ds[1]),
            entry(True, self.ds[1]),
            entry(0, self.ds[0]),
            entry(0, self.ds[1], "SUCCESS", [1.0]),
            entry(0, self.ds[1], "SUCCESS", [math.nan, 0.0]),
            entry(0, self.ds[1], "FAILURE", [0.5, 0.5]),
        ]
        for schedule_entry in invalid:
            with self.subTest(schedule_entry=schedule_entry), self.assertRaises(ValueError):
                ref.validate_schedule([schedule_entry], ["A", "B"], self.ds, 1)
        with self.assertRaisesRegex(ValueError, "strictly increasing"):
            ref.validate_schedule([entry(0, self.ds[1]), entry(0, self.ds[1])], ["A", "B"], self.ds, 1)
        with self.assertRaisesRegex(ValueError, "exceeds aligned calendar"):
            ref.validate_schedule([entry(2, self.ds[3])], ["A", "B"], self.ds, 1)

    def test_malformed_prices_and_calendars_fail_closed(self) -> None:
        bad_snapshots = [
            snapshot([100.0, 0.0], [100.0, 100.0]),
            snapshot([100.0, math.inf], [100.0, 100.0]),
            snapshot([100.0, True], [100.0, 100.0]),
        ]
        for snap in bad_snapshots:
            with self.subTest(snap=snap), self.assertRaises(ValueError):
                ref.align_snapshot_prices(snap)
        duplicate = snapshot([100.0, 110.0], [100.0, 90.0])
        duplicate["series"]["A"]["dates"] = [self.ds[0], self.ds[0]]
        with self.assertRaisesRegex(ValueError, "strictly increasing"):
            ref.align_snapshot_prices(duplicate)


class PhysicalUnitsHandCalculationTests(unittest.TestCase):
    def setUp(self) -> None:
        # At origin d1 both prices are 100, so target [1/2,1/2] means 0.005 units each.
        self.snap = snapshot([99.0, 100.0, 110.0, 132.0, 144.0],
                             [101.0, 100.0, 90.0, 90.0, 90.0])
        self.tickers, self.ds, self.prices = ref.align_snapshot_prices(self.snap)

    def test_rebalance_return_drift_and_turnover_match_hand_calculation(self) -> None:
        schedule = [entry(0, self.ds[1], weights=[0.5, 0.5]),
                    entry(1, self.ds[2], weights=[0.75, 0.25])]
        # Keep d3 at 120/80 for a simple independent second-block calculation.
        self.prices["A"][3] = 120.0
        self.prices["B"][3] = 80.0
        result = ref.evaluate_walkforward_physical_units(self.tickers, self.ds, self.prices, schedule, 1)
        first, second = result["origins"]
        # V1 = .005*110 + .005*90 = 1; drift = [110/200,90/200].
        self.assertEqual(first["blockOutcome"], "COMPLETED")
        self.assertIsNone(first["turnover"])
        self.assertAlmostEqual(first["driftedWeights"][0], 0.55, places=15)
        self.assertAlmostEqual(first["driftedWeights"][1], 0.45, places=15)
        # 1/2*(|.75-.55|+|.25-.45|)=.20.
        self.assertAlmostEqual(second["turnover"], 0.20, places=15)
        self.assertEqual(result["summary"]["gmvActualTurnover"]["n"], 1)

    def test_held_block_preserves_units_and_recovery_trades_against_accumulated_drift(self) -> None:
        schedule = [entry(0, self.ds[1], weights=[0.5, 0.5]),
                    entry(1, self.ds[2], status="FAILURE", weights=None),
                    entry(2, self.ds[3], weights=[0.75, 0.25])]
        result = ref.evaluate_walkforward_physical_units(self.tickers, self.ds, self.prices, schedule, 1)
        held, recovery = result["origins"][1:]
        self.assertEqual(held["portfolioAction"], "HELD")
        self.assertIsNone(held["turnover"])
        # V3=.005*132+.005*90=1.11; drift=[.66/1.11,.45/1.11]=[22/37,15/37].
        self.assertAlmostEqual(held["driftedWeights"][0], 22.0 / 37.0, places=15)
        self.assertAlmostEqual(held["driftedWeights"][1], 15.0 / 37.0, places=15)
        # Both absolute differences are 23/148, hence one-way turnover is 23/148.
        self.assertAlmostEqual(recovery["turnover"], 23.0 / 148.0, places=15)
        self.assertEqual(recovery["portfolioAction"], "REBALANCED")

    def test_insolvency_is_distinct_from_numerical_instability(self) -> None:
        ds = dates(3)
        prices = {"A": [100.0, 100.0, 100.0], "B": [100.0, 100.0, 300.0]}
        insolvent = ref.run_physical_units_block([2.0, -1.0], ["A", "B"], ds, prices, 1, 1)
        self.assertEqual(insolvent["outcome"], "INSOLVENT")
        self.assertEqual(insolvent["eventDate"], ds[2])
        unstable = ref.run_physical_units_block([math.inf, 0.0], ["A", "B"], ds, prices, 1, 1)
        self.assertEqual(unstable["outcome"], "NUMERICALLY_UNSTABLE")
        self.assertNotEqual(insolvent["outcome"], unstable["outcome"])


class FrozenGateTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.snapshot_path = self.root / "snapshot.json"
        self.fixture_path = self.root / "fixture.json"
        self.snap = snapshot([99.0, 100.0, 110.0], [101.0, 100.0, 90.0])
        self.snapshot_path.write_text(json.dumps(self.snap), encoding="utf-8")
        ds = dates(3)
        self.schedule = [entry(0, ds[1], weights=[0.5, 0.5])]
        self.protocol = {"window": 3, "rebalance": 1, "estimator": "sample", "maxWeight": 1, "longOnly": True}
        fixture = ref.build_fixture(self.snapshot_path, self.schedule, self.protocol, "deterministic test fixture")
        self.fixture_path.write_text(json.dumps(fixture), encoding="utf-8")

    def tearDown(self) -> None:
        self.temp.cleanup()

    def test_fixture_schedule_hash_mismatch_stops_before_recomputation(self) -> None:
        fixture = json.loads(self.fixture_path.read_text(encoding="utf-8"))
        fixture["scheduleSha256"] = "0" * 64
        self.fixture_path.write_text(json.dumps(fixture), encoding="utf-8")
        ok, errors, meta = ref.verify_fixture_readonly(self.snapshot_path, self.fixture_path, self.schedule)
        self.assertFalse(ok)
        self.assertEqual(meta["stage"], "hash_gate")
        self.assertNotIn("recomputed", meta)
        self.assertTrue(any("schedule SHA-256 self-mismatch" in error for error in errors))

    def test_live_schedule_mismatch_stops_before_performance_comparison(self) -> None:
        live = copy.deepcopy(self.schedule)
        live[0]["weights"][0] += 1e-6
        live[0]["weights"][1] -= 1e-6
        ok, errors, meta = ref.verify_fixture_readonly(self.snapshot_path, self.fixture_path, live)
        self.assertFalse(ok)
        self.assertEqual(meta["stage"], "schedule_gate")
        self.assertNotIn("recomputed", meta)
        self.assertTrue(any("weights" in error for error in errors))

    def test_exact_hash_mode_rejects_structurally_equivalent_but_different_hash_claim(self) -> None:
        # Same values must produce the same canonical hash; a changed weight must not pass exact mode.
        live = copy.deepcopy(self.schedule)
        ok, _, meta = ref.verify_fixture_readonly(
            self.snapshot_path, self.fixture_path, live, require_exact_schedule_hash=True,
        )
        self.assertTrue(ok)
        self.assertIn("recomputed", meta)
        live[0]["weights"] = [0.5000000000001, 0.4999999999999]
        ok, errors, meta = ref.verify_fixture_readonly(
            self.snapshot_path, self.fixture_path, live, require_exact_schedule_hash=True,
        )
        self.assertFalse(ok)
        self.assertEqual(meta["stage"], "schedule_gate")
        self.assertNotIn("recomputed", meta)


if __name__ == "__main__":
    unittest.main()
