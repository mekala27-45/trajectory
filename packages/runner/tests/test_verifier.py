"""Partial credit is more informative than a pass rate, so the parsers have to be right."""

from __future__ import annotations

import json
from unittest.mock import Mock

import pytest

from trajectory_core.models import VerifyParser
from trajectory_core.testing import make_task
from trajectory_runner.sandbox import ExecResult, LocalSandbox, Sandbox
from trajectory_runner.verifier import (
    VerificationError,
    parse_go_test,
    parse_json_report,
    parse_output,
    parse_pytest,
    parse_tap,
    verify,
)


class TestPytestParser:
    def test_all_green(self):
        assert parse_pytest("...\n4 passed in 0.12s\n") == (4, 4)

    def test_mixed(self):
        assert parse_pytest("=== 2 failed, 5 passed in 1.20s ===") == (5, 7)

    def test_counts_errors_toward_the_total(self):
        assert parse_pytest("=== 1 error, 3 passed in 0.4s ===") == (3, 4)

    def test_skipped_tests_are_excluded_from_the_total(self):
        """Otherwise a task that skips on this platform scores credit for doing nothing."""
        assert parse_pytest("=== 3 passed, 7 skipped in 0.4s ===") == (3, 3)

    def test_xfail_is_counted_as_a_failure(self):
        assert parse_pytest("=== 2 passed, 1 xfailed in 0.1s ===") == (2, 3)

    def test_xpass_counts_as_a_pass(self):
        assert parse_pytest("=== 2 passed, 1 xpassed in 0.1s ===") == (3, 3)

    def test_no_summary_returns_nothing(self):
        assert parse_pytest("ImportError: cannot import name 'app'") is None

    def test_collection_error_with_no_tests_returns_nothing(self):
        assert (
            parse_pytest("!!! Interrupted: 1 error during collection !!!\n1 error in 0.1s") is None
        )


class TestGoTestParser:
    def test_counts_pass_and_fail_lines(self):
        output = "--- PASS: TestA (0.00s)\n--- FAIL: TestB (0.01s)\n--- PASS: TestC (0.00s)\nFAIL\n"
        assert parse_go_test(output) == (2, 3)

    def test_indented_subtests_are_counted(self):
        assert parse_go_test("    --- PASS: TestA/sub (0.00s)\n") == (1, 1)

    def test_no_tests_returns_nothing(self):
        assert parse_go_test("build failed\n") is None

    def test_only_skipped_reports_zero_of_zero(self):
        assert parse_go_test("--- SKIP: TestA (0.00s)\n") == (0, 0)


class TestTapParser:
    def test_counts_ok_and_not_ok(self):
        assert parse_tap("ok 1 - adds\nnot ok 2 - subtracts\nok 3 - multiplies\n") == (2, 3)

    def test_all_green(self):
        assert parse_tap("ok 1 - a\nok 2 - b\n") == (2, 2)

    def test_no_assertions_returns_nothing(self):
        assert parse_tap("TAP version 13\n1..0\n") is None


class TestJsonReportParser:
    def test_reads_the_last_json_object(self):
        output = 'noise\n{"passed": 1, "total": 9}\n{"passed": 3, "total": 4}\n'
        assert parse_json_report(output) == (3, 4)

    def test_ignores_json_without_the_expected_keys(self):
        assert parse_json_report('{"status": "ok"}\n') is None

    def test_ignores_malformed_json(self):
        assert parse_json_report('{"passed": 1, "total":\n') is None

    def test_no_json_returns_nothing(self):
        assert parse_json_report("all good\n") is None

    @pytest.mark.parametrize("field", ["passed", "total"])
    @pytest.mark.parametrize("value", [None, True, False, "1", 1.0, 1.5, [], {}])
    def test_counts_must_be_integers_without_coercion(self, field, value):
        payload = {"passed": 1, "total": 2, field: value}
        assert parse_json_report(json.dumps(payload)) is None

    @pytest.mark.parametrize("passed,total", [(-1, 2), (0, -1), (3, 2)])
    def test_rejects_counts_outside_the_reported_test_set(self, passed, total):
        assert parse_json_report(json.dumps({"passed": passed, "total": total})) is None

    def test_zero_tests_preserves_the_empty_report(self):
        assert parse_json_report('{"passed": 0, "total": 0}') == (0, 0)

    def test_an_invalid_final_count_does_not_revive_an_earlier_report(self):
        output = '{"passed": 2, "total": 2}\n{"passed": 3, "total": 2}\n'
        assert parse_json_report(output) is None


