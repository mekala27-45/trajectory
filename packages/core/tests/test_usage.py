"""Usage totals over a run, a task and a suite.

The runs here are built by hand with the token counts and latencies a provider would have
reported, so each expected total can be added up from the test itself.
"""

from __future__ import annotations

from datetime import date

import pytest

from trajectory_core.models import Step
from trajectory_core.pricing import ModelPrice, PriceTable
from trajectory_core.testing import finish_step, make_config, make_run, make_step
from trajectory_core.usage import percentile, run_estimated_cost, summarise, summarise_by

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


def priced_run(task_id: str, *steps: Step, model: str = "vendor/model"):
    return make_run(list(steps), task_id=task_id, config=make_config(model=model))


class TestPercentile:
    @pytest.mark.parametrize(
        ("q", "expected"),
        [
            (50, 3.0),  # rank ceil(0.5 x 5) = 3, the third smallest
            (95, 5.0),  # rank ceil(0.95 x 5) = 5, the largest
            (100, 5.0),
        ],
    )
    def test_nearest_rank_returns_an_observed_value(self, q: float, expected: float):
        assert percentile([5.0, 1.0, 4.0, 2.0, 3.0], q) == expected

    def test_an_empty_input_is_an_error_not_a_zero(self):
        with pytest.raises(ValueError, match="no values"):
            percentile([], 50)


class TestSummarise:
    def test_one_run_adds_up_its_calls(self):
        """Two calls: one that asked for two tools, then the finish.

        Tokens: 1,000 + 0 + 2,000 in, 100 + 0 + 50 out.
        Latency: 1.2s and 0.8s, so 2.0s of model time, mean 1.0s.
        Estimate: 3,000 x 2.00 + 150 x 10.00, per million, is 0.0075.
        """
        run = priced_run(
            "demo-task-01",
            call(0, 1_000, 100, 1_200),
            call(1, 0, 0, None),
            call(2, 2_000, 50, 800),
        )
        total = summarise([run], TABLE)
        assert total.model_calls == 2
        assert (total.tokens_in, total.tokens_out) == (3_000, 150)
        assert total.model_time_s == 2.0
        assert total.call_latency_mean_s == 1.0
        assert total.call_latency_p50_s == 0.8
        assert total.call_latency_p95_s == 1.2
        assert total.estimated_cost_usd == pytest.approx(0.0075)
        assert total.price_table_version == "2026-12-07"

    def test_records_from_before_timing_read_as_not_measured(self):
        run = priced_run("demo-task-01", call(0, 1_000, 100, None), finish_step(1))
        total = summarise([run], TABLE)
        assert total.model_calls == 0
        assert total.tokens_in == 1_000
        assert total.model_time_s is None
        assert total.call_latency_p95_s is None

    def test_one_unpriced_run_leaves_the_group_without_an_estimate(self):
        priced = priced_run("demo-task-01", call(0, 1_000, 100, 500))
        unpriced = priced_run("demo-task-01", call(0, 1_000, 100, 500), model="other/model")
        total = summarise([priced, unpriced], TABLE)
        assert total.estimated_cost_usd is None
        assert total.unpriced_models == ["other/model"]
        assert run_estimated_cost(priced, TABLE) == pytest.approx(0.003)
        assert run_estimated_cost(unpriced, TABLE) is None

    def test_recorded_cost_is_kept_apart_from_the_estimate(self):
        step = call(0, 1_000, 100, 500).model_copy(update={"cost_usd": 0.25})
        total = summarise([priced_run("demo-task-01", step)], TABLE)
        assert total.recorded_cost_usd == 0.25
        assert total.estimated_cost_usd == pytest.approx(0.003)

    def test_per_task_groups_add_up_to_the_whole(self):
        runs = [
            priced_run("a-task-01", call(0, 1_000, 10, 100)),
            priced_run("a-task-01", call(0, 3_000, 30, 300)),
            priced_run("b-task-01", call(0, 5_000, 50, 500)),
        ]
        groups = summarise_by(runs, TABLE, lambda run: run.task_id)
        assert list(groups) == ["a-task-01", "b-task-01"]
        assert groups["a-task-01"].runs == 2
        assert groups["a-task-01"].tokens_in == 4_000
        whole = summarise(runs, TABLE)
        assert whole.tokens_in == sum(group.tokens_in for group in groups.values())
        assert whole.model_calls == 3
        assert whole.model_time_s == 0.9
