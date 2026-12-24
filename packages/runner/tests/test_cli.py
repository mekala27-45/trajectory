"""The CLI is the surface people touch, so its contracts get tested.

What matters here is not the cosmetics: it is that exit codes are right, that the
unisolated backend cannot be selected by accident, and that the commands compose.
"""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path

import pytest
from typer.testing import CliRunner

from trajectory_core.models import Run, SandboxBackend
from trajectory_runner import cli

runner = CliRunner()
REPO = Path(__file__).resolve().parents[3]

# CSI sequences, which is all Rich emits for styling.
_ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


@dataclass(frozen=True)
class Invocation:
    """A CLI result whose `output` is plain text, with `raw` kept for the one test on it."""

    exit_code: int
    output: str
    raw: str


def invoke(*args: str, env: dict[str, str] | None = None) -> Invocation:
    """Run the CLI and return its output with styling removed.

    Stripping is not cosmetic, it is what makes these assertions mean what they say.
    `NO_COLOR` in the invocation environment does not help: `cli.console` is a module
    level `Console` built when this file imports the app, long before any per call
    environment applies, so whatever the process started with has already decided.

    Four tests here asserted on plain substrings and passed on a developer machine and
    failed in CI, because the workflow sets `FORCE_COLOR=1` for readable logs and Rich
    then highlights numbers. `0 error(s)` arrives as
    `\x1b[1;36m0\x1b[0m\x1b[1m error(s)`, and `py-failing-suite-01` arrives as
    `py-failing-suite-\x1b[1;36m01\x1b[0m`, with the task id split by the highlighter.
    An assertion about content should not be able to fail because of colour.
    """
    merged = {**os.environ, "NO_COLOR": "1", "COLUMNS": "200", **(env or {})}
    result = runner.invoke(cli.app, list(args), env=merged, catch_exceptions=False)
    return Invocation(
        exit_code=result.exit_code,
        output=_ANSI.sub("", result.output),
        raw=result.output,
    )


class TestLogging:
    def test_a_log_call_never_raises_when_the_stream_was_swapped(self):
        """structlog's own factory caches sys.stderr, which turns a warning into a crash."""
        import io
        import sys as sys_module

        import structlog

        from trajectory_runner.cli import configure_logging

        original = sys_module.stderr
        replacement = io.StringIO()
        try:
            sys_module.stderr = replacement
            configure_logging(verbose=True)
            replacement.close()
            structlog.get_logger("test").warning("this must not raise")
        finally:
            sys_module.stderr = original

    def test_log_output_goes_to_the_current_stream(self):
        import io
        import sys as sys_module

        import structlog

        from trajectory_runner.cli import configure_logging

        original = sys_module.stderr
        captured = io.StringIO()
        try:
            sys_module.stderr = captured
            configure_logging(verbose=True)
            structlog.get_logger("test").warning("a distinctive message")
        finally:
            sys_module.stderr = original
        assert "a distinctive message" in captured.getvalue()


class TestPlumbing:
    def test_version_reports_what_it_can_reach(self):
        result = invoke("version")
        assert result.exit_code == 0
        assert "trajectory" in result.output
        assert "docker:" in result.output

    def test_help_lists_every_command(self):
        result = invoke("--help")
        for command in ("run", "replay", "score", "judge", "report", "push", "diff", "tasks"):
            assert command in result.output

    def test_taxonomy_prints_all_ten_modes(self):
        result = invoke("taxonomy", "--format", "md")
        assert result.exit_code == 0
        for index in range(1, 11):
            assert f"F{index:02d}" in result.output

    def test_the_markdown_format_is_plain_text(self):
        """Reads `raw`, deliberately: against the stripped output this proves nothing.

        `--format md` exists to be piped into a file or a pull request, so it must carry
        no styling of its own whatever the surrounding process has set.
        """
        result = invoke("taxonomy", "--format", "md")
        assert "\x1b[" not in result.raw


