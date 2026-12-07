"""The price table and what one call costs under it.

Every expected cost below is worked out in the docstring or the comment beside it, so a
reader can check the arithmetic without running anything.
"""

from __future__ import annotations

from datetime import date
from pathlib import Path

import pytest

from trajectory_core.pricing import (
    LongContextPrice,
    ModelPrice,
    PriceTable,
    load_price_table,
    step_cost,
)
from trajectory_core.testing import make_step


def price(*models: str, **overrides: object) -> ModelPrice:
    fields: dict[str, object] = {
        "models": list(models),
        "input_usd_per_mtok": 2.0,
        "output_usd_per_mtok": 10.0,
        "source": "https://example.test/pricing",
        "as_of": date(2026, 12, 7),
    }
    fields.update(overrides)
    return ModelPrice.model_validate(fields)


@pytest.fixture(scope="module")
def table() -> PriceTable:
    return load_price_table()


class TestShippedTable:
    """The table in the package is data people will trust, so its shape is pinned."""

    def test_it_loads(self, table: PriceTable):
        assert table.prices

    def test_every_price_names_a_source_and_a_date(self, table: PriceTable):
        for entry in table.prices:
            assert entry.source.strip(), entry.models
            assert entry.as_of <= date.fromisoformat(table.version), entry.models

    def test_the_version_moves_with_the_newest_price(self, table: PriceTable):
        """A changed price with an unchanged version would print a stale label."""
        assert table.version == max(entry.as_of for entry in table.prices).isoformat()

    def test_a_charged_price_cites_a_web_page(self, table: PriceTable):
        """Only a free entry may cite something other than the provider's own page."""
        for entry in table.prices:
            if entry.input_usd_per_mtok or entry.output_usd_per_mtok:
                assert entry.source.startswith("https://"), entry.models

    def test_scripted_policies_are_free_and_unknown_models_are_not_priced(self, table: PriceTable):
        stub = table.lookup("stub:methodical")
        assert stub is not None
        assert stub.call_cost(1_000_000, 1_000_000) == 0.0
        assert table.lookup("someone/unreleased-model") is None


class TestCallCost:
    def test_input_and_output_are_priced_separately(self):
        # 1,000 in at 2.00 per million is 0.002, 500 out at 10.00 per million is 0.005.
        assert price("m").call_cost(1_000, 500) == pytest.approx(0.007)

    @pytest.mark.parametrize(
        ("tokens_in", "expected"),
        [
            # At the threshold: 100,000 x 0.10 + 1,000 x 0.50, per million, is 0.0105.
            (100_000, 0.0105),
            # One past it, every token of the call moves to the higher rate:
            # 100,001 x 0.50 + 1,000 x 2.50, per million, is 0.0525005.
            (100_001, 0.0525005),
        ],
    )
    def test_the_long_context_rate_applies_above_the_threshold(
        self, tokens_in: int, expected: float
    ):
        tiered = price(
            "m",
            input_usd_per_mtok=0.10,
            output_usd_per_mtok=0.50,
            long_context=LongContextPrice(
                above_input_tokens=100_000, input_usd_per_mtok=0.50, output_usd_per_mtok=2.50
            ),
        )
        assert tiered.call_cost(tokens_in, 1_000) == pytest.approx(expected)

    def test_a_step_with_no_price_has_no_cost_rather_than_zero(self):
        step = make_step(0, tokens_in=1_000, tokens_out=500)
        assert step_cost(step, None) is None
        assert step_cost(step, price("m")) == pytest.approx(0.007)


class TestLookup:
    def test_an_exact_identifier_beats_a_pattern_listed_before_it(self):
        table = PriceTable(
            version="2026-12-07",
            prices=[
                price("vendor/*", input_usd_per_mtok=0.0, output_usd_per_mtok=0.0),
                price("vendor/big", input_usd_per_mtok=5.0),
            ],
        )
        found = table.lookup("vendor/big")
        assert found is not None
        assert found.input_usd_per_mtok == 5.0

    def test_the_longest_pattern_wins(self):
        table = PriceTable(
            version="2026-12-07",
            prices=[price("vendor/*"), price("vendor/family-*", input_usd_per_mtok=7.0)],
        )
        found = table.lookup("vendor/family-large")
        assert found is not None
        assert found.input_usd_per_mtok == 7.0

    def test_a_pattern_does_not_match_a_different_provider(self):
        table = PriceTable(version="2026-12-07", prices=[price("ollama/*")])
        assert table.lookup("ollama_chat/qwen") is None

    def test_an_identifier_listed_twice_is_refused(self):
        with pytest.raises(ValueError, match="listed more than once"):
            PriceTable(version="2026-12-07", prices=[price("m"), price("n", "m")])


class TestLoading:
    def test_a_table_is_read_from_a_path(self, tmp_path: Path):
        path = tmp_path / "prices.toml"
        path.write_text(
            'version = "2026-01-02"\n'
            "[[price]]\n"
            'models = ["local/model"]\n'
            "input_usd_per_mtok = 1.5\n"
            "output_usd_per_mtok = 3.0\n"
            'source = "https://example.test"\n'
            "as_of = 2026-01-02\n",
            encoding="utf-8",
        )
        table = load_price_table(path)
        assert table.version == "2026-01-02"
        assert table.lookup("local/model") is not None

    def test_broken_toml_names_the_file(self, tmp_path: Path):
        path = tmp_path / "prices.toml"
        path.write_text("version = \n", encoding="utf-8")
        with pytest.raises(ValueError, match=r"prices\.toml is not valid TOML"):
            load_price_table(path)

    def test_an_entry_without_a_source_is_refused(self, tmp_path: Path):
        path = tmp_path / "prices.toml"
        path.write_text(
            'version = "2026-01-02"\n'
            "[[price]]\n"
            'models = ["m"]\n'
            "input_usd_per_mtok = 1.0\n"
            "output_usd_per_mtok = 1.0\n"
            "as_of = 2026-01-02\n",
            encoding="utf-8",
        )
        with pytest.raises(ValueError, match="source"):
            load_price_table(path)
