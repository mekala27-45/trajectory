"""How usage reads in the terminal and in the report.

The two rules under test: a value that was never measured prints as n/a and a model with
no price prints as unpriced, never as a zero, and no estimate appears without the version
of the table behind it.
"""

from __future__ import annotations

import io
from datetime import date

from rich.console import Console

from trajectory_core.models import Run, Step
from trajectory_core.pricing import ModelPrice, PriceTable
from trajectory_core.testing import make_config, make_run, make_step
from trajectory_runner.usage_report import (
    CSV_COLUMNS,
    run_line,
    step_label,
    usage_csv_cells,
    usage_json,
    usage_markdown,
    usage_notes,
    usage_table,
)

TABLE = PriceTable(
    version="2026-12-07",
    prices=[
        ModelPrice(
            models=["vendor/model"],
            input_usd_per_mtok=2.0,
            output_usd_per_mtok=10.0,
            source="https://example.test/pricing",
            as_of=date(2026, 12, 7),
        )
    ],
)


def call(index: int, tokens_in: int, tokens_out: int, latency_ms: int | None) -> Step:
    step = make_step(index, command="ls", tokens_in=tokens_in, tokens_out=tokens_out)
    return step.model_copy(update={"model_latency_ms": latency_ms})


def run_of(task_id: str, *steps: Step, model: str = "vendor/model") -> Run:
    return make_run(list(steps), task_id=task_id, config=make_config(model=model))


def render(table: object) -> str:
    buffer = io.StringIO()
    Console(file=buffer, width=200, no_color=True).print(table)
    return buffer.getvalue()


def row(text: str, label: str) -> str:
    """The one rendered line that holds a label."""
    (line,) = [line for line in text.splitlines() if label in line]
    return line


class TestStepLabel:
    def test_the_step_that_carries_the_call_shows_it(self):
        assert step_label(call(0, 1_234, 56, 1_500)) == "model 1.50s, 1,234 in / 56 out"

    def test_a_later_tool_of_the_same_reply_shows_nothing(self):
        assert step_label(call(1, 0, 0, None)) == ""

    def test_an_untimed_record_still_shows_its_tokens(self):
        assert step_label(call(0, 10, 2, None)) == "10 in / 2 out"


class TestTerminal:
    def test_the_table_has_a_row_per_task_and_a_total(self):
        runs = [
            run_of("a-task-01", call(0, 1_000, 100, 1_000)),
            run_of("b-task-01", call(0, 2_000, 200, 3_000)),
        ]
        text = render(usage_table(runs, TABLE))
        assert "model prices 2026-12-07" in text
        assert "1,000" in row(text, "a-task-01")
        assert "2,000" in row(text, "b-task-01")
        # 3,000 x 2.00 + 300 x 10.00, per million, is 0.0090, over 4.00s of model time.
        total = row(text, "all tasks")
        assert "3,000" in total
        assert "4.00s" in total
        assert "0.0090" in total

    def test_an_unpriced_model_reads_unpriced_and_says_why(self):
        runs = [run_of("a-task-01", call(0, 1_000, 100, 1_000), model="other/model")]
        assert "unpriced" in render(usage_table(runs, TABLE))
        notes = usage_notes(runs, TABLE)
        assert any("no price for other/model" in note for note in notes)

    def test_old_records_read_not_measured_and_say_why(self):
        runs = [run_of("a-task-01", call(0, 1_000, 100, None))]
        assert "n/a" in row(render(usage_table(runs, TABLE)), "all tasks")
        assert any("before model calls were timed" in note for note in usage_notes(runs, TABLE))

    def test_scripted_policies_are_flagged_as_estimated_tokens(self):
        runs = [run_of("a-task-01", call(0, 10, 2, 0), model="stub:methodical")]
        assert any("four characters per token" in note for note in usage_notes(runs, TABLE))
        assert usage_notes([run_of("a-task-01", call(0, 10, 2, 5))], TABLE) == []

    def test_the_replay_line_names_the_table(self):
        line = run_line(run_of("a-task-01", call(0, 1_000, 100, 1_000)), TABLE)
        assert "1 timed model call(s)" in line
        assert "estimated 0.0030 USD at model prices 2026-12-07" in line


class TestReport:
    RUNS = (
        run_of("a-task-01", call(0, 1_000, 100, 1_000)),
        run_of("a-task-01", call(0, 1_000, 100, 2_000), model="other/model"),
    )

    def test_markdown_has_a_row_per_model_and_per_task(self):
        text = "\n".join(usage_markdown(list(self.RUNS), TABLE))
        assert "## Usage and latency" in text
        assert "model prices `2026-12-07`" in text
        assert "| `vendor/model` | 1 | 1 | 1,000 | 100 | 1.00s |" in text
        by_task = "| `other/model` | a-task-01 | 1 | 1 | 1,000 | 100 | 2.00s | 2.00s | unpriced |"
        assert by_task in text

    def test_json_carries_the_version_and_every_level(self):
        payload = usage_json(list(self.RUNS), TABLE)
        assert payload["price_table_version"] == "2026-12-07"
        assert payload["total"]["estimated_cost_usd"] is None
        assert payload["by_model"]["vendor/model"]["estimated_cost_usd"] == 0.003
        assert payload["by_task"]["other/model"]["a-task-01"]["model_calls"] == 1

    def test_csv_cells_are_empty_where_nothing_was_measured_or_priced(self):
        untimed = run_of("a-task-01", call(0, 1_000, 100, None), model="other/model")
        assert usage_csv_cells([untimed], TABLE) == ["0", "1000", "100", "", "", ""]
        timed = run_of("a-task-01", call(0, 1_000, 100, 1_500))
        cells = usage_csv_cells([timed], TABLE)
        assert dict(zip(CSV_COLUMNS, cells, strict=True)) == {
            "model_calls": "1",
            "tokens_in": "1000",
            "tokens_out": "100",
            "model_time_s": "1.500",
            "call_latency_p95_s": "1.500",
            "estimated_cost_usd": "0.003000",
        }