class TestTasks:
    def test_list_shows_the_suite(self):
        result = invoke("tasks", "list", "--tasks-root", str(REPO / "tasks"))
        assert result.exit_code == 0
        assert "py-failing-suite-01" in result.output

    def test_list_filters_by_difficulty(self):
        result = invoke("tasks", "list", "--difficulty", "1", "--tasks-root", str(REPO / "tasks"))
        assert result.exit_code == 0
        assert "py-failing-suite-01" in result.output
        assert "git-surgery-01" not in result.output

    def test_list_exits_non_zero_when_nothing_matches(self):
        result = invoke("tasks", "list", "--language", "cobol", "--tasks-root", str(REPO / "tasks"))
        assert result.exit_code == 1

    def test_validate_passes_on_the_shipped_suite(self):
        """The suite in this repository has to validate, or CI is lying."""
        result = invoke("tasks", "validate", "--tasks-root", str(REPO / "tasks"))
        assert result.exit_code == 0
        assert "0 error(s)" in result.output

    def test_validate_exits_non_zero_on_a_broken_task(self, tmp_path: Path):
        broken = tmp_path / "core-12" / "broken-01"
        broken.mkdir(parents=True)
        (broken / "task.yaml").write_text(
            "title: Broken\ndescription: x\nlanguage: python\ndifficulty: 2\n"
            "image_tag: t/broken-01\nagent_prompt: x\nmax_steps: 10\ntimeout_seconds: 60\n"
            'verify_cmd: pytest "$VERIFY_DIR"\nreference_step_count: 2\n'
        )
        (broken / "reference").mkdir()
        (broken / "reference" / "playbook.yaml").write_text(
            "steps:\n  - tool: bash\n    args: {command: ls}\n  - tool: finish\n"
            "    args: {summary: done}\n"
        )
        result = invoke("tasks", "validate", "--tasks-root", str(tmp_path))
        assert result.exit_code == 1
        assert "error" in result.output

    def test_new_scaffolds_a_task_that_validates(self, tmp_path: Path):
        (tmp_path / "core-12").mkdir(parents=True)
        created = invoke("tasks", "new", "demo-scaffold-01", "--tasks-root", str(tmp_path))
        assert created.exit_code == 0
        assert (tmp_path / "core-12" / "demo-scaffold-01" / "task.yaml").is_file()
        assert (tmp_path / "core-12" / "demo-scaffold-01" / "reference" / "playbook.yaml").is_file()

    def test_new_refuses_to_overwrite(self, tmp_path: Path):
        (tmp_path / "core-12" / "taken-01").mkdir(parents=True)
        result = invoke("tasks", "new", "taken-01", "--tasks-root", str(tmp_path))
        assert result.exit_code == 1
        assert "already exists" in result.output

    def test_policies_are_labelled_as_scripted_rather_than_models(self):
        result = invoke("tasks", "policies")
        assert result.exit_code == 0
        assert "stub:methodical" in result.output
        assert "scripted agents, not models" in result.output


class TestBackendSelection:
    def test_the_unisolated_backend_cannot_be_selected_without_opting_in(self):
        """The whole point of the opt in is that it cannot happen by accident."""
        result = invoke(
            "run",
            "--task",
            "py-failing-suite-01",
            "--backend",
            "local",
            "--tasks-root",
            str(REPO / "tasks"),
            env={"TRAJECTORY_ALLOW_LOCAL_SANDBOX": ""},
        )
        assert result.exit_code == 1
        assert "not isolated and is off by default" in result.output

    @pytest.mark.parametrize(
        ("backend_args", "allow_local"),
        [
            pytest.param(("--backend", "docker"), "1", id="explicit-docker"),
            pytest.param((), "", id="no-local-opt-in"),
        ],
    )
    def test_missing_docker_refuses_unapproved_fallback(
        self,
        monkeypatch: pytest.MonkeyPatch,
        tmp_path: Path,
        backend_args: tuple[str, ...],
        allow_local: str,
    ):
        monkeypatch.setattr(cli, "docker_available", lambda: False)
        out = tmp_path / "runs"
        result = invoke(
            "run",
            "--task",
            "py-failing-suite-01",
            *backend_args,
            "--tasks-root",
            str(REPO / "tasks"),
            "--out",
            str(out),
            env={"TRAJECTORY_ALLOW_LOCAL_SANDBOX": allow_local},
        )
        assert result.exit_code == 1
        assert "no Docker daemon" in result.output
        assert not out.exists()

    @pytest.mark.parametrize(
        ("available", "expected"),
        [(True, SandboxBackend.DOCKER), (False, SandboxBackend.LOCAL)],
    )
    def test_local_opt_in_still_prefers_docker(
        self, monkeypatch: pytest.MonkeyPatch, available: bool, expected: SandboxBackend
    ):
        monkeypatch.setenv("TRAJECTORY_ALLOW_LOCAL_SANDBOX", "1")
        monkeypatch.setattr(cli, "docker_available", lambda: available)
        assert cli.resolve_backend(None) is expected


