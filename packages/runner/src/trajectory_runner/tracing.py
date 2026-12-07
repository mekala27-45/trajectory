"""OpenTelemetry spans for a suite run, each task, each agent step and each model call.

Off unless asked for. The runner depends on the OpenTelemetry API alone, and the API's
tracer is a no-op until an SDK is installed and configured, so a run without `--trace`
creates spans that record nothing and export nothing. `trajectory run --trace`, or
`TRAJECTORY_TRACING=1`, calls `configure`, which needs the SDK from the `tracing` extra.
A program that embeds the runner and has configured OpenTelemetry itself gets the spans in
its own pipeline without calling `configure` at all.

The tree, for one suite run:

    run <suite>                          trajectory.*
      task <task id>                     one per run record, trajectory.*
        chat <model>                     one per model call, GenAI inference span
        execute_tool <tool>              one per step, GenAI tool span
        ...

Model call spans follow the OpenTelemetry GenAI semantic conventions: `gen_ai.operation.name`
`chat`, `gen_ai.provider.name`, `gen_ai.request.model`, `gen_ai.request.temperature`,
`gen_ai.request.seed`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`,
`gen_ai.response.finish_reasons` and `error.type`. Token totals on the run and task spans are
under `trajectory.usage.*` on purpose: a backend that sums `gen_ai.usage.*` across a trace
would count every token twice if the parents carried it too.

Step spans are built from the step record at the moment it is flushed, using the duration
the record holds, so a trace and a run record cannot disagree about a step.
"""

from __future__ import annotations

import functools
import os
import sys
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from typing import TYPE_CHECKING

from opentelemetry import context as otel_context
from opentelemetry import trace
from opentelemetry.trace import Span, SpanKind, Status, StatusCode, Tracer

from trajectory_core.models import HARNESS_VERSION, Run, RunConfig, RunStatus, Step, Task
from trajectory_runner.providers import STUB_PREFIX, ChatMessage, ModelReply, Provider, ToolSpec

if TYPE_CHECKING:
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import SpanExporter

TRACING_ENV = "TRAJECTORY_TRACING"
"""Set to 1 to turn tracing on for `trajectory run` without the flag."""

EXPORTERS = ("console", "otlp")

SCOPE = "trajectory_runner"

NO_TOOL_CALL = "(no tool call)"
"""The tool name the agent loop records for a reply that asked for no tool."""

# LiteLLM provider prefixes whose OpenTelemetry name differs from the prefix, or is one of
# the conventions' well known values. Any other prefix is used as it is.
_PROVIDER_NAMES = {
    "anthropic": "anthropic",
    "openai": "openai",
    "azure": "azure.ai.openai",
    "azure_ai": "azure.ai.inference",
    "bedrock": "aws.bedrock",
    "gemini": "gcp.gemini",
    "vertex_ai": "gcp.vertex_ai",
    "mistral": "mistral_ai",
    "groq": "groq",
    "deepseek": "deepseek",
    "xai": "x_ai",
    "cohere": "cohere",
    "perplexity": "perplexity",
    "watsonx": "ibm.watsonx.ai",
}

_provider: TracerProvider | None = None


class TracingUnavailableError(RuntimeError):
    """Tracing was asked for and cannot be set up as asked."""


# ------------------------------------------------------------------ configuration


def build_exporter(name: str) -> SpanExporter:
    """The exporter a name selects: `console` writes to stderr, `otlp` sends over HTTP.

    The OTLP exporter reads its endpoint, headers, timeout and compression from the
    standard `OTEL_EXPORTER_OTLP_*` variables. Only http/protobuf ships with the harness,
    so a protocol variable asking for gRPC is refused here rather than ignored.

    Raises:
        TracingUnavailableError: For an unknown name, a gRPC protocol, or a missing SDK.
    """
    try:
        from opentelemetry.sdk.trace.export import ConsoleSpanExporter
    except ImportError as exc:  # pragma: no cover  the extra is installed wherever tests run
        raise TracingUnavailableError(_MISSING_SDK) from exc

    if name == "console":
        # stderr, so spans never interleave with the run table or a report piped from stdout.
        return ConsoleSpanExporter(out=sys.stderr)
    if name == "otlp":
        protocol = (
            os.environ.get("OTEL_EXPORTER_OTLP_TRACES_PROTOCOL")
            or os.environ.get("OTEL_EXPORTER_OTLP_PROTOCOL")
            or "http/protobuf"
        )
        if protocol != "http/protobuf":
            raise TracingUnavailableError(
                f"OTLP over {protocol} is not supported: the harness ships the http/protobuf "
                "exporter. Set OTEL_EXPORTER_OTLP_PROTOCOL to http/protobuf, or unset it."
            )
        from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter

        return OTLPSpanExporter()
    raise TracingUnavailableError(
        f"unknown trace exporter {name!r}. Use one of: {', '.join(EXPORTERS)}."
    )


_MISSING_SDK = (
    "tracing needs the OpenTelemetry SDK, which comes with the runner's `tracing` extra "
    "(trajectory-eval[tracing]). A clone synced with --all-extras already has it."
)


