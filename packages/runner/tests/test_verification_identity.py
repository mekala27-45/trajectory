"""Release comparisons need the tests that actually graded each run."""

import hashlib
from unittest.mock import Mock

import pytest
from pydantic import ValidationError

from trajectory_core.models import Run, RunSummary, VerifyParser
from trajectory_core.testing import make_run, make_task
from trajectory_runner.sandbox import ExecResult
from trajectory_runner.store import bundle_content_hash
from trajectory_runner.verifier import VerificationError, verify


def grade(task_dir, **changes):
    sandbox = Mock(task_dir=task_dir)
    sandbox.exec.return_value = ExecResult(0, "2 passed", "", 1, False, False)
    return verify(make_task(**changes), sandbox)


def test_same_total_different_assertion_changes_identity(task_dir):
    before = grade(task_dir)
    path = task_dir / "verify" / "test_app.py"
    path.write_text(path.read_text().replace("== 5", "== 6"))
    after = grade(task_dir)
    assert before.tests_total == after.tests_total
    assert before.verifier_sha256 != after.verifier_sha256


def test_copy_location_workspace_and_random_canary_do_not_change_identity(task_dir, tmp_path):
    import shutil

    first = grade(task_dir)
    copied = shutil.copytree(task_dir, tmp_path / "copy")
    (copied / "workspace" / "README.md").write_text("Edited by agent")
    second = grade(copied)
    assert first.canary and second.canary
    assert first.verifier_sha256 and first.verifier_sha256 == second.verifier_sha256
    (copied / "verify" / "test_app.py").rename(copied / "verify" / "test_other.py")
    assert grade(copied).verifier_sha256 != first.verifier_sha256


@pytest.mark.parametrize(
    "change",
    [
        {"expected_tests": 8},
        {"verify_cmd": "run other tests"},
        {"verify_parser": VerifyParser.EXIT_CODE},
        {"verify_timeout_seconds": 123},
    ],
)
def test_verification_settings_are_part_of_the_identity(task_dir, change):
    assert grade(task_dir).verifier_sha256 != grade(task_dir, **change).verifier_sha256


@pytest.mark.parametrize("directory", [True, False])
def test_verifier_links_fail_before_execution(task_dir, directory):
    path = task_dir / "verify"
    if not directory:
        path /= "test_app.py"
    target = path.rename(task_dir / "outside")
    path.symlink_to(target, target_is_directory=directory)
    sandbox = Mock(task_dir=task_dir)
    with pytest.raises(VerificationError, match="installing the hidden tests"):
        verify(make_task(), sandbox)
    sandbox.exec.assert_not_called()


def test_identity_survives_serialization_and_projection(task_dir):
    result = grade(task_dir)
    run = make_run(verification=result)
    restored = Run.model_validate_json(run.model_dump_json())
    assert RunSummary.from_run(restored).verifier_sha256 == result.verifier_sha256
    assert RunSummary.from_run(make_run()).verifier_sha256 is None
    with pytest.raises(ValidationError):
        result.verifier_sha256 = "invalid"


def test_legacy_bundle_hash_excludes_only_the_new_field(task_dir):
    run = make_run(verification=grade(task_dir))
    legacy = run.model_dump_json(exclude={"verification": {"verifier_sha256"}})
    old_run = Run.model_validate_json(legacy)
    assert bundle_content_hash([old_run]) == hashlib.sha256(legacy.encode()).hexdigest()
    assert bundle_content_hash([run]) != bundle_content_hash([old_run])
