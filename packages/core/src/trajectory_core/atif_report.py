"""Inspect embedded ATIF trajectories without assigning a task or a reward."""

from __future__ import annotations

import math
from typing import Any

from trajectory_core.atif import AtifError, _text, validate


def agent_report(doc: dict[str, Any]) -> dict[str, Any]:
    """Summarize each embedded agent once, keeping costs local to its own steps.

    A session can contain several agents and several dispatches to one child.
    Resolve references by trajectory ID among siblings, never by session or path.
    """
    try:
        return _report(doc)
    except (AttributeError, TypeError) as exc:
        raise AtifError("invalid ATIF step or reference structure") from exc
    except OverflowError as exc:
        raise AtifError("cost_usd exceeds the supported range") from exc


def _ending(step: dict[str, Any], delegated: bool) -> str:
    calls = step.get("tool_calls") or []
    if any(call.get("function_name") == "finish" for call in calls):
        return "finish"
    if calls:
        return "tool_calls"
    if delegated:
        return "handoff"
    return "text" if _text(step["message"]).strip() else "empty"


def _handoffs(step: dict[str, Any], child_ids: set[str]) -> list[dict[str, Any]]:
    links = []
    for result in (step.get("observation") or {}).get("results", []):
        for ref in result.get("subagent_trajectory_ref") or []:
            target = ref.get("trajectory_id")
            if target is not None and not isinstance(target, str):
                raise AtifError("invalid handoff trajectory_id")
            if target in child_ids:
                status = "embedded"
            elif ref.get("trajectory_path"):
                status = "external"
            else:
                status = "missing"
            links.append({"step_id": step["step_id"], "trajectory_id": target, "status": status})
    return links


def _report(doc: dict[str, Any]) -> dict[str, Any]:
    validate(doc)
    if not isinstance(doc["agent"]["name"], str):
        raise AtifError("invalid agent name")
    if doc.get("trajectory_id") is not None and not isinstance(doc["trajectory_id"], str):
        raise AtifError("invalid trajectory_id")
    children: dict[str, dict[str, Any]] = {}
    embedded = doc.get("subagent_trajectories")
    if embedded is not None and not isinstance(embedded, list):
        raise AtifError("subagent_trajectories must be an array")
    for child in embedded or []:
        key = child.get("trajectory_id") if isinstance(child, dict) else None
        if not isinstance(key, str) or not key.strip():
            raise AtifError("each embedded agent needs a trajectory_id")
        if key in children:
            raise AtifError(f"duplicate sibling trajectory_id: {key}")
        children[key] = child

    child_ids = set(children)
    costs: list[float] = []
    missing = []
    errors = []
    handoffs = []
    ending = "no_agent_turn"
    for step in doc["steps"]:
        step_id = step["step_id"]
        links = _handoffs(step, child_ids)
        handoffs.extend(links)
        if step["source"] != "agent":
            continue
        ending = _ending(step, bool(links))
        extra = step.get("extra") or {}
        if extra.get("error") or extra.get("exit_code") not in (None, 0):
            errors.append(step_id)

        # A deterministic dispatch represents no inference. The child's usage
        # belongs to its own trajectory, even when several steps refer to it.
        count = step.get("llm_call_count")
        if count is not None and (type(count) is not int or count < 0):
            raise AtifError(f"invalid llm_call_count at step {step_id}")
        price = (step.get("metrics") or {}).get("cost_usd")
        if price is None:
            if count != 0:
                missing.append(step_id)
        elif count == 0 or type(price) not in (int, float) or not math.isfinite(price) or price < 0:
            raise AtifError(f"invalid cost_usd at step {step_id}")
        else:
            costs.append(price)

    return {
        "trajectory_id": doc.get("trajectory_id"),
        "agent": doc["agent"]["name"],
        "ending": ending,
        "reported_error": bool((doc.get("extra") or {}).get("error")),
        "error_steps": errors,
        "reported_cost_usd": math.fsum(costs) if costs else None,
        "missing_cost_steps": missing,
        "handoffs": handoffs,
        "children": [_report(child) for child in children.values()],
    }
