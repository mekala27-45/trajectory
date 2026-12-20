"""Optional Inspect AI producer check. See docs/interop.md for the pinned revision."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory

from inspect_ai.event import ModelEvent, SpanBeginEvent, SpanEndEvent
from inspect_ai.log import (
    EvalConfig,
    EvalDataset,
    EvalLog,
    EvalSample,
    EvalSpec,
    write_atif,
    write_eval_log,
)
from inspect_ai.model import (
    ChatMessageAssistant,
    ChatMessageUser,
    GenerateConfig,
    ModelOutput,
    ModelUsage,
)

from trajectory_core.atif import atif_to_run
from trajectory_core.atif_report import agent_report
from trajectory_core.models import FailureModeId
from trajectory_core.testing import make_task


def turn(prompt: str, reply: str, span: str | None = None) -> ModelEvent:
    output = ModelOutput.from_message(ChatMessageAssistant(content=reply))
    # Synthetic per-turn prices, with different rates for parent and child.
    output.usage = ModelUsage(
        input_tokens=12, output_tokens=4, total_tokens=16, total_cost=0.04 if span else 0.01
    )
    return ModelEvent(
        model="mockllm/model",
        input=[ChatMessageUser(content=prompt)],
        tools=[],
        tool_choice="auto",
        config=GenerateConfig(),
        output=output,
        span_id=span,
    )


def export(directory: Path, *, close: bool) -> dict:
    prompt = "Check the failing tests."
    events = [
        turn(prompt, "I'll ask a second agent."),
        SpanBeginEvent(id="review", name="review", type="agent", span_id="review"),
        turn("Review the failure.", "One test still fails.", "review"),
        SpanEndEvent(id="review", span_id="review"),
    ]
    if close:
        events.append(turn(prompt, "All done."))
    sample = EvalSample(
        id=1, uuid="pilot", epoch=1, input=prompt, target="One test fails.", events=events
    )
    log = EvalLog(
        eval=EvalSpec(
            created="2026-01-01T00:00:00+00:00",
            task="handoff",
            dataset=EvalDataset(),
            model="mockllm/model",
            config=EvalConfig(),
        ),
        status="success",
        samples=[sample],
    )
    path = str(directory / "pilot.eval")
    write_eval_log(log, path)
    [output] = write_atif(path, str(directory / "out"))
    return json.loads(Path(output).read_text(encoding="utf-8"))


def main() -> None:
    for close in (False, True):
        with TemporaryDirectory() as directory:
            doc = export(Path(directory), close=close)
        agent_steps = [step for step in doc["steps"] if step["source"] == "agent"]
        dispatch = agent_steps[-2 if close else -1]
        assert doc["schema_version"] == "ATIF-v1.8"
        assert dispatch["message"] == ""
        assert dispatch["llm_call_count"] == 0
        assert dispatch["observation"]["results"][0]["subagent_trajectory_ref"]
        report = agent_report(doc)
        [child] = report["children"]
        assert report["ending"] == ("text" if close else "handoff")
        assert report["reported_cost_usd"] == (0.02 if close else 0.01)
        assert report["missing_cost_steps"] == []
        assert child["trajectory_id"] == "review"
        assert child["reported_cost_usd"] == 0.04
        assert report["handoffs"] == [
            {"step_id": dispatch["step_id"], "trajectory_id": "review", "status": "embedded"}
        ]
        run = atif_to_run(doc, make_task(), reward=0.0)
        actions = [step.tool_name for step in run.steps]
        premature = any(hit.id == FailureModeId.PREMATURE_SUCCESS for hit in run.failure_modes)
        print(f"closing_text={close} actions={actions} F03={premature}")
        assert actions == (["finish"] if close else [])
        assert premature == close
        if close:
            assert run.steps[-1].tool_args == {"summary": "All done."}


if __name__ == "__main__":
    main()
