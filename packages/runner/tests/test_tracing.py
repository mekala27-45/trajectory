"""The spans a suite run produces, captured in memory.

Nothing here leaves the process: spans go to the SDK's in memory exporter, and the OTLP
exporter is only constructed, never asked to export.
"""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from opentelemetry.sdk.trace import ReadableSpan
from opentelemetry.sdk.trace.export import ConsoleSpanExporter
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.trace import SpanKind, StatusCode

from trajectory_core.models import (
    PlaybookStep,
    ReferencePlaybook,
    RunStatus,
    SandboxBackend,
    ToolName,
)
from trajectory_core.testing import make_config, make_step
from trajectory_runner import tracing
from trajectory_runner.execute import ExecutionOptions, plan, run_suite
from trajectory_runner.loader import LoadedTask
from trajectory_runner.providers import ModelReply, ProviderError, ToolCall

FIXED_SOURCE = "def add(a, b):\n    return a + b\n"


@pytest.fixture
def spans() -> Iterator[InMemorySpanExporter]:
    exporter = InMemorySpanExporter()
    tracing.configure(exporter)
    yield exporter
    tracing.shutdown()


def by_start(items: list[ReadableSpan]) -> list[ReadableSpan]:
    return sorted(items, key=lambda span: span.start_time or 0)


def children(of: ReadableSpan, finished: list[ReadableSpan]) -> list[ReadableSpan]:
    parent_id = of.context.span_id
    return by_start([span for span in finished if span.parent and span.parent.span_id == parent_id])


class _Canned:
    """A provider that answers with fixed replies, the way an API returns usage."""

    model = "anthropic/canned-model"

    def __init__(self, replies: list[ModelReply | Exception]) -> None:
        self._replies = list(replies)

    def reply(self, messages, tools):
        del messages, tools
        answer = self._replies.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    def count_tokens(self, messages):
        return 10

    def estimate_cost(self, messages):
        return 0.0

    def context_window(self):
        return 128_000


class TestSuiteTree:
    """The tree a parallel suite run leaves behind, pinned span by span."""

    def test_run_task_and_the_calls_and_steps_inside_each_task(
        self, spans, task_dir, sample_task, allow_local, tmp_path
    ):
        playbook = ReferencePlaybook(
            task_id=sample_task.id,
            steps=[
                PlaybookStep(
                    tool=ToolName.WRITE_FILE,
                    args={"path": "src/app.py", "content": FIXED_SOURCE},
                    note="write the fix",
                ),
                PlaybookStep(tool=ToolName.FINISH, args={"summary": "fixed"}, note="done"),
            ],
        )
        loaded = LoadedTask(task=sample_task, directory=task_dir, playbook=playbook)
        jobs = plan([loaded], model="stub:methodical", seeds=[0, 1], backend=SandboxBackend.LOCAL)
        # Two workers, so the task spans are opened on pool threads, not the caller's.
        result = run_suite(
            jobs, ExecutionOptions(run_dir=tmp_path, allow_local_override=True), parallel=2
        )

        finished = list(spans.get_finished_spans())
        roots = [span for span in finished if span.parent is None]
        assert [span.name for span in roots] == ["run core-12"]
        root = roots[0]
        assert {span.context.trace_id for span in finished} == {root.context.trace_id}
        assert root.attributes is not None
        assert root.attributes["trajectory.jobs"] == 2
        assert root.attributes["trajectory.runs"] == 2

        tasks = children(root, finished)
        assert [span.name for span in tasks] == ["task sample-task-01"] * 2
        run_ids = sorted(
            str(span.attributes["trajectory.run.id"]) for span in tasks if span.attributes
        )
        assert run_ids == sorted(run.id for run in result.runs)

        for task in tasks:
            assert [span.name for span in children(task, finished)] == [
                "chat stub:methodical",
                "execute_tool write_file",
                "chat stub:methodical",
                "execute_tool finish",
            ]
            assert task.attributes is not None
            assert task.attributes["trajectory.run.steps"] == 2

    def test_a_call_span_carries_the_genai_attributes(self, spans):
        provider = tracing.TracedProvider(
            _Canned(
                [
                    ModelReply(
                        thought=None,
                        tool_calls=[ToolCall(id="c1", name="bash", arguments={"command": "ls"})],
                        tokens_in=1_200,
                        tokens_out=80,
                        cost_usd=0.004,
                        finish_reason="tool_calls",
                    )
                ]
            ),
            make_config(model="anthropic/canned-model", temperature=0.7, seed=3),
        )
        provider.reply([], [])
        (span,) = spans.get_finished_spans()
        assert span.name == "chat canned-model"
        assert span.kind is SpanKind.CLIENT
        assert dict(span.attributes or {}) == {
            "gen_ai.operation.name": "chat",
            "gen_ai.provider.name": "anthropic",
            "gen_ai.request.model": "canned-model",
            "trajectory.model": "anthropic/canned-model",
            "gen_ai.request.temperature": 0.7,
            "gen_ai.request.seed": 3,
            "gen_ai.usage.input_tokens": 1_200,
            "gen_ai.usage.output_tokens": 80,
            "gen_ai.response.finish_reasons": ("tool_calls",),
            "trajectory.cost_usd": 0.004,
            "trajectory.tool_calls": 1,
        }

    def test_a_failed_call_is_an_error_span_and_still_raises(self, spans):
        provider = tracing.TracedProvider(
            _Canned([ProviderError("upstream is on fire")]), make_config()
        )
        with pytest.raises(ProviderError):
            provider.reply([], [])
        (span,) = spans.get_finished_spans()
        assert span.status.status_code is StatusCode.ERROR
        assert span.attributes is not None
        assert span.attributes["error.type"] == "ProviderError"
        assert "gen_ai.usage.input_tokens" not in span.attributes


