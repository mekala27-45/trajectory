"""A delegated trace can carry evidence that is absent from the parent score."""

import pytest

from trajectory_core.atif import AtifError
from trajectory_core.atif_report import agent_report


def trace(name, *steps, children=()):
    return {
        "schema_version": "ATIF-v1.8",
        "trajectory_id": name,
        "session_id": "shared",
        "agent": {"name": name, "version": "1"},
        "steps": [
            {"source": "agent", "step_id": i, "message": "", **step}
            for i, step in enumerate(steps, 1)
        ],
        "subagent_trajectories": list(children),
    }


def dispatch(*refs):
    return {"llm_call_count": 0, "observation": {"results": [{"subagent_trajectory_ref": refs}]}}


def test_repeated_handoffs_keep_one_child_and_separate_its_errors_and_cost():
    child = trace(
        "review",
        {"extra": {"exit_code": 1}, "metrics": {"cost_usd": 0.04}},
        {"message": "Still failing."},
    )
    ref = {"trajectory_id": "review"}
    parent = trace(
        "main",
        {"message": "Checking", "metrics": {"cost_usd": 0.01}},
        dispatch(ref),
        dispatch(ref),
        children=[child],
    )
    report = agent_report(parent)
    assert report["ending"] == "handoff"
    assert report["error_steps"] == []
    assert report["reported_cost_usd"] == 0.01
    assert report["missing_cost_steps"] == []
    assert report["handoffs"] == [
        {"step_id": i, "trajectory_id": "review", "status": "embedded"} for i in (2, 3)
    ]
    [review] = report["children"]
    assert review["ending"] == "text"
    assert review["error_steps"] == [1]
    assert review["reported_cost_usd"] == 0.04
    assert review["missing_cost_steps"] == [2]


def test_references_resolve_within_the_parent_and_never_follow_paths():
    leaf = trace("worker", {"metrics": {"cost_usd": 0.0}})
    branch = trace("review", dispatch({"trajectory_id": "worker"}), children=[leaf])
    parent = trace(
        "main",
        dispatch(
            {"trajectory_id": "worker", "session_id": "shared"},
            {"trajectory_path": "https://example.invalid/trace.json"},
        ),
        children=[branch],
    )
    report = agent_report(parent)
    assert [link["status"] for link in report["handoffs"]] == ["missing", "external"]
    [review] = report["children"]
    assert review["handoffs"][0]["status"] == "embedded"
    assert review["children"][0]["reported_cost_usd"] == 0
    assert report["reported_cost_usd"] is None


def test_parallel_tools_do_not_multiply_cost_or_leak_arguments():
    calls = [
        {"tool_call_id": name, "function_name": name, "arguments": {"path": "private"}}
        for name in ("read", "bash")
    ]
    doc = trace("main", {"tool_calls": calls, "metrics": {"cost_usd": 0.25}})
    doc["extra"] = {"error": "private exception"}
    doc["final_metrics"] = {"total_cost_usd": 0.25}
    report = agent_report(doc)
    assert report["ending"] == "tool_calls"
    assert report["reported_cost_usd"] == 0.25
    assert report["reported_error"] is True
    assert "private" not in str(report)


@pytest.mark.parametrize("value", [True, -1, "0.20", float("inf"), float("nan")])
def test_bad_cost_is_not_zero(value):
    with pytest.raises(AtifError, match="cost_usd"):
        agent_report(trace("main", {"metrics": {"cost_usd": value}}))


def test_ambiguous_child_ids_are_rejected():
    child = trace("worker", {})
    with pytest.raises(AtifError, match="duplicate"):
        agent_report(trace("main", {}, children=[child, child]))
    del child["trajectory_id"]
    with pytest.raises(AtifError, match="trajectory_id"):
        agent_report(trace("main", {}, children=[child]))


def test_child_id_can_repeat_under_different_parents():
    leaf = trace("review", {"extra": {"error": "command failed"}})
    parent = trace("review", dispatch({"trajectory_id": "review"}), children=[leaf])
    report = agent_report(parent)
    assert report["children"][0]["error_steps"] == [1]
    assert report["error_steps"] == []
    assert report["handoffs"][0]["status"] == "embedded"


def test_deterministic_dispatch_cannot_claim_a_model_price():
    with pytest.raises(AtifError, match="cost_usd"):
        agent_report(trace("main", {"llm_call_count": 0, "metrics": {"cost_usd": 0.5}}))
