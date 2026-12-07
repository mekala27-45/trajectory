"""How usage and cost are shown: the run summary, the replay, and `trajectory report`.

The arithmetic is `trajectory_core.usage`. This module only decides how the numbers read,
and keeps two rules in every format. A value that was not measured prints as `n/a`, never
as zero. And an estimate is never shown without the price table version that produced it,
because the same tokens priced by next month's table are a different number.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from rich.table import Table

from trajectory_core.models import Run, Step
from trajectory_core.pricing import PriceTable
from trajectory_core.usage import UsageSummary, summarise, summarise_by
from trajectory_runner.providers import STUB_PREFIX


def seconds(value: float | None) -> str:
    """A duration in seconds, or n/a when nothing was timed."""
    return "n/a" if value is None else f"{value:.2f}s"


def estimate(value: float | None) -> str:
    """An estimated cost, or `unpriced` when the table has no price for a model in it."""
    return "unpriced" if value is None else f"{value:.4f}"


def step_label(step: Step) -> str:
    """What one step's model call took, for the replay, or an empty string for none.

    Only the step that carries a call has tokens or a latency. The other steps of a reply
    that asked for several tools print nothing rather than a row of zeros.
    """
    parts: list[str] = []
    if step.model_latency_ms is not None:
        parts.append(f"model {step.model_latency_ms / 1000:.2f}s")
    if step.tokens_in or step.tokens_out:
        parts.append(f"{step.tokens_in:,} in / {step.tokens_out:,} out")
    return ", ".join(parts)


def run_line(run: Run, table: PriceTable) -> str:
    """One run's usage in a sentence, for the replay header."""
    total = summarise([run], table)
    return (
        f"{total.model_calls} timed model call(s), {total.tokens_in:,} tokens in, "
        f"{total.tokens_out:,} out, model time {seconds(total.model_time_s)}, "
        f"estimated {estimate(total.estimated_cost_usd)} USD at model prices "
        f"{table.version}"
    )


def usage_table(runs: Sequence[Run], table: PriceTable) -> Table:
    """Per task usage with a total row, printed after the summary at the end of a run."""
    grid = Table(
        title=f"usage, estimated at model prices {table.version}",
        title_justify="left",
        header_style="bold",
    )
    grid.add_column("task", style="cyan", no_wrap=True)
    for name in ("runs", "timed calls", "tokens in", "tokens out", "model time"):
        grid.add_column(name, justify="right")
    grid.add_column("mean call", justify="right")
    grid.add_column("p95 call", justify="right")
    grid.add_column("est. USD", justify="right")

    def add(label: str, item: UsageSummary, style: str | None = None) -> None:
        grid.add_row(
            label,
            str(item.runs),
            str(item.model_calls),
            f"{item.tokens_in:,}",
            f"{item.tokens_out:,}",
            seconds(item.model_time_s),
            seconds(item.call_latency_mean_s),
            seconds(item.call_latency_p95_s),
            estimate(item.estimated_cost_usd),
            style=style,
        )

    for task_id, item in summarise_by(runs, table, lambda run: run.task_id).items():
        add(task_id, item)
    grid.add_section()
    add("all tasks", summarise(runs, table), style="bold")
    return grid


def usage_notes(runs: Sequence[Run], table: PriceTable) -> list[str]:
    """What a reader needs so as not to misread the usage numbers, one line each."""
    total = summarise(runs, table)
    notes: list[str] = []
    if total.unpriced_models:
        notes.append(
            "no price for "
            + ", ".join(total.unpriced_models)
            + ", so the estimate is left out rather than read as zero. Add an entry to the "
            "price table, or pass one with --prices."
        )
    if any(run.config.model.startswith(STUB_PREFIX) for run in runs):
        notes.append(
            "scripted policies make no model call: their token counts are a four "
            "characters per token estimate, not a count a provider reported."
        )
    if total.model_calls == 0 and (total.tokens_in or total.tokens_out):
        notes.append(
            "these records were written before model calls were timed, so latency reads n/a."
        )
    return notes