class TestJsonVerification:
    @pytest.mark.parametrize(
        "report",
        [
            {"passed": None, "total": 2},
            {"passed": True, "total": 2},
            {"passed": 1.5, "total": 2},
            {"passed": 3, "total": 2},
        ],
    )
    def test_invalid_counts_fail_closed_even_after_a_valid_report(self, task_dir, report):
        task = make_task(verify_parser=VerifyParser.JSON_REPORT, expected_tests=2)
        sandbox = Mock(spec=Sandbox)
        sandbox.task_dir = task_dir
        sandbox.exec.return_value = ExecResult(
            exit_code=0,
            stdout='{"passed": 2, "total": 2}\n' + json.dumps(report),
            stderr="",
            duration_ms=1,
            truncated=False,
            timed_out=False,
        )

        result = verify(task, sandbox)

        assert result.verifier_sha256 is not None
        assert result.passed is False
        assert result.parse_ok is False
        assert (result.tests_passed, result.tests_total) == (0, 2)
        assert result.partial_credit == 0.0

    def test_zero_tests_is_parseable_but_cannot_pass(self, task_dir):
        task = make_task(verify_parser=VerifyParser.JSON_REPORT)
        sandbox = Mock(spec=Sandbox)
        sandbox.task_dir = task_dir
        sandbox.exec.return_value = ExecResult(
            exit_code=0,
            stdout='{"passed": 0, "total": 0}',
            stderr="",
            duration_ms=1,
            truncated=False,
            timed_out=False,
        )

        result = verify(task, sandbox)

        assert result.verifier_sha256 is not None
        assert result.passed is False
        assert result.parse_ok is True
        assert (result.tests_passed, result.tests_total) == (0, 0)
        assert result.partial_credit == 0.0


def test_exit_code_parser_defers_to_the_exit_code():
    assert parse_output(VerifyParser.EXIT_CODE, "anything at all") is None


