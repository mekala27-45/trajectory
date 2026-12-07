"""Tokens, model latency and cost, summed over any group of runs.

One function, `summarise`, does the arithmetic for every level: a single run, every run of
one task, and a whole suite run. The run summary in the terminal and `trajectory report`
both call it, so the per task rows and the total cannot disagree about how they were added
up.

What counts as a model call: a step with `model_latency_ms` set. The agent loop puts the
latency of each call on exactly one step, the one that also carries the call's tokens, so a
reply that asked for three tools is one call, not three. Records written before the latency
was measured have no such step; their tokens and cost still count, and their latency reads
as not measured rather than as zero.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Callable, Sequence

from pydantic import Field

from trajectory_core.models import Run, StrictModel
from trajectory_core.pricing import PriceTable, step_cost


class UsageSummary(StrictModel):
    """Usage and spend for a group of runs."""

    runs: int = Field(ge=0, description="Runs in the group.")
    model_calls: int = Field(
        ge=0, description="Model calls the harness timed. Older records contribute none."
    )
    tokens_in: int = Field(ge=0, description="Input tokens the providers reported.")
    tokens_out: int = Field(ge=0, description="Output tokens the providers reported.")
    model_time_s: float | None = Field(
        default=None, description="Summed latency of the timed calls, null when none was timed."
    )
    call_latency_mean_s: float | None = Field(default=None, description="Mean per timed call.")
    call_latency_p50_s: float | None = Field(
        default=None, description="Median per timed call, by nearest rank."
    )
    call_latency_p95_s: float | None = Field(
        default=None, description="95th percentile per timed call, by nearest rank."
    )
    recorded_cost_usd: float = Field(
        ge=0.0, description="Summed cost_usd from the records, as LiteLLM reported it."
    )
    estimated_cost_usd: float | None = Field(
        default=None,
        description=(
            "Recorded tokens at the price table's list prices. Null when any run in the "
            "group is of a model the table does not price, because a partial sum would "
            "read as the whole."
        ),
    )
    unpriced_models: list[str] = Field(
        default_factory=list, description="Models in the group the price table has no entry for."
    )
    price_table_version: str = Field(description="Version of the table the estimate used.")


def percentile(values: Sequence[float], q: float) -> float:
    """The q-th percentile by nearest rank.

    Nearest rank always returns a latency that was actually observed, which keeps a p95
    over twenty calls readable as "the second slowest call" instead of an interpolated
    value no call took.

    Raises:
        ValueError: On an empty input or a q outside 0 to 100.
    """
    if not values:
        raise ValueError("percentile of no values")
    if not 0.0 < q <= 100.0:
        raise ValueError(f"q must be in (0, 100], got {q}")
    ordered = sorted(values)
    rank = math.ceil(q / 100.0 * len(ordered))
    return ordered[rank - 1]


def run_estimated_cost(run: Run, table: PriceTable) -> float | None:
    """One run's estimated cost, or None when its model has no price."""
    price = table.lookup(run.config.model)
    if price is None:
        return None
    return sum(step_cost(step, price) or 0.0 for step in run.steps)


def summarise(runs: Sequence[Run], table: PriceTable) -> UsageSummary:
    """Add up tokens, model latency and cost over a group of runs."""
    latencies_s = [
        step.model_latency_ms / 1000.0
        for run in runs
        for step in run.steps
        if step.model_latency_ms is not None
    ]
    estimate: float | None = 0.0
    unpriced: set[str] = set()
    for run in runs:
        cost = run_estimated_cost(run, table)
        if cost is None:
            unpriced.add(run.config.model)
            estimate = None
        elif estimate is not None:
            estimate += cost

    timed = bool(latencies_s)
    return UsageSummary(
        runs=len(runs),
        model_calls=len(latencies_s),
        tokens_in=sum(step.tokens_in for run in runs for step in run.steps),
        tokens_out=sum(step.tokens_out for run in runs for step in run.steps),
        model_time_s=round(sum(latencies_s), 3) if timed else None,
        call_latency_mean_s=round(sum(latencies_s) / len(latencies_s), 3) if timed else None,
        call_latency_p50_s=round(percentile(latencies_s, 50), 3) if timed else None,
        call_latency_p95_s=round(percentile(latencies_s, 95), 3) if timed else None,
        recorded_cost_usd=round(sum(run.total_cost_usd for run in runs), 6),
        estimated_cost_usd=round(estimate, 6) if estimate is not None else None,
        unpriced_models=sorted(unpriced),
        price_table_version=table.version,
    )


def summarise_by(
    runs: Sequence[Run], table: PriceTable, key: Callable[[Run], str]
) -> dict[str, UsageSummary]:
    """One summary per group, in key order. `key=lambda run: run.task_id` gives per task."""
    groups: dict[str, list[Run]] = defaultdict(list)
    for run in runs:
        groups[key(run)].append(run)
    return {name: summarise(groups[name], table) for name in sorted(groups)}