class TestRunAndInspect:
    """End to end through the CLI with no network, which is what CI runs."""

    def _run_once(
        self, tmp_path: Path, policy: str = "stub:methodical", task: str = "py-failing-suite-01"
    ):
        out = tmp_path / "runs"
        result = invoke(
            "run",
            "--task",
            task,
            "--model",
            policy,
            "--backend",
            "local",
            "--out",
            str(out),
            "--tasks-root",
            str(REPO / "tasks"),
            env={"TRAJECTORY_ALLOW_LOCAL_SANDBOX": "1"},
        )
        return result, out

    @pytest.mark.slow
    @pytest.mark.local_verify
    def test_a_reference_policy_solves_and_exits_zero(self, tmp_path: Path):
        result, out = self._run_once(tmp_path)
        assert result.exit_code == 0, result.output
        assert "1 of 1 solved" in result.output
        assert "usage, estimated at model prices" in result.output
        (total,) = [line for line in result.output.splitlines() if "all tasks" in line]
        assert "0.0000" in total
        records = list((out / "runs").glob("*.json"))
        assert len(records) == 1
        record = Run.model_validate_json(records[0].read_text())
        assert record.solved is True
        assert record.score is not None
        assert record.score.step_efficiency == 1.0
        assert record.runner_fingerprint.sandbox_backend.value == "local"

    @pytest.mark.slow
    def test_a_run_that_solves_nothing_exits_non_zero(self, tmp_path: Path):
        """So a smoke check in CI is one command with no parsing."""
        result, _ = self._run_once(tmp_path, policy="stub:hasty")
        assert result.exit_code == 1
        assert "0 of 1 solved" in result.output

    @pytest.mark.slow
    def test_a_bundle_is_written_with_a_verifiable_content_hash(self, tmp_path: Path):
        from trajectory_runner.store import bundle_content_hash, read_bundle

        _, out = self._run_once(tmp_path)
        bundle = read_bundle(out)
        assert bundle.manifest.run_count == 1
        assert bundle.manifest.content_sha256 == bundle_content_hash(bundle.runs)

    @pytest.mark.slow
    def test_replay_renders_the_trajectory_and_its_failure_modes(self, tmp_path: Path):
        _, out = self._run_once(tmp_path, policy="stub:sloppy")
        record = Run.model_validate_json(next((out / "runs").glob("*.json")).read_text())
        result = invoke("replay", str(next((out / "runs").glob("*.json"))))
        assert result.exit_code == 0
        assert record.task_id in result.output
        assert "F01" in result.output

    @pytest.mark.slow
    def test_report_renders_every_format(self, tmp_path: Path):
        _, out = self._run_once(tmp_path)
        for fmt in ("md", "json", "csv"):
            result = invoke("report", str(out), "--format", fmt)
            assert result.exit_code == 0, fmt
        payload = json.loads(invoke("report", str(out), "--format", "json").output)
        assert payload["leaderboard"][0]["model"] == "stub:methodical"
        assert payload["usage"]["total"]["model_calls"] > 0
        assert "## Usage and latency" in invoke("report", str(out), "--format", "md").output
        header, row = invoke("report", str(out), "--format", "csv").output.splitlines()
        assert header.endswith(",estimated_cost_usd")
        assert len(header.split(",")) == len(row.split(","))

    def test_report_totals_the_tokens_the_records_hold(self):
        """Read from the committed model runs, so the expected sum is independent."""
        fixtures = REPO / "fixtures" / "model-runs"
        records = [Run.model_validate_json(p.read_text()) for p in fixtures.glob("*.json")]
        result = invoke("report", str(fixtures), "--format", "json")
        assert result.exit_code == 0, result.output
        usage = json.loads(result.output)["usage"]
        assert usage["total"]["tokens_in"] == sum(s.tokens_in for r in records for s in r.steps)
        assert usage["total"]["tokens_out"] == sum(s.tokens_out for r in records for s in r.steps)
        # Recorded before calls were timed: latency is not measured, not zero.
        assert usage["total"]["model_time_s"] is None

    def test_a_broken_price_table_is_an_error(self, tmp_path: Path):
        prices = tmp_path / "prices.toml"
        prices.write_text("version = \n", encoding="utf-8")
        fixtures = REPO / "fixtures" / "model-runs"
        result = invoke("report", str(fixtures), "--prices", str(prices))
        assert result.exit_code == 1
        assert "could not read the price table" in result.output

    def test_report_rejects_an_unknown_format(self, tmp_path: Path):
        (tmp_path / "runs").mkdir(parents=True)
        result = invoke("report", str(tmp_path), "--format", "xml")
        assert result.exit_code == 1

    @pytest.mark.slow
    def test_score_recomputes_without_rerunning_anything(self, tmp_path: Path):
        _, out = self._run_once(tmp_path)
        result = invoke("score", str(out), "--tasks-root", str(REPO / "tasks"))
        assert result.exit_code == 0
        assert "rescored 1 run" in result.output

    @pytest.mark.slow
    def test_diff_finds_the_divergence_between_two_policies(self, tmp_path: Path):
        _, left = self._run_once(tmp_path / "a", policy="stub:methodical")
        _, right = self._run_once(tmp_path / "b", policy="stub:thrasher")
        result = invoke(
            "diff",
            str(next((left / "runs").glob("*.json"))),
            str(next((right / "runs").glob("*.json"))),
        )
        assert result.exit_code == 0
        assert "first divergence at step" in result.output

    @pytest.mark.slow
    def test_push_dry_run_warns_about_local_runs(self, tmp_path: Path):
        _, out = self._run_once(tmp_path)
        result = invoke("push", str(out), "--api-url", "http://localhost:8000", "--dry-run")
        assert result.exit_code == 0
        assert "never merged with container runs" in result.output

    def test_push_without_a_url_is_an_error(self, tmp_path: Path):
        (tmp_path / "runs").mkdir(parents=True)
        result = invoke("push", str(tmp_path), env={"TRAJECTORY_API_URL": ""})
        assert result.exit_code == 1


