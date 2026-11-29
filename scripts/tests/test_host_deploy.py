"""Exercise the installed shell entry point with real Git, flock and simulated Docker/CI."""
import os
from pathlib import Path
import subprocess
import time

import pytest


SCRIPT = Path(__file__).resolve().parents[1] / "deploy.sh"


@pytest.fixture
def host(tmp_path):
    def git(*args):
        return subprocess.check_output(["git", "-C", str(tmp_path), *args], text=True).strip()

    git("init", "-q")
    commits = []
    for n in range(3):
        git("-c", "user.email=test@localhost", "-c", "user.name=test", "commit", "-q", "--allow-empty", "-m", str(n))
        commits.append(git("rev-parse", "HEAD"))
    (tmp_path / "live").write_text(commits[0])
    gh = tmp_path / "gh"
    gh.write_text("""#!/bin/sh
set -eu
if [ "$1" = api ]; then echo "${2#*head_sha=}" | cut -d'&' -f1
else
    dir=""
    for arg do dir=$arg; done
    printf 'sha256:%s%024d' "$3" 0 > "$dir/digest"
fi
""")
    docker = tmp_path / "docker"
    docker.write_text("""#!/bin/sh
set -eu
live=$(cat live)
case "$1 $2" in
'container inspect')
    case "$4" in
        *Config.Env*) echo "WEBUI_BUILD_VERSION=$live";;
        *Health*) if [ "$live" = "${UNHEALTHY:-none}" ]; then echo unhealthy; else echo healthy; fi;;
        *Config.Image*) echo test:old;;
        *Image*) echo "$live";;
        *) exit 8;;
    esac;;
'image inspect')
    sha=$(echo "${5##*:}" | cut -c1-40)
    case "$4" in *Config.Env*) echo "WEBUI_BUILD_VERSION=${WRONG:-$sha}";; *) echo "$sha";; esac;;
'image tag'|'pull -q') :;;
'image ls') cat live; for extra in ${EXTRA_IMAGES:-}; do echo "$extra"; done;;
'image rm') echo "$4" >> removed;;
'compose up')
    ref=$(awk '/image:/ {print $2}' docker-compose.override.yaml)
    case "$ref" in *@sha256:*) sha=$(echo "${ref##*:}" | cut -c1-40);; *) sha=${ref##*rollback-};; esac
    echo "$sha" >> switches
    sleep "${SWITCH_DELAY:-0}"
    echo "$sha" > live;;
*) exit 9;;
esac
""")
    curl = tmp_path / "curl"
    curl.write_text("#!/bin/sh\nexit 0\n")
    for tool in (docker, gh, curl):
        tool.chmod(0o755)

    def deploy(sha, **flags):
        env = {**os.environ, "PATH": f"{tmp_path}:{os.environ['PATH']}",
               "HALO_SOURCE_DIR": str(tmp_path), "HALO_COMPOSE_DIR": str(tmp_path), **flags}
        return subprocess.Popen(["sh", str(SCRIPT), sha], cwd=tmp_path, env=env)

    git("checkout", "-q", "--orphan", "side")
    git("-c", "user.email=test@localhost", "-c", "user.name=test", "commit", "-q", "--allow-empty", "-m", "side")
    unrelated = git("rev-parse", "HEAD")
    deploy.unrelated = unrelated
    return commits, deploy


def test_wrong_image_never_switches(host, tmp_path):
    (old, target, wrong), deploy = host
    assert deploy(target, WRONG=wrong).wait() == 3
    assert (tmp_path / "live").read_text().strip() == old
    assert not (tmp_path / "switches").exists()


def test_success_removes_every_other_halowebui_image(host, tmp_path):
    (old, target, _), deploy = host
    assert deploy(target, EXTRA_IMAGES=f"{old} old-image {old}").wait() == 0
    assert (tmp_path / "live").read_text().strip() == target
    assert sorted((tmp_path / "removed").read_text().split()) == sorted([old, "old-image"])


def test_unhealthy_rolls_back(host, tmp_path):
    (old, target, _), deploy = host
    assert deploy(target[:8], UNHEALTHY=target, EXTRA_IMAGES=old).wait() == 2
    assert (tmp_path / "switches").read_text().splitlines() == [target, old]
    assert (tmp_path / "live").read_text().strip() == old
    assert not (tmp_path / "removed").exists()


def test_late_release_waits_and_is_already_live_in_the_newer_commit(host, tmp_path):
    (_, middle, newest), deploy = host
    first = deploy(newest, SWITCH_DELAY="0.4")
    deadline = time.monotonic() + 5
    while not (tmp_path / "switches").exists() and time.monotonic() < deadline:
        time.sleep(0.01)
    late = deploy(middle)
    assert first.wait() == 0 and late.wait() == 0
    assert (tmp_path / "switches").read_text().splitlines() == [newest]
    assert (tmp_path / "live").read_text().strip() == newest


def test_unrelated_release_is_rejected(host, tmp_path):
    (old, _, _), deploy = host
    assert deploy(deploy.unrelated).wait() == 3
    assert (tmp_path / "live").read_text().strip() == old
    assert not (tmp_path / "switches").exists()