def configure(exporter: str | SpanExporter = "console") -> TracerProvider:
    """Start recording spans in this process and export them.

    Spans go to a provider kept by this module rather than the global one, so the harness
    never replaces a provider that a program embedding it has set. Call `shutdown` once
    the work is done; it flushes anything still queued.

    Args:
        exporter: `console`, `otlp`, or an exporter instance, which is how the tests
            capture spans in memory.

    Raises:
        TracingUnavailableError: When the SDK is missing or the exporter is refused.
    """
    global _provider
    try:
        from opentelemetry.sdk.resources import Resource
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import BatchSpanProcessor, SimpleSpanProcessor
    except ImportError as exc:  # pragma: no cover  the extra is installed wherever tests run
        raise TracingUnavailableError(_MISSING_SDK) from exc

    chosen = build_exporter(exporter) if isinstance(exporter, str) else exporter
    # Batching is for the network. A console or an in memory exporter is cheap enough to
    # call on every span end, which also makes their output immediate.
    processor = BatchSpanProcessor(chosen) if exporter == "otlp" else SimpleSpanProcessor(chosen)

    resource = Resource.create({"service.version": HARNESS_VERSION})
    if str(resource.attributes.get("service.name", "")).startswith("unknown_service"):
        resource = resource.merge(Resource({"service.name": "trajectory"}))

    shutdown()
    provider = TracerProvider(resource=resource)
    provider.add_span_processor(processor)
    _provider = provider
    return provider


def shutdown() -> None:
    """Flush and stop the provider `configure` started. Does nothing when there is none."""
    global _provider
    if _provider is not None:
        _provider.shutdown()
        _provider = None


def tracer() -> Tracer:
    """The tracer every span here comes from: ours when configured, else the global one."""
    if _provider is not None:
        return _provider.get_tracer(SCOPE, HARNESS_VERSION)
    return trace.get_tracer(SCOPE, HARNESS_VERSION)


def carry_context[**P, R](fn: Callable[P, R]) -> Callable[P, R]:
    """Run `fn` under the context that is current now, from whichever thread calls it.

    A thread pool does not inherit the submitting thread's context, so without this every
    task span of a parallel suite would start a trace of its own instead of sitting under
    the run span.
    """
    captured = otel_context.get_current()

    @functools.wraps(fn)
    def wrapped(*args: P.args, **kwargs: P.kwargs) -> R:
        token = otel_context.attach(captured)
        try:
            return fn(*args, **kwargs)
        finally:
            otel_context.detach(token)

    return wrapped


# --------------------------------------------------------------------------- spans


def provider_name(model: str) -> str:
    """The `gen_ai.provider.name` for a model identifier, from its LiteLLM prefix."""
    if model.startswith(STUB_PREFIX):
        return "trajectory.stub"
    prefix, separator, _ = model.partition("/")
    if not separator:
        # LiteLLM infers the provider of a bare identifier; the harness cannot see which.
        return "unknown"
    return _PROVIDER_NAMES.get(prefix, prefix)


def request_model(model: str) -> str:
    """The `gen_ai.request.model` for a model identifier: the name the provider is sent.

    LiteLLM routes on a provider prefix and sends the provider the rest, so
    `anthropic/claude-opus-5-5` asks Anthropic for `claude-opus-5-5`. The prefix is already
    in `gen_ai.provider.name`, and a backend that prices spans by model name matches the
    bare name. The full identifier stays on the span as `trajectory.model`.
    """
    if model.startswith(STUB_PREFIX):
        return model
    _, separator, rest = model.partition("/")
    return rest if separator else model


@contextmanager
def suite_span(*, suite: str, models: Sequence[str], jobs: int, parallel: int) -> Iterator[Span]:
    """The root span of one suite run."""
    attributes: dict[str, str | int | Sequence[str]] = {
        "trajectory.suite": suite,
        "trajectory.models": sorted(set(models)),
        "trajectory.jobs": jobs,
        "trajectory.parallel": parallel,
        "trajectory.harness_version": HARNESS_VERSION,
    }
    with tracer().start_as_current_span(f"run {suite}", attributes=attributes) as span:
        yield span


def record_suite(span: Span, runs: Sequence[Run], skipped: int) -> None:
    """What the suite produced, set on its span once it is over."""
    span.set_attributes(
        {
            "trajectory.runs": len(runs),
            "trajectory.solved": sum(1 for run in runs if run.solved),
            "trajectory.skipped": skipped,
            **_usage(runs),
        }
    )


@contextmanager
def task_span(task: Task, config: RunConfig) -> Iterator[Span]:
    """The span of one run record: sandbox, agent, verification and scoring."""
    attributes: dict[str, str | int] = {
        "trajectory.task.id": task.id,
        "trajectory.suite": task.suite,
        "trajectory.model": config.model,
        "trajectory.seed": config.seed,
        "trajectory.sandbox.backend": config.sandbox_backend.value,
    }
    with tracer().start_as_current_span(f"task {task.id}", attributes=attributes) as span:
        yield span