def _by_model_and_task(
    runs: Sequence[Run], table: PriceTable
) -> list[tuple[str, str, UsageSummary]]:
    """One summary per model and task, models in order and tasks in order within each."""
    rows: list[tuple[str, str, UsageSummary]] = []
    for model in sorted({run.config.model for run in runs}):
        selected = [run for run in runs if run.config.model == model]
        for task_id, item in summarise_by(selected, table, lambda run: run.task_id).items():
            rows.append((model, task_id, item))
    return rows


def _markdown_row(cells: Sequence[str]) -> str:
    return "| " + " | ".join(cells) + " |"


def usage_markdown(runs: Sequence[Run], table: PriceTable) -> list[str]:
    """The usage section of the markdown report: per model, then per model and task."""
    lines = [
        "",
        "## Usage and latency",
        "",
        "Tokens are what each provider reported for each call. Latency is per model call, "
        "provider retries included. Recorded cost is what LiteLLM attached at run time; the "
        f"estimate is the recorded tokens at the list prices in model prices `{table.version}`, "
        "without cache or batch discounts. A model the table does not price reads unpriced, "
        "not zero.",
        "",
        "| model | runs | timed calls | tokens in | tokens out | model time | mean call | "
        "p50 call | p95 call | recorded cost | estimated cost |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for model, item in summarise_by(runs, table, lambda run: run.config.model).items():
        lines.append(
            _markdown_row(
                [
                    f"`{model}`",
                    str(item.runs),
                    str(item.model_calls),
                    f"{item.tokens_in:,}",
                    f"{item.tokens_out:,}",
                    seconds(item.model_time_s),
                    seconds(item.call_latency_mean_s),
                    seconds(item.call_latency_p50_s),
                    seconds(item.call_latency_p95_s),
                    f"{item.recorded_cost_usd:.4f}",
                    estimate(item.estimated_cost_usd),
                ]
            )
        )
    lines += [
        "",
        "### Usage by task",
        "",
        "| model | task | runs | timed calls | tokens in | tokens out | model time | p95 call | "
        "estimated cost |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for model, task_id, item in _by_model_and_task(runs, table):
        lines.append(
            _markdown_row(
                [
                    f"`{model}`",
                    task_id,
                    str(item.runs),
                    str(item.model_calls),
                    f"{item.tokens_in:,}",
                    f"{item.tokens_out:,}",
                    seconds(item.model_time_s),
                    seconds(item.call_latency_p95_s),
                    estimate(item.estimated_cost_usd),
                ]
            )
        )
    notes = usage_notes(runs, table)
    if notes:
        lines.append("")
        lines += [f"- {note[0].upper()}{note[1:]}" for note in notes]
    return lines


CSV_COLUMNS = (
    "model_calls",
    "tokens_in",
    "tokens_out",
    "model_time_s",
    "call_latency_p95_s",
    "estimated_cost_usd",
)
"""Usage columns appended to each row of the CSV report, after the existing ones."""


def usage_csv_cells(runs: Sequence[Run], table: PriceTable) -> list[str]:
    """The usage cells of one CSV row, empty where a value was not measured or not priced."""
    item = summarise(runs, table)

    def number(value: float | None, digits: int) -> str:
        return "" if value is None else f"{value:.{digits}f}"

    return [
        str(item.model_calls),
        str(item.tokens_in),
        str(item.tokens_out),
        number(item.model_time_s, 3),
        number(item.call_latency_p95_s, 3),
        number(item.estimated_cost_usd, 6),
    ]


def usage_json(runs: Sequence[Run], table: PriceTable) -> dict[str, Any]:
    """The usage block of the JSON report: the total, per model, and per model and task."""
    by_task: dict[str, dict[str, Any]] = {}
    for model, task_id, item in _by_model_and_task(runs, table):
        by_task.setdefault(model, {})[task_id] = item.model_dump(mode="json")
    return {
        "price_table_version": table.version,
        "total": summarise(runs, table).model_dump(mode="json"),
        "by_model": {
            model: item.model_dump(mode="json")
            for model, item in summarise_by(runs, table, lambda run: run.config.model).items()
        },
        "by_task": by_task,
    }
