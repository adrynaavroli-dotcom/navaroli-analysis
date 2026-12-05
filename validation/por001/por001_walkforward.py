#!/usr/bin/env python3
"""
Independent standard-library Python reference for POR-001 walk-forward evaluation.

Methodology (independent of TypeScript driftGross):
  - Uses physical holdings (asset units) and snapshot prices directly.
  - At each REBALANCED origin t (return index t, corresponding to aligned price
    index t + 1), allocates unit capital V_0 = 1.0 to target weights w:
        units_i = w_i / P_{i, t+1}
  - At a HELD origin (optimizer failure with live holdings), keeps existing
    physical units_i unchanged — no trade, no turnover.
  - Over each holding day k = 1..rebalance in the block:
        V_k = sum_i (units_i * P_{i, t+1+k})
        r_{p,k} = (V_k / V_{k-1}) - 1.0
    If V_k <= 0, the strategy terminates as INSOLVENT; if non-finite or
    V_{k-1} <= 0, it terminates as NUMERICALLY_UNSTABLE.
  - At block end (k = rebalance), drifted weights are:
        w_drifted_i = (units_i * P_{i, t+1+rebalance}) / V_rebalance
    and annualized realized volatility is sample_std(r_p, ddof=1) * sqrt(252).
  - Actual one-way turnover on a rebalance of an existing live portfolio is:
        0.5 * sum_i |w_target_i - w_prev_drifted_i|
  - Equal-weight (EW) runs independently on every scheduled origin using the
    exact same physical-units engine.

Modes:
  - Default (read-only): validates snapshot/calendar hashes and compares
    recomputed physical-units outputs against the approved frozen fixture.
    Never writes or modifies any file.
  - Fixture update (opt-in): requires BOTH --update-fixture AND --reason "<text>"
    plus --schedule-json <path> (or existing fixture schedule). Prints a
    human-reviewable unified diff before writing.

Disclosures:
  - Snapshot prices are split-adjusted closes; dividends are NOT adjusted.
  - Transaction costs are excluded; exact rebalancing to target is assumed.
  - Descriptive out-of-sample protocol only; no superiority claim is made.
"""

from __future__ import annotations

import argparse
import difflib
import hashlib
import json
import math
import platform
import statistics
import sys
from fractions import Fraction
from pathlib import Path
from typing import Any

TRADING_DAYS = 252
DEFAULT_TOLERANCE = 1e-12
SCHEMA_VERSION = "por001.walkforward.reference.v1"
DEFAULT_IMPLEMENTATION_VERSION = "quant-engine/por001-min-variance@1.2.0"

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SNAPSHOT_PATH = ROOT / "src/lib/validation/fixtures/por001-snapshot.json"
DEFAULT_FIXTURE_PATH = ROOT / "validation/por001/fixtures/por001-walkforward-reference.json"


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_json(obj: Any) -> str:
    canonical = json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def align_snapshot_prices(snapshot: dict[str, Any]) -> tuple[list[str], list[str], dict[str, list[float]]]:
    """Validate and inner-join price dates across meta.tickers in strictly ascending date order."""
    if not isinstance(snapshot, dict) or "meta" not in snapshot or "series" not in snapshot:
        raise ValueError("Malformed snapshot: missing meta or series")
    raw_tickers = snapshot["meta"].get("tickers")
    if not isinstance(raw_tickers, list) or not raw_tickers or not all(isinstance(t, str) and t for t in raw_tickers):
        raise ValueError("Malformed snapshot: meta.tickers must be a non-empty list of strings")
    if len(set(raw_tickers)) != len(raw_tickers):
        raise ValueError("Malformed snapshot: duplicate tickers")
    tickers: list[str] = list(raw_tickers)
    series = snapshot["series"]
    if not isinstance(series, dict):
        raise ValueError("Malformed snapshot: series must be an object")
    date_maps: dict[str, dict[str, float]] = {}
    common_dates: set[str] | None = None
    for t in tickers:
        if t not in series or not isinstance(series[t], dict):
            raise ValueError(f"Malformed snapshot: missing series for {t}")
        dates = series[t]["dates"]
        closes = series[t]["closes"]
        if not isinstance(dates, list) or not isinstance(closes, list) or len(dates) != len(closes) or not dates:
            raise ValueError(f"Mismatched or empty dates/closes for {t}")
        dm: dict[str, float] = {}
        prev_d: str | None = None
        for d, c in zip(dates, closes):
            if not isinstance(d, str) or not d:
                raise ValueError(f"Invalid date for {t}: {d!r}")
            if prev_d is not None and d <= prev_d:
                raise ValueError(f"Dates for {t} are not strictly increasing at {d!r} <= {prev_d!r}")
            prev_d = d
            if isinstance(c, bool) or not isinstance(c, (int, float)):
                raise ValueError(f"Non-numeric close for {t} on {d}: {c!r}")
            fc = float(c)
            if not math.isfinite(fc) or fc <= 0.0:
                raise ValueError(f"Non-positive or non-finite close for {t} on {d}: {c!r}")
            dm[d] = fc
        date_maps[t] = dm
        common_dates = set(dm.keys()) if common_dates is None else (common_dates & set(dm.keys()))
    aligned_dates = sorted(common_dates or set())
    if len(aligned_dates) < 2:
        raise ValueError(f"Aligned snapshot calendar too short: {len(aligned_dates)} dates")
    aligned_prices = {t: [date_maps[t][d] for d in aligned_dates] for t in tickers}
    return tickers, aligned_dates, aligned_prices