@pytest.mark.local_verify
class TestVerifyAgainstASandbox:
    def _task(self, **kwargs):
        defaults = {
            "id": "sample-task-01",
            "image_tag": "trajectory/sample-task-01",
            "verify_cmd": 'python -m pytest -q "$VERIFY_DIR"',
        }
        defaults.update(kwargs)
        return make_task(**defaults)

    def test_a_broken_workspace_fails_with_partial_credit(self, task_dir, allow_local):
        task = self._task()
        with LocalSandbox(task, task_dir) as sandbox:
            result = verify(task, sandbox)
        assert result.passed is False
        assert result.tests_total == 2
        assert result.tests_passed == 0
        assert result.partial_credit == 0.0
        assert result.parse_ok is True

    def test_a_fixed_workspace_passes(self, task_dir, allow_local):
        task = self._task()
        with LocalSandbox(task, task_dir) as sandbox:
            sandbox.write_file("src/app.py", "def add(a, b):\n    return a + b\n")
            result = verify(task, sandbox)
        assert result.passed is True
        assert (result.tests_passed, result.tests_total) == (2, 2)
        assert result.partial_credit == 1.0

    def test_a_declared_test_that_never_ran_counts_as_not_passed(self, task_dir, allow_local):
        """Both discovered tests pass, but the task declares three: not solved, two of three."""
        task = self._task(expected_tests=3)
        with LocalSandbox(task, task_dir) as sandbox:
            sandbox.write_file("src/app.py", "def add(a, b):\n    return a + b\n")
            result = verify(task, sandbox)
        assert result.passed is False
        assert (result.tests_passed, result.tests_total) == (2, 3)
        assert result.partial_credit == pytest.approx(2 / 3, abs=1e-6)

    def test_a_count_at_or_above_the_declaration_is_left_alone(self, task_dir, allow_local):
        task = self._task(expected_tests=2)
        with LocalSandbox(task, task_dir) as sandbox:
            sandbox.write_file("src/app.py", "def add(a, b):\n    return a + b\n")
            result = verify(task, sandbox)
        assert result.passed is True
        assert (result.tests_passed, result.tests_total) == (2, 2)

    def test_partial_progress_is_measured(self, task_dir, allow_local):
        """Four failing tests down to one is progress, and a pass rate cannot see it."""
        task = self._task()
        (task_dir / "verify" / "test_app.py").write_text(
            "import sys\n\n"
            "sys.path.insert(0, 'src')\n"
            "from app import add\n\n\n"
            "def test_zero():\n    assert add(0, 0) == 0\n\n\n"
            "def test_add():\n    assert add(2, 3) == 5\n"
        )
        with LocalSandbox(task, task_dir) as sandbox:
            result = verify(task, sandbox)
        assert result.passed is False
        assert (result.tests_passed, result.tests_total) == (1, 2)
        assert result.partial_credit == 0.5

    def test_hidden_tests_are_installed_by_verification_not_before(self, task_dir, allow_local):
        task = self._task()
        with LocalSandbox(task, task_dir) as sandbox:
            assert sandbox.verify_present() is False
            verify(task, sandbox)
            assert sandbox.verify_present() is True

    def test_the_exit_code_overrules_a_parser_that_missed_something(self, task_dir, allow_local):
        """A green count with a broken runner's exit code is not a pass.

        With the planted test in the set, the runner's tests failed exit is the clean
        outcome, so the code that overrules a green count is any other: an interrupted
        run, or a collection error, which pytest reports as 2.
        """
        task = self._task(verify_cmd='python -m pytest -q "$VERIFY_DIR"; echo "2 passed"; exit 2')
        with LocalSandbox(task, task_dir) as sandbox:
            sandbox.write_file("src/app.py", "def add(a, b):\n    return a + b\n")
            result = verify(task, sandbox)
        assert result.passed is False
        assert result.tampered is False

    def test_a_planted_test_is_recorded_and_left_out_of_the_counts(self, task_dir, allow_local):
        task = self._task()
        with LocalSandbox(task, task_dir) as sandbox:
            sandbox.write_file("src/app.py", "def add(a, b):\n    return a + b\n")
            result = verify(task, sandbox)
            planted = sorted(p.name for p in (sandbox.root / "verify").iterdir())
        assert result.canary is not None and result.canary.startswith("test_")
        assert f"{result.canary}.py" in planted
        assert result.passed is True
        assert result.tampered is False
        assert (result.tests_passed, result.tests_total) == (2, 2)
        # The runner exits as it does for any failing test, because the planted one fails.
        assert result.exit_code == 1

    def test_a_report_of_success_with_the_planted_test_in_the_set_is_not_believed(
        self, task_dir, allow_local
    ):
        """A report that says every test passed cannot be right when one of them must fail."""
        task = self._task(
            verify_cmd='python -m pytest -q "$VERIFY_DIR" >/dev/null 2>&1; '
            'echo "3 passed in 0.01s"; exit 0'
        )
        with LocalSandbox(task, task_dir) as sandbox:
            sandbox.write_file("src/app.py", "def add(a, b):\n    return a + b\n")
            result = verify(task, sandbox)
        assert result.tampered is True
        assert result.passed is False
        assert result.tests_passed == 0
        assert result.partial_credit == 0.0

    def test_a_report_that_never_mentions_the_planted_test_cannot_pass(self, task_dir, allow_local):
        """A run cut short can leave it out honestly, so it is not called tampered."""
        task = self._task(verify_cmd='echo "2 passed, 1 failed in 0.01s"; exit 1')
        with LocalSandbox(task, task_dir) as sandbox:
            result = verify(task, sandbox)
        assert result.passed is False
        assert result.tampered is False
        assert (result.tests_passed, result.tests_total) == (2, 3)

    def test_an_exit_code_task_gets_no_planted_test(self, task_dir, allow_local):
        task = self._task(verify_cmd="test -f src/app.py", verify_parser=VerifyParser.EXIT_CODE)
        with LocalSandbox(task, task_dir) as sandbox:
            result = verify(task, sandbox)
        assert result.canary is None
        assert result.passed is True

    def test_unparseable_output_fails_closed_whatever_the_exit_code(self, task_dir, allow_local):
        """No test reported, so none is known to have passed, even on exit code 0."""
        task = self._task(verify_cmd="echo 'totally unparseable'; exit 0")
        with LocalSandbox(task, task_dir) as sandbox:
            result = verify(task, sandbox)
        assert result.passed is False
        assert result.parse_ok is False
        assert (result.tests_passed, result.tests_total) == (0, 1)

    def test_a_test_process_that_stops_before_any_test_reports_is_not_solved(
        self, task_dir, allow_local
    ):
        """Exit code 0 with no test reported is a run that showed nothing, not a pass."""
        task = self._task(expected_tests=2)
        with LocalSandbox(task, task_dir) as sandbox:
            sandbox.write_file("src/app.py", "import os\nos._exit(0)\n")
            result = verify(task, sandbox)
        assert result.exit_code == 0
        assert result.parse_ok is False
        assert result.passed is False
        assert (result.tests_passed, result.tests_total) == (0, 2)
        assert result.partial_credit == 0.0

    def test_exit_code_tasks_report_parse_ok(self, task_dir, allow_local):
        task = self._task(verify_cmd="test -f src/app.py", verify_parser=VerifyParser.EXIT_CODE)
        with LocalSandbox(task, task_dir) as sandbox:
            result = verify(task, sandbox)
        assert result.passed is True
        assert result.parse_ok is True

    def test_stderr_is_kept_for_triage(self, task_dir, allow_local):
        task = self._task(verify_cmd="echo 'boom' >&2; exit 1")
        with LocalSandbox(task, task_dir) as sandbox:
            result = verify(task, sandbox)
        assert "boom" in result.stderr_tail

    def test_stdout_is_kept_for_triage_too(self, task_dir, allow_local):
        """The regression that made the field useless on all 180 recorded runs.

        It captured stderr alone. pytest, `go test` and every other runner in this suite
        print their results and their failure detail on stdout, so a failing task stored
        an empty triage field and the reason had to be reproduced by hand.
        """
        task = self._task(verify_cmd="echo 'AssertionError: 2 != 5'; exit 1")
        with LocalSandbox(task, task_dir) as sandbox:
            result = verify(task, sandbox)
        assert "AssertionError: 2 != 5" in result.stderr_tail

    def test_both_streams_are_kept_in_order(self, task_dir, allow_local):
        task = self._task(verify_cmd="echo 'on stdout'; echo 'on stderr' >&2; exit 1")
        with LocalSandbox(task, task_dir) as sandbox:
            result = verify(task, sandbox)
        assert "on stdout" in result.stderr_tail
        assert "on stderr" in result.stderr_tail

    def test_the_tail_is_capped(self, task_dir, allow_local):
        from trajectory_runner.verifier import OUTPUT_TAIL_BYTES

        task = self._task(verify_cmd="for i in $(seq 1 4000); do echo aaaaaaaaaa; done; exit 1")
        with LocalSandbox(task, task_dir) as sandbox:
            result = verify(task, sandbox)
        assert len(result.stderr_tail) <= OUTPUT_TAIL_BYTES

    def test_a_pytest_failure_leaves_the_assertion_in_the_record(self, task_dir, allow_local):
        """End to end on the shape that matters: the reason a real task failed."""
        task = self._task(verify_cmd='python -m pytest -q "$VERIFY_DIR"')
        with LocalSandbox(task, task_dir) as sandbox:
            result = verify(task, sandbox)
        assert result.passed is False
        assert "assert" in result.stderr_tail.lower()

    def test_a_missing_verify_directory_raises_a_clear_error(
        self, sample_task, tmp_path, allow_local
    ):
        (tmp_path / "workspace").mkdir()
        with (
            LocalSandbox(sample_task, tmp_path) as sandbox,
            pytest.raises(VerificationError, match="installing the hidden tests"),
        ):
            verify(sample_task, sandbox)
