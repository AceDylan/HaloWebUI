"""Exercise the actual promotion command offline and check the boundary of its CI lock."""
import os
from pathlib import Path
import subprocess

import pytest
import yaml

WORKFLOW = Path(__file__).resolve().parents[2] / ".github/workflows/docker-image.yml"
DIGEST = "sha256:" + "c" * 64
OLDER, NEWER = "a" * 40, "b" * 40


def _jobs():
    return yaml.safe_load(WORKFLOW.read_text())["jobs"]


def test_build_keeps_sha_digest_and_only_alias_writer_is_serialized():
    jobs = _jobs()
    build, promote = jobs["build"], jobs["promote"]
    assert "needs" not in build and "concurrency" not in build  # built while the tests run
    image = next(step for step in build["steps"] if step.get("id") == "image")
    assert image["with"]["tags"].strip() == "dylanha009/halowebui:${{ github.sha }}"
    assert build["outputs"]["digest"] == "${{ steps.image.outputs.digest }}"
    assert any(step.get("with", {}).get("name") == "image-${{ github.sha }}" for step in build["steps"])
    assert set(promote["needs"]) == {"frontend-test", "backend-test", "build"}  # tests still gate the tags
    assert "if" not in promote and not any(job.get("continue-on-error") for job in jobs.values())
    lock = promote["concurrency"]
    assert lock["group"] and "${{" not in lock["group"]
    assert not lock.get("cancel-in-progress") and lock["queue"] == "max"
    step = next(s for s in promote["steps"] if "imagetools create" in s.get("run", ""))
    assert step["env"]["IMAGE_DIGEST"] == "${{ needs.build.outputs.digest }}"


@pytest.fixture
def promotion(tmp_path):
    def command(name, body):
        path = tmp_path / name
        path.write_text("#!/bin/sh\nset -eu\n" + body)
        path.chmod(0o755)

    command("gh", """test "$*" = "api repos/test/halo/git/ref/heads/main --jq .object.sha"
        cat main""")
    command("docker", 'printf "%s\\n" "$*" >> registry; exit "${REGISTRY_RC:-0}"')
    step = next(s for s in _jobs()["promote"]["steps"] if "imagetools create" in s.get("run", ""))
    def run(sha, head, digest=DIGEST, registry_rc="0"):
        (tmp_path / "main").write_text(head)
        return subprocess.run(["bash", "-c", step["run"]], cwd=tmp_path, capture_output=True, text=True,
                              env={**os.environ, "PATH": str(tmp_path) + os.pathsep + os.environ["PATH"],
                                   "GITHUB_SHA": sha, "GITHUB_REPOSITORY": "test/halo",
                                   "IMAGE_DIGEST": digest, "REGISTRY_RC": registry_rc})
    return run


def test_older_build_finishing_last_cannot_regress_aliases(tmp_path, promotion):
    assert promotion(NEWER, NEWER).returncode == 0
    assert promotion(OLDER, NEWER, "sha256:" + "e" * 64).returncode == 0
    img = "dylanha009/halowebui"
    assert (tmp_path / "registry").read_text().splitlines() == [
        f"buildx imagetools create --prefer-index=false --tag {img}:custom --tag {img}:latest {img}@{DIGEST}"]


@pytest.mark.parametrize("head,digest", [("", DIGEST), ("null", DIGEST), (NEWER, "oops")])
def test_unknown_ref_or_digest_does_not_publish(tmp_path, promotion, head, digest):
    assert promotion(NEWER, head, digest).returncode != 0 and not (tmp_path / "registry").exists()


def test_registry_failure_is_visible(promotion):
    assert promotion(NEWER, NEWER, registry_rc="3").returncode == 3