class TestStepSpans:
    def test_a_step_is_written_before_its_span_and_lasts_its_duration(self, spans):
        written: list[int] = []
        sink = tracing.trace_steps(lambda step: written.append(step.index))
        sink(make_step(4, command="pytest -q", exit_code=1, duration_ms=250))

        assert written == [4]
        (span,) = spans.get_finished_spans()
        assert span.name == "execute_tool bash"
        assert span.end_time is not None
        assert span.start_time is not None
        assert span.end_time - span.start_time == 250 * 1_000_000
        assert span.attributes is not None
        assert span.attributes["gen_ai.tool.name"] == "bash"
        assert span.attributes["trajectory.step.exit_code"] == 1
        # A command that exits non-zero ran fine; the agent reading a failure is not one.
        assert span.status.status_code is StatusCode.UNSET

    def test_a_reply_without_a_tool_is_not_called_a_tool_execution(self, spans):
        tracing.trace_steps(None)(
            make_step(0, tool=tracing.NO_TOOL_CALL, exit_code=None, schema_violation=True)
        )
        (span,) = spans.get_finished_spans()
        assert span.name == "step without a tool call"
        assert span.attributes is not None
        assert "gen_ai.operation.name" not in span.attributes

    def test_the_agent_loops_own_no_tool_step_is_recognised(
        self, spans, sample_task, task_dir, allow_local
    ):
        """Ties NO_TOOL_CALL to the name the agent loop really records."""
        from trajectory_runner.agent import MAX_CONSECUTIVE_NO_TOOL, run_agent
        from trajectory_runner.sandbox import LocalSandbox

        provider = _Canned([ModelReply(thought="hmm", tool_calls=[])] * MAX_CONSECUTIVE_NO_TOOL)
        with LocalSandbox(sample_task, task_dir) as sandbox:
            run_agent(
                sample_task,
                provider,
                sandbox,
                max_steps=10,
                timeout_seconds=60,
                command_timeout_seconds=10,
                cap_bytes=4096,
                tools_enabled=list(ToolName),
                on_step=tracing.trace_steps(None),
            )
        names = [span.name for span in spans.get_finished_spans()]
        assert names == ["step without a tool call"] * MAX_CONSECUTIVE_NO_TOOL

    def test_a_harness_error_marks_the_step_span(self, spans):
        tracing.trace_steps(None)(make_step(0, tool="grep_files", error="unknown tool"))
        (span,) = spans.get_finished_spans()
        assert span.status.status_code is StatusCode.ERROR
        assert span.attributes is not None
        assert span.attributes["error.type"] == "tool_error"


class TestOffByDefault:
    def test_without_configure_spans_record_nothing(self):
        tracing.shutdown()
        with tracing.tracer().start_as_current_span("probe") as span:
            assert not span.is_recording()

    def test_a_task_span_for_an_error_run_is_marked_failed(self, spans):
        from trajectory_core.testing import make_run, make_task

        run = make_run([], status=RunStatus.ERROR)
        run.error = "the sandbox would not start"
        with tracing.task_span(make_task(), make_config()) as span:
            tracing.record_run(span, run)
        (finished,) = spans.get_finished_spans()
        assert finished.status.status_code is StatusCode.ERROR
        assert finished.status.description == "the sandbox would not start"


class TestExporters:
    def test_console_writes_to_stderr(self):
        assert isinstance(tracing.build_exporter("console"), ConsoleSpanExporter)

    def test_otlp_reads_the_standard_variables(self, monkeypatch: pytest.MonkeyPatch):
        from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter

        monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://collector.invalid:4318")
        monkeypatch.delenv("OTEL_EXPORTER_OTLP_PROTOCOL", raising=False)
        monkeypatch.delenv("OTEL_EXPORTER_OTLP_TRACES_PROTOCOL", raising=False)
        assert isinstance(tracing.build_exporter("otlp"), OTLPSpanExporter)

    def test_grpc_is_refused_rather_than_ignored(self, monkeypatch: pytest.MonkeyPatch):
        monkeypatch.setenv("OTEL_EXPORTER_OTLP_PROTOCOL", "grpc")
        with pytest.raises(tracing.TracingUnavailableError, match="grpc"):
            tracing.build_exporter("otlp")

    def test_an_unknown_exporter_is_refused(self):
        with pytest.raises(tracing.TracingUnavailableError, match="console, otlp"):
            tracing.build_exporter("zipkin")


@pytest.mark.parametrize(
    ("model", "provider", "requested"),
    [
        ("anthropic/claude-opus-5-5", "anthropic", "claude-opus-5-5"),
        ("gemini/gemini-3.1-pro-preview", "gcp.gemini", "gemini-3.1-pro-preview"),
        ("bedrock/anthropic.claude-opus-5-5", "aws.bedrock", "anthropic.claude-opus-5-5"),
        (
            "nvidia_nim/nvidia/nemotron-3-ultra-550b-a55b",
            "nvidia_nim",
            "nvidia/nemotron-3-ultra-550b-a55b",
        ),
        ("stub:methodical", "trajectory.stub", "stub:methodical"),
        ("gpt-6-luna", "unknown", "gpt-6-luna"),
    ],
)
def test_provider_and_model_names_follow_the_conventions(model: str, provider: str, requested: str):
    assert tracing.provider_name(model) == provider
    assert tracing.request_model(model) == requested
