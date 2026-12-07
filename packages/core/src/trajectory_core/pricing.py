"""Model prices, and what a model call costs at them.

The run record keeps what a provider reported for each call: input and output tokens, and
the cost LiteLLM attached at the time from its own bundled price map. That recorded cost
moves with the installed LiteLLM version and is zero for any model LiteLLM does not know,
so it cannot be checked against anything in this repository.

The estimate here is the other half. It reads a price table that lives in this repository,
with the source and date of every price, and multiplies it by the recorded tokens. It is a
pure function of a run and a table, like every metric, which is what lets a corrected price
apply to runs recorded last month. It is never written back into a record: a stored
estimate would be a second, stale copy of the table.

A model with no entry is unpriced, and an unpriced call has no estimate rather than an
estimate of zero. Zero is a claim that the call was free, which is true of a scripted
policy or a local server and false of a model nobody priced.
"""

from __future__ import annotations

import tomllib
from datetime import date
from importlib import resources
from pathlib import Path
from typing import Self

from pydantic import ConfigDict, Field, model_validator

from trajectory_core.models import Step, StrictModel

DEFAULT_TABLE = "model_prices.toml"
"""The price table shipped with the package, next to this module."""

PER_MTOK = 1_000_000


class LongContextPrice(StrictModel):
    """The higher rate a provider charges once a single prompt passes a length."""

    above_input_tokens: int = Field(
        gt=0, description="A call whose input tokens exceed this pays the rates below."
    )
    input_usd_per_mtok: float = Field(ge=0.0, description="USD per million input tokens.")
    output_usd_per_mtok: float = Field(ge=0.0, description="USD per million output tokens.")


class ModelPrice(StrictModel):
    """One entry of the price table: a list price and where it came from."""

    models: list[str] = Field(
        min_length=1,
        description=(
            "Model identifiers as they reach --model. A trailing `*` matches every "
            "identifier it is a prefix of."
        ),
    )
    input_usd_per_mtok: float = Field(ge=0.0, description="USD per million uncached input tokens.")
    output_usd_per_mtok: float = Field(ge=0.0, description="USD per million output tokens.")
    long_context: LongContextPrice | None = Field(
        default=None, description="A higher rate for long prompts, when the provider has one."
    )
    source: str = Field(min_length=1, description="Where the price was read.")
    as_of: date = Field(description="The day the price was read from the source.")
    note: str = Field(default="", description="Anything a reader needs to apply the price.")

    def call_cost(self, tokens_in: int, tokens_out: int) -> float:
        """List price of one model call.

        The long context rate is chosen per call, on that call's own input tokens. Pricing a
        run on its total tokens instead would charge every call the higher rate once the
        run as a whole passed the threshold, which no provider does.
        """
        tier = self.long_context
        if tier is not None and tokens_in > tier.above_input_tokens:
            rate_in, rate_out = tier.input_usd_per_mtok, tier.output_usd_per_mtok
        else:
            rate_in, rate_out = self.input_usd_per_mtok, self.output_usd_per_mtok
        return (tokens_in * rate_in + tokens_out * rate_out) / PER_MTOK


class PriceTable(StrictModel):
    """Every price the estimate knows, under one version."""

    model_config = ConfigDict(populate_by_name=True)

    version: str = Field(min_length=1, description="Changes whenever a price changes.")
    prices: list[ModelPrice] = Field(
        default_factory=list, alias="price", description="The entries, in file order."
    )

    @model_validator(mode="after")
    def _each_model_priced_once(self) -> Self:
        """Refuse an identifier listed twice, since only one of its prices could be used."""
        seen: set[str] = set()
        for entry in self.prices:
            for model in entry.models:
                if model in seen:
                    raise ValueError(f"{model!r} is listed more than once in the price table")
                seen.add(model)
        return self

    def lookup(self, model: str) -> ModelPrice | None:
        """The entry that prices a model, or None when nothing does.

        An exact identifier wins over a pattern wherever either appears in the file, so a
        specific price can be added next to a broad free tier pattern without reordering.
        Among patterns, the longest prefix wins.
        """
        best: tuple[int, ModelPrice] | None = None
        for entry in self.prices:
            for pattern in entry.models:
                if pattern == model:
                    return entry
                if pattern.endswith("*") and model.startswith(pattern[:-1]):
                    length = len(pattern) - 1
                    if best is None or length > best[0]:
                        best = (length, entry)
        return best[1] if best is not None else None


def load_price_table(path: Path | None = None) -> PriceTable:
    """Read a price table, the one shipped with the package when no path is given.

    Raises:
        ValueError: When the file is not valid TOML or not a valid table.
    """
    if path is None:
        text = resources.files("trajectory_core").joinpath(DEFAULT_TABLE).read_text("utf-8")
        label = DEFAULT_TABLE
    else:
        text = path.read_text(encoding="utf-8")
        label = str(path)
    try:
        data = tomllib.loads(text)
    except tomllib.TOMLDecodeError as exc:
        raise ValueError(f"{label} is not valid TOML: {exc}") from exc
    return PriceTable.model_validate(data)


def step_cost(step: Step, price: ModelPrice | None) -> float | None:
    """Estimated cost of the model call a step carries, or None when unpriced.

    A step that carries no call, the second tool of a reply that asked for two, has zero
    tokens and so costs zero under any price.
    """
    if price is None:
        return None
    return price.call_cost(step.tokens_in, step.tokens_out)