def compute_calendar_hash(tickers: list[str], aligned_dates: list[str]) -> str:
    return sha256_json({"tickers": tickers, "dates": aligned_dates})


def compute_schedule_hash(schedule: list[dict[str, Any]]) -> str:
    canonical = [
        {
            "index": o["index"],
            "date": o["date"],
            "status": o["status"],
            "optimizerStatus": o["optimizerStatus"],
            "weights": o["weights"],
        }
        for o in schedule
    ]
    return sha256_json(canonical)


def _is_valid_number(v: Any) -> bool:
    return not isinstance(v, bool) and isinstance(v, (int, float)) and math.isfinite(float(v))


def validate_schedule(
    schedule: Any,
    tickers: list[str],
    aligned_dates: list[str],
    rebalance: int,
) -> None:
    """Fail-closed validation of schedule structure, index bounds, dates and weights."""
    if isinstance(rebalance, bool) or not isinstance(rebalance, int) or rebalance < 1:
        raise ValueError(f"Invalid rebalance horizon: {rebalance!r}")
    if not isinstance(schedule, list) or not schedule:
        raise ValueError("Schedule must be a non-empty list")
    n_assets = len(tickers)
    prev_idx: int | None = None
    for pos, item in enumerate(schedule):
        if not isinstance(item, dict):
            raise ValueError(f"Schedule[{pos}] must be an object")
        idx = item.get("index")
        if isinstance(idx, bool) or not isinstance(idx, int) or idx < 0:
            raise ValueError(f"Schedule[{pos}].index invalid: {idx!r}")
        if prev_idx is not None and idx <= prev_idx:
            raise ValueError(f"Schedule indices not strictly increasing at [{pos}]: {idx} <= {prev_idx}")
        prev_idx = idx
        price_start_idx = idx + 1
        if price_start_idx + rebalance >= len(aligned_dates):
            raise ValueError(
                f"Schedule[{pos}] block [{price_start_idx}..{price_start_idx + rebalance}] "
                f"exceeds aligned calendar length {len(aligned_dates)}"
            )
        date = item.get("date")
        if not isinstance(date, str) or date != aligned_dates[price_start_idx]:
            raise ValueError(
                f"Schedule[{pos}] date mismatch at return index {idx}: "
                f"schedule={date!r}, aligned_prices={aligned_dates[price_start_idx]!r}"
            )
        opt_status = item.get("optimizerStatus")
        # Canonical TypeScript WalkForwardOrigin.optimizerStatus is SUCCESS | FAILURE.
        # Do not alias FAILED or other labels: schedule identity depends on the exact contract.
        if opt_status not in ("SUCCESS", "FAILURE"):
            raise ValueError(f"Schedule[{pos}].optimizerStatus invalid: {opt_status!r}")
        weights = item.get("weights")
        if opt_status == "SUCCESS":
            # After a terminal event TypeScript still reports optimizer diagnostics
            # (SUCCESS/FAILURE), but deliberately exposes no target weights.
            if weights is None:
                continue
            if not isinstance(weights, list) or len(weights) != n_assets:
                raise ValueError(f"Schedule[{pos}].weights must have length {n_assets}")
            if not all(_is_valid_number(w) for w in weights):
                raise ValueError(f"Schedule[{pos}].weights contains non-finite value")
        else:
            if weights is not None:
                raise ValueError(f"Schedule[{pos}].weights must be null when optimizerStatus=FAILURE")


def compare_schedules(
    live_schedule: list[dict[str, Any]],
    frozen_schedule: list[dict[str, Any]],
    weight_tol: float = DEFAULT_TOLERANCE,
    require_exact_hash: bool = False,
) -> tuple[bool, list[str], float, str, str]:
    """Compare live TS schedule against frozen fixture schedule before any performance evaluation."""
    errors: list[str] = []
    max_weight_err = 0.0
    live_sha = compute_schedule_hash(live_schedule)
    frozen_sha = compute_schedule_hash(frozen_schedule)

    if len(live_schedule) != len(frozen_schedule):
        errors.append(f"schedule.length: expected {len(frozen_schedule)}, got {len(live_schedule)}")
        return False, errors, max_weight_err, live_sha, frozen_sha

    for i, (a, e) in enumerate(zip(live_schedule, frozen_schedule)):
        for field in ("index", "date", "status", "optimizerStatus"):
            if a.get(field) != e.get(field):
                errors.append(f"schedule[{i}].{field}: expected {e.get(field)!r}, got {a.get(field)!r}")
        aw = a.get("weights")
        ew = e.get("weights")
        if (aw is None) != (ew is None):
            errors.append(f"schedule[{i}].weights: expected {ew!r}, got {aw!r}")
        elif aw is not None and ew is not None:
            if len(aw) != len(ew):
                errors.append(f"schedule[{i}].weights.length: expected {len(ew)}, got {len(aw)}")
            else:
                for j, (wv_a, wv_e) in enumerate(zip(aw, ew)):
                    if not _is_valid_number(wv_a) or not _is_valid_number(wv_e):
                        errors.append(f"schedule[{i}].weights[{j}]: non-finite weight")
                        continue
                    err = abs(float(wv_a) - float(wv_e))
                    if err > max_weight_err:
                        max_weight_err = err
                    if err > weight_tol:
                        errors.append(
                            f"schedule[{i}].weights[{j}]: expected {wv_e!r}, got {wv_a!r} "
                            f"(absErr={err:.3e} > {weight_tol:.1e})"
                        )

    if require_exact_hash and live_sha != frozen_sha:
        errors.append(f"scheduleSha256 (same-runtime exact check): expected {frozen_sha}, got {live_sha}")

    return len(errors) == 0, errors, max_weight_err, live_sha, frozen_sha