class TestRunArgumentChecks:
    def test_exactly_one_of_task_or_suite_is_required(self):
        both = invoke("run", "--task", "x", "--suite", "core-12")
        neither = invoke("run")
        assert both.exit_code == 1
        assert neither.exit_code == 1
        assert "exactly one of --task or --suite" in both.output

    def test_an_unknown_task_suggests_near_misses(self):
        result = invoke(
            "run",
            "--task",
            "py-failing",
            "--backend",
            "local",
            "--tasks-root",
            str(REPO / "tasks"),
            env={"TRAJECTORY_ALLOW_LOCAL_SANDBOX": "1"},
        )
        assert result.exit_code == 1
        assert "Did you mean" in result.output
        assert "py-failing-suite-01" in result.output


class TestExportHarbor:
    def test_exports_one_named_task(self, tmp_path: Path) -> None:
        out = tmp_path / "harbor"
        result = invoke(
            "export",
            "harbor",
            "--out",
            str(out),
            "cli-implement-01",
            "--tasks-root",
            str(REPO / "tasks"),
        )
        assert result.exit_code == 0
        assert (out / "cli-implement-01" / "task.toml").is_file()
        assert (out / "cli-implement-01" / "tests" / "test.sh").is_file()
        assert "exported" in result.output

    def test_exports_the_whole_suite(self, tmp_path: Path) -> None:
        out = tmp_path / "all"
        result = invoke("export", "harbor", "--out", str(out), "--tasks-root", str(REPO / "tasks"))
        assert result.exit_code == 0
        assert (out / "cli-implement-01").is_dir()
        assert (out / "ts-api-contract-01").is_dir()
        assert "12 task(s) written" in result.output

    def test_an_unknown_task_fails(self, tmp_path: Path) -> None:
        result = invoke(
            "export",
            "harbor",
            "--out",
            str(tmp_path / "h"),
            "no-such-task-99",
            "--tasks-root",
            str(REPO / "tasks"),
        )
        assert result.exit_code == 1