def record_run(span: Span, run: Run) -> None:
    """The run record's outcome, set on its task span once it is sealed.

    An unsolved run is a measurement, not an error, so only a run that ended in a harness
    or provider error marks its span as failed.
    """
    attributes: dict[str, str | int | float | bool] = {
        "trajectory.run.id": run.id,
        "trajectory.run.status": run.status.value,
        "trajectory.run.solved": run.solved,
        "trajectory.run.steps": len(run.steps),
        **_usage([run]),
    }
    if run.verification is not None:
        attributes["trajectory.tests.passed"] = run.verification.tests_passed
        attributes["trajectory.tests.total"] = run.verification.tests_total
    span.set_attributes(attributes)
    if run.status is RunStatus.ERROR:
        span.set_status(Status(StatusCode.ERROR, (run.error or "run ended in error")[:300]))


def _usage(runs: Sequence[Run]) -> dict[str, int | float]:
    return {
        "trajectory.usage.input_tokens": sum(s.tokens_in for r in runs for s in r.steps),
        "trajectory.usage.output_tokens": sum(s.tokens_out for r in runs for s in r.steps),
        "trajectory.usage.cost_usd": round(sum(r.total_cost_usd for r in runs), 6),
    }


class TracedProvider:
    """A provider whose every reply is a GenAI inference span around the real call.

    The span measures the call as the agent loop sees it, retries and backoff inside the
    provider included. A provider failure ends the span with `error.type` set to the
    exception's class and is raised on unchanged, so the loop records it as before.
    """

    def __init__(self, inner: Provider, config: RunConfig) -> None:
        """Wrap a provider, with the request settings the run was configured with."""
        self.inner = inner
        self.model = inner.model
        self._request: dict[str, str | int | float] = {
            "gen_ai.operation.name": "chat",
            "gen_ai.provider.name": provider_name(inner.model),
            "gen_ai.request.model": request_model(inner.model),
            "gen_ai.request.temperature": config.temperature,
            "gen_ai.request.seed": config.seed,
            "trajectory.model": inner.model,
        }

    def reply(self, messages: Sequence[ChatMessage], tools: Sequence[ToolSpec]) -> ModelReply:
        """Call the wrapped provider inside a `chat <model>` client span."""
        with tracer().start_as_current_span(
            f"chat {request_model(self.model)}", kind=SpanKind.CLIENT, attributes=self._request
        ) as span:
            try:
                reply = self.inner.reply(messages, tools)
            except Exception as exc:
                span.set_attribute("error.type", type(exc).__qualname__)
                raise
            span.set_attributes(
                {
                    "gen_ai.usage.input_tokens": reply.tokens_in,
                    "gen_ai.usage.output_tokens": reply.tokens_out,
                    "trajectory.cost_usd": reply.cost_usd,
                    "trajectory.tool_calls": len(reply.tool_calls),
                }
            )
            if reply.finish_reason:
                span.set_attribute("gen_ai.response.finish_reasons", [reply.finish_reason])
            if self.model.startswith(STUB_PREFIX):
                # A scripted policy's counts are a character estimate, not provider usage.
                span.set_attribute("trajectory.tokens_estimated", True)
            return reply

    def count_tokens(self, messages: Sequence[ChatMessage]) -> int:
        """Delegate to the wrapped provider."""
        return self.inner.count_tokens(messages)

    def estimate_cost(self, messages: Sequence[ChatMessage]) -> float:
        """Delegate to the wrapped provider."""
        return self.inner.estimate_cost(messages)

    def context_window(self) -> int:
        """Delegate to the wrapped provider."""
        return self.inner.context_window()


def trace_steps(sink: Callable[[Step], None] | None) -> Callable[[Step], None]:
    """A step sink that writes the step as before, then records it as a span.

    The step is written first, so tracing can never cost a step its place on disk. The
    span ends now and starts `duration_ms` earlier, which is when the tool call began: the
    sink is called the moment the step completes.
    """

    def record(step: Step) -> None:
        if sink is not None:
            sink(step)
        end = time.time_ns()
        attributes: dict[str, str | int | bool] = {
            "trajectory.step.index": step.index,
            "trajectory.step.schema_violation": step.schema_violation,
            "trajectory.step.truncated": step.truncated,
        }
        if step.exit_code is not None:
            attributes["trajectory.step.exit_code"] = step.exit_code
        if step.tool_name == NO_TOOL_CALL:
            name = "step without a tool call"
        else:
            name = f"execute_tool {step.tool_name}"
            attributes.update(
                {
                    "gen_ai.operation.name": "execute_tool",
                    "gen_ai.tool.name": step.tool_name,
                    "gen_ai.tool.type": "function",
                }
            )
        span = tracer().start_span(
            name, start_time=end - step.duration_ms * 1_000_000, attributes=attributes
        )
        if step.error:
            span.set_attribute("error.type", "tool_error")
            span.set_status(Status(StatusCode.ERROR, step.error[:300]))
        span.end(end_time=end)

    return record