def sample_std_annualized(daily_returns: list[float]) -> float | None:
    if len(daily_returns) < 2:
        return None
    if not all(math.isfinite(r) for r in daily_returns):
        return None
    return statistics.stdev(daily_returns) * math.sqrt(TRADING_DAYS)


def one_way_turnover(target: list[float], prev_drifted: list[float]) -> float:
    return 0.5 * sum(abs(a - b) for a, b in zip(target, prev_drifted))


def hhi(weights: list[float]) -> float:
    return sum(w * w for w in weights)


def turnover_stats(values: list[float]) -> dict[str, Any] | None:
    if not values:
        return None
    s = sorted(values)
    n = len(s)
    med = s[n // 2] if n % 2 == 1 else 0.5 * (s[n // 2 - 1] + s[n // 2])
    return {
        "mean": sum(s) / n,
        "median": med,
        "min": s[0],
        "max": s[-1],
        "n": n,
    }


def _exact_portfolio_value(units: list[float], prices: list[float]) -> Fraction | None:
    """Exact rational sum(units_i * prices_i) over binary64 inputs to certify sign without rounding artifacts."""
    if len(units) != len(prices):
        return None
    total = Fraction(0)
    for u, p in zip(units, prices):
        if not math.isfinite(u) or not math.isfinite(p):
            return None
        total += Fraction.from_float(u) * Fraction.from_float(p)
    return total


def _fraction_to_positive_float(val: Fraction) -> float | None:
    """Convert a strictly positive Fraction to finite positive binary64, or None on overflow/underflow."""
    try:
        f = float(val)
    except OverflowError:
        return None
    if not math.isfinite(f) or f <= 0.0:
        return None
    return f


def run_physical_units_block(
    units: list[float],
    tickers: list[str],
    aligned_dates: list[str],
    aligned_prices: dict[str, list[float]],
    price_start_idx: int,
    rebalance: int,
) -> dict[str, Any]:
    """
    Hold fixed physical units over `rebalance` trading days starting from
    price index `price_start_idx` (origin date price) through
    `price_start_idx + rebalance`.
    Uses exact rational sign certification (Fraction.from_float) so a merely
    rounded zero/negative float is never misclassified as economic insolvency.
    """
    n_assets = len(tickers)
    if len(units) != n_assets or not all(math.isfinite(u) for u in units):
        return {
            "outcome": "NUMERICALLY_UNSTABLE",
            "eventDate": aligned_dates[price_start_idx],
            "reason": "Non-finite or dimension-mismatched physical units",
            "realizedVol": None,
            "driftedWeights": None,
        }
    start_prices = [aligned_prices[tickers[i]][price_start_idx] for i in range(n_assets)]
    v_prev_exact = _exact_portfolio_value(units, start_prices)
    if v_prev_exact is None:
        return {
            "outcome": "NUMERICALLY_UNSTABLE",
            "eventDate": aligned_dates[price_start_idx],
            "reason": "Non-finite initial block portfolio value",
            "realizedVol": None,
            "driftedWeights": None,
        }
    if v_prev_exact <= 0:
        return {
            "outcome": "INSOLVENT",
            "eventDate": aligned_dates[price_start_idx],
            "reason": f"Initial block portfolio value non-positive (exact={float(v_prev_exact):.3e})",
            "realizedVol": None,
            "driftedWeights": None,
        }
    v_prev = _fraction_to_positive_float(v_prev_exact)
    if v_prev is None:
        return {
            "outcome": "NUMERICALLY_UNSTABLE",
            "eventDate": aligned_dates[price_start_idx],
            "reason": "Positive initial portfolio value unrepresentable in binary64",
            "realizedVol": None,
            "driftedWeights": None,
        }

    daily_returns: list[float] = []
    v_curr = v_prev
    for step in range(1, rebalance + 1):
        p_idx = price_start_idx + step
        day_prices = [aligned_prices[tickers[i]][p_idx] for i in range(n_assets)]
        v_curr_exact = _exact_portfolio_value(units, day_prices)
        if v_curr_exact is None:
            return {
                "outcome": "NUMERICALLY_UNSTABLE",
                "eventDate": aligned_dates[p_idx],
                "reason": "Non-finite portfolio value",
                "realizedVol": None,
                "driftedWeights": None,
            }
        if v_curr_exact <= 0:
            return {
                "outcome": "INSOLVENT",
                "eventDate": aligned_dates[p_idx],
                "reason": "Portfolio value non-positive (exact rational sign <= 0)",
                "realizedVol": None,
                "driftedWeights": None,
            }
        v_curr = _fraction_to_positive_float(v_curr_exact)
        if v_curr is None:
            return {
                "outcome": "NUMERICALLY_UNSTABLE",
                "eventDate": aligned_dates[p_idx],
                "reason": "Positive portfolio value unrepresentable in binary64",
                "realizedVol": None,
                "driftedWeights": None,
            }
        r_p = (v_curr / v_prev) - 1.0
        if not math.isfinite(r_p):
            return {
                "outcome": "NUMERICALLY_UNSTABLE",
                "eventDate": aligned_dates[p_idx],
                "reason": "Non-finite daily portfolio return",
                "realizedVol": None,
                "driftedWeights": None,
            }
        daily_returns.append(r_p)
        v_prev = v_curr

    end_idx = price_start_idx + rebalance
    drifted = [(units[i] * aligned_prices[tickers[i]][end_idx]) / v_curr for i in range(n_assets)]
    if not all(math.isfinite(w) for w in drifted):
        return {
            "outcome": "NUMERICALLY_UNSTABLE",
            "eventDate": aligned_dates[end_idx],
            "reason": "Non-finite drifted weights",
            "realizedVol": None,
            "driftedWeights": None,
        }
    return {
        "outcome": "COMPLETED",
        "eventDate": None,
        "reason": None,
        "realizedVol": sample_std_annualized(daily_returns),
        "driftedWeights": drifted,
    }


def evaluate_walkforward_physical_units(
    tickers: list[str],
    aligned_dates: list[str],
    aligned_prices: dict[str, list[float]],
    schedule: list[dict[str, Any]],
    rebalance: int,
) -> dict[str, Any]:
    """
    Evaluate GMV and EW walk-forward from a frozen optimizer schedule using
    physical holdings/units and aligned snapshot prices.
    """
    validate_schedule(schedule, tickers, aligned_dates, rebalance)
    n_assets = len(tickers)
    ew_target = [1.0 / n_assets] * n_assets

    # Return index t corresponds to price index t + 1 (since return[0] uses price[0]->price[1]).
    gmv_units: list[float] | None = None
    gmv_prev_drifted: list[float] | None = None
    gmv_prev_target: list[float] | None = None
    gmv_terminated = False
    gmv_terminal_event: dict[str, Any] | None = None

    ew_units: list[float] | None = None
    ew_prev_drifted: list[float] | None = None
    ew_terminated = False
    ew_terminal_event: dict[str, Any] | None = None

    origins_out: list[dict[str, Any]] = []
    gmv_turnovers: list[float] = []
    ew_turnovers: list[float] = []
    gmv_target_changes: list[float] = []
    gmv_hhis: list[float] = []

    for item in schedule:
        ret_idx = int(item["index"])
        origin_date = str(item["date"])
        price_start_idx = ret_idx + 1
        if aligned_dates[price_start_idx] != origin_date:
            raise ValueError(
                f"Origin date mismatch at return index {ret_idx}: "
                f"schedule={origin_date}, aligned_prices={aligned_dates[price_start_idx]}"
            )

        opt_status = str(item["optimizerStatus"])
        status = str(item["status"])
        target_w = item["weights"]

        # --- GMV strategy ---
        gmv_action: str
        gmv_outcome: str
        gmv_vol: float | None = None
        gmv_to: float | None = None
        gmv_hhi_val: float | None = None
        gmv_drifted: list[float] | None = None
        out_weights: list[float] | None = None

        if gmv_terminated:
            gmv_action = "TERMINATED"
            gmv_outcome = "TERMINATED"
        elif opt_status == "SUCCESS" and target_w is None:
            raise ValueError(
                f"Schedule origin {ret_idx}: SUCCESS weights may be null only after a GMV terminal event"
            )
        elif opt_status == "SUCCESS" and target_w is not None:
            out_weights = [float(w) for w in target_w]
            gmv_action = "REBALANCED"
            if gmv_prev_drifted is not None:
                gmv_to = one_way_turnover(out_weights, gmv_prev_drifted)
                gmv_turnovers.append(gmv_to)
            if gmv_prev_target is not None:
                gmv_target_changes.append(one_way_turnover(out_weights, gmv_prev_target))
            gmv_prev_target = out_weights
            gmv_hhi_val = hhi(out_weights)
            gmv_hhis.append(gmv_hhi_val)
            # Allocate unit capital V_0 = 1.0 into physical units at origin close
            gmv_units = [out_weights[i] / aligned_prices[tickers[i]][price_start_idx] for i in range(n_assets)]
            blk = run_physical_units_block(gmv_units, tickers, aligned_dates, aligned_prices, price_start_idx, rebalance)
            gmv_outcome = blk["outcome"]
            if gmv_outcome == "COMPLETED":
                gmv_vol = blk["realizedVol"]
                gmv_drifted = blk["driftedWeights"]
                gmv_prev_drifted = gmv_drifted
            else:
                gmv_terminated = True
                gmv_units = None
                gmv_prev_drifted = None
                gmv_terminal_event = {
                    "outcome": gmv_outcome,
                    "originIndex": ret_idx,
                    "originDate": origin_date,
                    "eventDate": blk["eventDate"],
                    "reason": blk["reason"],
                }
        elif gmv_units is not None:
            gmv_action = "HELD"
            blk = run_physical_units_block(gmv_units, tickers, aligned_dates, aligned_prices, price_start_idx, rebalance)
            gmv_outcome = blk["outcome"]
            if gmv_outcome == "COMPLETED":
                gmv_vol = blk["realizedVol"]
                gmv_drifted = blk["driftedWeights"]
                gmv_prev_drifted = gmv_drifted
            else:
                gmv_terminated = True
                gmv_units = None
                gmv_prev_drifted = None
                gmv_terminal_event = {
                    "outcome": gmv_outcome,
                    "originIndex": ret_idx,
                    "originDate": origin_date,
                    "eventDate": blk["eventDate"],
                    "reason": blk["reason"],
                }
        else:
            gmv_action = "NO_PORTFOLIO"
            gmv_outcome = "NO_PORTFOLIO"

        # --- EW strategy (independent of GMV) ---
        ew_action: str
        ew_outcome: str
        ew_vol: float | None = None
        ew_to: float | None = None
        ew_drifted: list[float] | None = None

        if ew_terminated:
            ew_action = "TERMINATED"
            ew_outcome = "TERMINATED"
        else:
            ew_action = "REBALANCED"
            if ew_prev_drifted is not None:
                ew_to = one_way_turnover(ew_target, ew_prev_drifted)
                ew_turnovers.append(ew_to)
            ew_units = [ew_target[i] / aligned_prices[tickers[i]][price_start_idx] for i in range(n_assets)]
            ew_blk = run_physical_units_block(ew_units, tickers, aligned_dates, aligned_prices, price_start_idx, rebalance)
            ew_outcome = ew_blk["outcome"]
            if ew_outcome == "COMPLETED":
                ew_vol = ew_blk["realizedVol"]
                ew_drifted = ew_blk["driftedWeights"]
                ew_prev_drifted = ew_drifted
            else:
                ew_terminated = True
                ew_units = None
                ew_prev_drifted = None
                ew_terminal_event = {
                    "outcome": ew_outcome,
                    "originIndex": ret_idx,
                    "originDate": origin_date,
                    "eventDate": ew_blk["eventDate"],
                    "reason": ew_blk["reason"],
                }

        origins_out.append({
            "date": origin_date,
            "index": ret_idx,
            "status": status,
            "optimizerStatus": opt_status,
            "portfolioAction": gmv_action,
            "blockOutcome": gmv_outcome,
            "weights": out_weights,
            "realizedVol": gmv_vol,
            "turnover": gmv_to,
            "hhi": gmv_hhi_val,
            "driftedWeights": gmv_drifted,
            "ewAction": ew_action,
            "ewBlockOutcome": ew_outcome,
            "ewRealizedVol": ew_vol,
            "ewTurnover": ew_to,
            "ewDriftedWeights": ew_drifted,
        })

    def build_coverage(is_ew: bool) -> dict[str, Any]:
        action_key = "ewAction" if is_ew else "portfolioAction"
        outcome_key = "ewBlockOutcome" if is_ew else "blockOutcome"
        vol_key = "ewRealizedVol" if is_ew else "realizedVol"
        vols = [o[vol_key] for o in origins_out if o[vol_key] is not None]
        return {
            "scheduled": len(origins_out),
            "completed": sum(1 for o in origins_out if o[outcome_key] == "COMPLETED"),
            "insolvent": sum(1 for o in origins_out if o[outcome_key] == "INSOLVENT"),
            "numericallyUnstable": sum(1 for o in origins_out if o[outcome_key] == "NUMERICALLY_UNSTABLE"),
            "noPortfolio": sum(1 for o in origins_out if o[outcome_key] == "NO_PORTFOLIO"),
            "terminated": sum(1 for o in origins_out if o[outcome_key] == "TERMINATED"),
            "rebalanced": sum(1 for o in origins_out if o[action_key] == "REBALANCED"),
            "held": sum(1 for o in origins_out if o[action_key] == "HELD"),
            "volBlocks": len(vols),
            "meanRealizedVol": (sum(vols) / len(vols)) if vols else None,
            "meanRealizedVolN": len(vols),
            "terminalEvent": ew_terminal_event if is_ew else gmv_terminal_event,
        }

    gmv_cov = build_coverage(is_ew=False)
    ew_cov = build_coverage(is_ew=True)
    matched_pairs = [
        (o["realizedVol"], o["ewRealizedVol"])
        for o in origins_out
        if o["realizedVol"] is not None and o["ewRealizedVol"] is not None
    ]
    has_terminal = gmv_terminal_event is not None or ew_terminal_event is not None
    m_gmv = (sum(p[0] for p in matched_pairs) / len(matched_pairs)) if matched_pairs else None
    m_ew = (sum(p[1] for p in matched_pairs) / len(matched_pairs)) if matched_pairs else None
    m_ratio = (m_gmv / m_ew) if (not has_terminal and m_gmv is not None and m_ew is not None and m_ew > 0) else None

    converged = sum(1 for o in origins_out if o["optimizerStatus"] == "SUCCESS")
    failed = len(origins_out) - converged

    summary = {
        "origins": len(origins_out),
        "converged": converged,
        "failed": failed,
        "gmvMeanRealizedVol": m_gmv,
        "ewMeanRealizedVol": m_ew,
        "volRatio": m_ratio,
        "gmvMeanHhi": (sum(gmv_hhis) / len(gmv_hhis)) if gmv_hhis else None,
        "gmvMeanTargetWeightChange": (sum(gmv_target_changes) / len(gmv_target_changes)) if gmv_target_changes else None,
        "gmvActualTurnover": turnover_stats(gmv_turnovers),
        "ewActualTurnover": turnover_stats(ew_turnovers),
        "gmv": gmv_cov,
        "ew": ew_cov,
        "matched": {
            "blocks": len(matched_pairs),
            "gmvMeanRealizedVol": m_gmv,
            "ewMeanRealizedVol": m_ew,
            "volRatio": m_ratio,
            "preTerminalEventOnly": has_terminal,
        },
    }
    return {"origins": origins_out, "summary": summary}


def compare_values(actual: Any, expected: Any, tol: float, path: str = "$") -> tuple[list[str], float]:
    """Recursively compare expected vs actual with absolute tolerance for floats."""
    diffs: list[str] = []
    max_err = 0.0
    if isinstance(actual, bool) or isinstance(expected, bool):
        if actual is not expected:
            diffs.append(f"{path}: expected {expected!r}, got {actual!r}")
        return diffs, max_err
    if isinstance(actual, (int, float)) and isinstance(expected, (int, float)):
        err = abs(float(actual) - float(expected))
        if err > max_err:
            max_err = err
        if err > tol:
            diffs.append(f"{path}: expected {expected!r}, got {actual!r} (absErr={err:.3e} > {tol:.1e})")
        return diffs, max_err
    if isinstance(actual, list) and isinstance(expected, list):
        if len(actual) != len(expected):
            diffs.append(f"{path}.length: expected {len(expected)}, got {len(actual)}")
            return diffs, max_err
        for i, (a, e) in enumerate(zip(actual, expected)):
            d, me = compare_values(a, e, tol, f"{path}[{i}]")
            diffs.extend(d)
            max_err = max(max_err, me)
        return diffs, max_err
    if isinstance(actual, dict) and isinstance(expected, dict):
        for k in sorted(set(actual.keys()) | set(expected.keys())):
            if k not in actual:
                diffs.append(f"{path}.{k}: missing in actual")
            elif k not in expected:
                diffs.append(f"{path}.{k}: unexpected in actual")
            else:
                d, me = compare_values(actual[k], expected[k], tol, f"{path}.{k}")
                diffs.extend(d)
                max_err = max(max_err, me)
        return diffs, max_err
    if actual != expected:
        diffs.append(f"{path}: expected {expected!r}, got {actual!r}")
    return diffs, max_err


def build_fixture(
    snapshot_path: Path,
    schedule: list[dict[str, Any]],
    protocol: dict[str, Any],
    reason: str,
    implementation_version: str = DEFAULT_IMPLEMENTATION_VERSION,
) -> dict[str, Any]:
    raw_snap = snapshot_path.read_bytes()
    snap = json.loads(raw_snap.decode("utf-8"))
    tickers, aligned_dates, aligned_prices = align_snapshot_prices(snap)
    snap_sha = sha256_bytes(raw_snap)
    cal_sha = compute_calendar_hash(tickers, aligned_dates)
    sched_sha = compute_schedule_hash(schedule)
    expected = evaluate_walkforward_physical_units(
        tickers, aligned_dates, aligned_prices, schedule, int(protocol["rebalance"])
    )
    return {
        "schemaVersion": SCHEMA_VERSION,
        "implementationVersion": implementation_version,
        "updateReason": reason,
        "pythonRuntime": {
            "version": platform.python_version(),
            "implementation": platform.python_implementation(),
            "platform": platform.platform(),
        },
        "methodology": "Independent physical-units buy-and-hold reference on aligned snapshot closes (stdlib only).",
        "disclosures": [
            "Snapshot prices are split-adjusted closes; dividends are NOT adjusted.",
            "Transaction costs are excluded; exact rebalancing to target is assumed.",
            "Descriptive out-of-sample protocol only; no superiority claim is made.",
        ],
        "snapshot": {
            "path": "src/lib/validation/fixtures/por001-snapshot.json",
            "sha256": snap_sha,
            "calendarSha256": cal_sha,
            "tickers": tickers,
            "priceRows": len(aligned_dates),
            "firstPriceDate": aligned_dates[0],
            "lastPriceDate": aligned_dates[-1],
        },
        "protocol": protocol,
        "tolerances": {
            "scheduleWeightAbs": DEFAULT_TOLERANCE,
            "performanceAbs": DEFAULT_TOLERANCE,
            "turnoverAbs": DEFAULT_TOLERANCE,
            "driftedWeightAbs": DEFAULT_TOLERANCE,
            "countsAndStates": "exact",
        },
        "scheduleSha256": sched_sha,
        "schedule": [
            {
                "index": int(o["index"]),
                "date": str(o["date"]),
                "status": str(o["status"]),
                "optimizerStatus": str(o["optimizerStatus"]),
                "weights": o["weights"],
            }
            for o in schedule
        ],
        "expected": expected,
    }


def _categorize_errors(actual: Any, expected: Any, tol: float) -> tuple[list[str], dict[str, float]]:
    """Compare expected vs actual and track max absolute error by output category."""
    categories = {"performance": 0.0, "turnover": 0.0, "driftedWeights": 0.0, "other": 0.0}
    diffs: list[str] = []

    def classify(path: str) -> str:
        if "driftedWeights" in path or "ewDriftedWeights" in path:
            return "driftedWeights"
        if "turnover" in path.lower():
            return "turnover"
        if "vol" in path.lower() or "ratio" in path.lower():
            return "performance"
        return "other"

    def visit(a: Any, e: Any, path: str) -> None:
        if isinstance(a, bool) or isinstance(e, bool):
            if a is not e:
                diffs.append(f"{path}: expected {e!r}, got {a!r}")
            return
        if isinstance(a, (int, float)) and isinstance(e, (int, float)):
            err = abs(float(a) - float(e))
            cat = classify(path)
            if err > categories[cat]:
                categories[cat] = err
            if err > tol:
                diffs.append(f"{path}: expected {e!r}, got {a!r} (absErr={err:.3e} > {tol:.1e})")
            return
        if isinstance(a, list) and isinstance(e, list):
            if len(a) != len(e):
                diffs.append(f"{path}.length: expected {len(e)}, got {len(a)}")
                return
            for i, (ai, ei) in enumerate(zip(a, e)):
                visit(ai, ei, f"{path}[{i}]")
            return
        if isinstance(a, dict) and isinstance(e, dict):
            for k in sorted(set(a.keys()) | set(e.keys())):
                if k not in a:
                    diffs.append(f"{path}.{k}: missing in actual")
                elif k not in e:
                    diffs.append(f"{path}.{k}: unexpected in actual")
                else:
                    visit(a[k], e[k], f"{path}.{k}")
            return
        if a != e:
            diffs.append(f"{path}: expected {e!r}, got {a!r}")

    visit(actual, expected, "$")
    return diffs, categories


def verify_fixture_readonly(
    snapshot_path: Path,
    fixture_path: Path,
    live_schedule: list[dict[str, Any]] | None = None,
    require_exact_schedule_hash: bool = False,
) -> tuple[bool, list[str], dict[str, Any]]:
    """
    Read-only verification of:
      1. Snapshot & calendar hashes + fixture schedule self-integrity hash.
      2. If live_schedule is provided: live TS schedule vs frozen schedule gate
         (stops BEFORE any performance evaluation on mismatch).
      3. Independent physical-units evaluation of the schedule on the frozen snapshot
         and comparison against frozen expected outputs.
    """
    errors: list[str] = []
    raw_snap = snapshot_path.read_bytes()
    snap = json.loads(raw_snap.decode("utf-8"))
    fixture = json.loads(fixture_path.read_text(encoding="utf-8"))

    tickers, aligned_dates, aligned_prices = align_snapshot_prices(snap)
    snap_sha = sha256_bytes(raw_snap)
    cal_sha = compute_calendar_hash(tickers, aligned_dates)
    frozen_sched_sha = compute_schedule_hash(fixture["schedule"])
    rebalance = int(fixture["protocol"]["rebalance"])

    if snap_sha != fixture["snapshot"]["sha256"]:
        errors.append(f"Snapshot SHA-256 mismatch: actual={snap_sha}, fixture={fixture['snapshot']['sha256']}")
    if cal_sha != fixture["snapshot"]["calendarSha256"]:
        errors.append(f"Calendar SHA-256 mismatch: actual={cal_sha}, fixture={fixture['snapshot']['calendarSha256']}")
    if frozen_sched_sha != fixture["scheduleSha256"]:
        errors.append(f"Fixture schedule SHA-256 self-mismatch: actual={frozen_sched_sha}, fixture={fixture['scheduleSha256']}")

    if errors:
        return False, errors, {
            "stage": "hash_gate",
            "snapshotSha256": snap_sha,
            "calendarSha256": cal_sha,
            "scheduleSha256": frozen_sched_sha,
        }

    schedule_to_eval = fixture["schedule"]
    schedule_gate_info: dict[str, Any] = {
        "mode": "fixture-only",
        "frozenScheduleSha256": frozen_sched_sha,
        "liveScheduleSha256": frozen_sched_sha,
        "maxWeightAbsError": 0.0,
        "requireExactHash": False,
    }

    if live_schedule is not None:
        try:
            validate_schedule(live_schedule, tickers, aligned_dates, rebalance)
        except ValueError as exc:
            # Malformed live input is still a schedule-gate failure: never fall
            # through to physical-units performance evaluation.
            return False, [str(exc)], {
                "stage": "schedule_gate",
                "snapshotSha256": snap_sha,
                "calendarSha256": cal_sha,
                "scheduleSha256": frozen_sched_sha,
                "scheduleGate": {
                    "mode": "live-vs-frozen",
                    "frozenScheduleSha256": frozen_sched_sha,
                    "liveScheduleSha256": None,
                    "maxWeightAbsError": 0.0,
                    "requireExactHash": require_exact_schedule_hash,
                },
            }
        w_tol = float(fixture["tolerances"]["scheduleWeightAbs"])
        s_ok, s_errs, max_w_err, live_sha, _ = compare_schedules(
            live_schedule, fixture["schedule"], weight_tol=w_tol, require_exact_hash=require_exact_schedule_hash
        )
        schedule_gate_info = {
            "mode": "live-vs-frozen",
            "frozenScheduleSha256": frozen_sched_sha,
            "liveScheduleSha256": live_sha,
            "maxWeightAbsError": max_w_err,
            "requireExactHash": require_exact_schedule_hash,
        }
        if not s_ok:
            return False, s_errs, {
                "stage": "schedule_gate",
                "snapshotSha256": snap_sha,
                "calendarSha256": cal_sha,
                "scheduleSha256": frozen_sched_sha,
                "scheduleGate": schedule_gate_info,
            }
        schedule_to_eval = live_schedule

    tol = float(fixture["tolerances"]["performanceAbs"])
    recomputed = evaluate_walkforward_physical_units(
        tickers, aligned_dates, aligned_prices, schedule_to_eval, rebalance
    )
    diffs, max_by_cat = _categorize_errors(recomputed, fixture["expected"], tol)
    max_err = max(max_by_cat.values()) if max_by_cat else 0.0
    errors.extend(diffs)
    return len(errors) == 0, errors, {
        "stage": "complete",
        "snapshotSha256": snap_sha,
        "calendarSha256": cal_sha,
        "scheduleSha256": frozen_sched_sha,
        "scheduleGate": schedule_gate_info,
        "maxAbsError": max_err,
        "maxErrorsByCategory": max_by_cat,
        "tolerance": tol,
        "pythonRuntime": {
            "version": platform.python_version(),
            "implementation": platform.python_implementation(),
            "platform": platform.platform(),
        },
        "recomputed": recomputed,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="POR-001 independent physical-units walk-forward reference")
    parser.add_argument("--snapshot", type=Path, default=DEFAULT_SNAPSHOT_PATH)
    parser.add_argument("--fixture", type=Path, default=DEFAULT_FIXTURE_PATH)
    parser.add_argument("--update-fixture", action="store_true", help="Opt-in fixture generation/update mode")
    parser.add_argument("--reason", type=str, default="", help="Non-empty reason required with --update-fixture")
    parser.add_argument("--schedule-json", type=Path, default=None, help="JSON file containing {protocol, schedule}")
    parser.add_argument("--live-schedule-json", type=str, default=None, help="Live TS schedule JSON path (or '-' for stdin) for read-only verification")
    parser.add_argument("--require-exact-schedule-hash", action="store_true", help="Also require exact schedule SHA-256 match (same runtime)")
    parser.add_argument("--json", action="store_true", dest="json_output", help="Emit machine-readable JSON output (read-only)")
    parser.add_argument("--impl-version", type=str, default=DEFAULT_IMPLEMENTATION_VERSION)
    args = parser.parse_args(argv)

    if args.update_fixture:
        if not args.reason or not args.reason.strip():
            print("ERROR: --update-fixture requires a non-empty --reason.", file=sys.stderr)
            return 2
        if args.schedule_json is not None:
            payload = json.loads(args.schedule_json.read_text(encoding="utf-8"))
            schedule = payload["schedule"]
            protocol = payload["protocol"]
        elif args.fixture.exists():
            existing = json.loads(args.fixture.read_text(encoding="utf-8"))
            schedule = existing["schedule"]
            protocol = existing["protocol"]
        else:
            print("ERROR: --schedule-json is required when creating a new fixture.", file=sys.stderr)
            return 2

        new_fixture = build_fixture(args.snapshot, schedule, protocol, args.reason.strip(), args.impl_version)
        new_text = json.dumps(new_fixture, indent=1) + "\n"
        old_text = args.fixture.read_text(encoding="utf-8") if args.fixture.exists() else ""
        diff = list(difflib.unified_diff(
            old_text.splitlines(keepends=True),
            new_text.splitlines(keepends=True),
            fromfile=f"a/{args.fixture.name}",
            tofile=f"b/{args.fixture.name}",
        ))
        if diff:
            sys.stdout.writelines(diff)
        else:
            print("No diff against existing fixture.")
        args.fixture.parent.mkdir(parents=True, exist_ok=True)
        args.fixture.write_text(new_text, encoding="utf-8")
        print(f"Wrote fixture: {args.fixture} (snapshot={new_fixture['snapshot']['sha256'][:12]}, schedule={new_fixture['scheduleSha256'][:12]})")
        return 0

    live_schedule: list[dict[str, Any]] | None = None
    if args.live_schedule_json is not None:
        raw_live = sys.stdin.read() if args.live_schedule_json == "-" else Path(args.live_schedule_json).read_text(encoding="utf-8")
        live_payload = json.loads(raw_live)
        live_schedule = live_payload["schedule"] if isinstance(live_payload, dict) and "schedule" in live_payload else live_payload

    try:
        ok, errors, meta = verify_fixture_readonly(
            args.snapshot,
            args.fixture,
            live_schedule=live_schedule,
            require_exact_schedule_hash=args.require_exact_schedule_hash,
        )
    except ValueError as exc:
        ok, errors, meta = False, [str(exc)], {"stage": "validation_error"}

    if args.json_output:
        print(json.dumps({"ok": ok, "errors": errors, **meta}, allow_nan=False))
        return 0 if ok else 1

    if not ok:
        print("FAIL  POR-001 independent Python physical-units reference:", file=sys.stderr)
        for err in errors[:20]:
            print(f"  - {err}", file=sys.stderr)
        if len(errors) > 20:
            print(f"  ... ({len(errors) - 20} more errors)", file=sys.stderr)
        return 1
    print(
        f"PASS  POR-001 Python physical-units reference (Python {platform.python_version()}) · "
        f"maxAbs={meta['maxAbsError']:.2e} ≤ {meta['tolerance']:.1e} · "
        f"snapshot={meta['snapshotSha256'][:12]} calendar={meta['calendarSha256'][:12]} schedule={meta['scheduleSha256'][:12]}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())