class TestAtifCommands:
    def test_agent_report_matches_the_inspect_export(self):
        result = invoke("agent-report", str(REPO / "fixtures/interop/inspect-handoff.json"))
        assert result.exit_code == 0, result.output
        parent = json.loads(result.output)
        [child] = parent["children"]
        assert parent["ending"] == "handoff"
        assert child["ending"] == "text"
        assert parent["handoffs"] == [
            {"step_id": 3, "trajectory_id": child["trajectory_id"], "status": "embedded"}
        ]
        assert parent["reported_cost_usd"] == 0.01
        assert child["reported_cost_usd"] == 0.04

    def test_agent_report_needs_no_task_or_reward(self, tmp_path):
        path = tmp_path / "trace.json"
        doc = {
            "schema_version": "ATIF-v1.8",
            "agent": {"name": "review", "version": "1"},
            "steps": [{"step_id": 1, "source": "agent", "message": "Done."}],
        }
        path.write_text(json.dumps(doc))
        result = invoke("agent-report", str(path))
        assert result.exit_code == 0, result.output
        report = json.loads(result.output)
        assert report["ending"] == "text"
        assert report["reported_cost_usd"] is None
        assert report["missing_cost_steps"] == [1]

        doc["subagent_trajectories"] = [None]
        path.write_text(json.dumps(doc))
        bad = invoke("agent-report", str(path))
        assert bad.exit_code == 1
        assert "trajectory_id" in bad.output

    def test_export_writes_one_trajectory_per_run(self, tmp_path: Path) -> None:
        out = tmp_path / "atif"
        result = invoke(
            "export",
            "atif",
            str(REPO / "fixtures" / "recorded-runs"),
            "--out",
            str(out),
            "--tasks-root",
            str(REPO / "tasks"),
        )
        assert result.exit_code == 0
        assert len(list(out.glob("*.json"))) == 180

    def test_an_exported_trajectory_imports_and_scores(self, tmp_path: Path) -> None:
        out = tmp_path / "atif"
        invoke(
            "export",
            "atif",
            str(REPO / "fixtures" / "recorded-runs"),
            "--out",
            str(out),
            "--tasks-root",
            str(REPO / "tasks"),
        )
        path = sorted(out.glob("*.json"))[0]
        task_id = json.loads(path.read_text())["extra"]["trajectory"]["task_id"]
        scored = tmp_path / "scored.json"
        result = invoke(
            "import",
            "atif",
            str(path),
            "--task",
            task_id,
            "--out",
            str(scored),
            "--tasks-root",
            str(REPO / "tasks"),
        )
        assert result.exit_code == 0
        assert "failure modes" in result.output
        assert Run.model_validate_json(scored.read_text()).task_id == task_id

    def test_an_invalid_trajectory_is_refused(self, tmp_path: Path) -> None:
        bad = tmp_path / "bad.json"
        bad.write_text(json.dumps({"schema_version": "ATIF-v1.6", "steps": []}))
        result = invoke(
            "import",
            "atif",
            str(bad),
            "--task",
            "py-failing-suite-01",
            "--tasks-root",
            str(REPO / "tasks"),
        )
        assert result.exit_code == 1
        assert "not a valid ATIF trajectory" in result.output


def _run(out: Path, *extra: str, env: dict[str, str] | None = None) -> Invocation:
    """One offline run of one task on the local backend, writing under `out`."""
    return invoke(
        "run",
        "--task",
        "py-failing-suite-01",
        "--backend",
        "local",
        "--out",
        str(out),
        "--tasks-root",
        str(REPO / "tasks"),
        *extra,
        env={"TRAJECTORY_ALLOW_LOCAL_SANDBOX": "1", **(env or {})},
    )


class TestTracing:
    """Spans are opt in, and asking for them wrongly fails before any work starts."""

    @pytest.mark.slow
    def test_tracing_is_off_unless_asked_for(self, tmp_path: Path):
        quiet = _run(tmp_path / "quiet", env={"TRAJECTORY_TRACING": "0"})
        assert "tracing on" not in quiet.output
        assert '"name": "chat stub:methodical"' not in quiet.output

        traced = _run(
            tmp_path / "traced",
            env={"TRAJECTORY_TRACING": "1", "OTEL_TRACES_EXPORTER": "console"},
        )
        assert "tracing on, exporting spans with the console exporter" in traced.output
        # The console exporter writes each span as JSON to stderr.
        for name in ("run core-12", "task py-failing-suite-01", "chat stub:methodical"):
            assert f'"name": "{name}"' in traced.output

    def test_an_unknown_trace_exporter_is_an_error_before_anything_runs(self, tmp_path: Path):
        result = _run(tmp_path, "--trace", "--trace-exporter", "zipkin")
        assert result.exit_code == 1
        assert "unknown trace exporter 'zipkin'" in result.output
        assert not (tmp_path / "runs").exists()
