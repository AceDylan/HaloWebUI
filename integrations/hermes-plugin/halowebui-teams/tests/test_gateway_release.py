"""Two board releases of a symlinked plugin; Git and the host lock are real."""
import importlib.util
import os
from pathlib import Path
import subprocess
from unittest.mock import Mock

import pytest

from halowebui_teams import deploy


def _gateway(source):
    spec = importlib.util.spec_from_file_location("test_gateway_instance", source / "gateway_release.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def releases(tmp_path, monkeypatch):
    repo = tmp_path / "repo"
    plugin = repo / deploy.gateway_release.PLUGIN
    plugin.mkdir(parents=True)
    # Real import from the symlinked plugin, before either release changes disk.
    (plugin / "gateway_release.py").write_bytes(Path(deploy.gateway_release.__file__).read_bytes())
    (repo / ".gitignore").write_text("__pycache__/\n")
    link = tmp_path / "plugin-link"
    link.symlink_to(plugin, target_is_directory=True)

    def git(*args):
        return subprocess.check_output(["git", "-C", str(repo), "-c", "user.name=test",
                                        "-c", "user.email=t@localhost", *args], text=True).strip()

    def commit(msg):
        git("add", ".")
        git("commit", "-qm", msg)
        return git("rev-parse", "HEAD")

    git("init", "-q")
    (plugin / "handler.py").write_text("v1")
    base = commit("gateway starts")
    running = _gateway(link)
    assert running.LOADED == git("rev-parse", f"{base}:{running.PLUGIN}")
    (plugin / "handler.py").write_text("v2")
    a = commit("board A changes the plugin")
    (repo / "app.py").write_text("unrelated")
    b = commit("board B only changes the web app")
    live = tmp_path / "live"
    live.write_text(b)
    host = tmp_path / "deploy.sh"
    host.touch()

    def command(name, body):
        path = tmp_path / name
        path.write_text("#!/bin/sh\nset -eu\n" + body)
        path.chmod(0o755)

    command("docker", """case "$*" in
      'container inspect --format {{range .Config.Env}}{{println .}}{{end}} halowebui')
        printf 'WEBUI_BUILD_VERSION=%s\\n' "$(cat "$HOST/live")";;
      *) exit 9;;
    esac""")
    command("systemctl", """test "$*" = '--user --no-block reload hermes-gateway'
        if flock -n "$HOST/.deploy.lock" true; then exit 12; fi
        cat "$HOST/live" >> "$HOST/reloads"; echo >> "$HOST/reloads"
    """)
    monkeypatch.setenv("PATH", str(tmp_path) + os.pathsep + os.environ["PATH"])
    monkeypatch.setenv("HOST", str(tmp_path))
    monkeypatch.delenv("HALO_TEAMS_NO_GATEWAY_RESTART", raising=False)
    monkeypatch.setenv("HALO_COMPOSE_DIR", str(tmp_path))
    monkeypatch.setattr(deploy, "gateway_release", running)
    monkeypatch.setattr(deploy, "HALOWEBUI_DEPLOY_SCRIPT", str(host))
    return tmp_path, repo, link, a, b, running


def test_winning_board_reconciles_outstanding_tree_on_resume(releases, monkeypatch):
    root, repo, link, a, b, running = releases
    profile = deploy._normalize_profile({
        "command": f"sh {deploy.HALOWEBUI_DEPLOY_SCRIPT} {{sha}}", "verify_command": "true",
        "restart_gateway_paths": [running.PLUGIN + "/"],
    }, "host")
    monkeypatch.setattr(deploy, "_remote_contains", lambda *args: True)
    monkeypatch.setattr(deploy, "_host_release", lambda slug, repo, sha, *a, **kw: sha != (root / "live").read_text())
    monkeypatch.setattr(deploy, "_append_team_event", Mock())
    monkeypatch.setattr(deploy, "_notify_finished", Mock())
    monkeypatch.setattr(deploy.vault_archive, "pre_mark", lambda *_a, **_kw: None)

    def resume(sha):
        # Legacy interrupted receipt: neither the losing nor winning board's display
        # sample includes the plugin. The winner still has to reconcile the running tree.
        entry = {"status": "running", "sha": sha, "steps": [], "touched_files": [f"file{i}" for i in range(80)]}
        board = {"project": {"deploy": entry, "path": str(repo), "branch": "work", "base_branch": "main"}}
        monkeypatch.setattr(deploy, "read_team", lambda _: board)
        monkeypatch.setattr(deploy, "update_team", lambda _, mutate: (mutate(board), board)[1])
        deploy._run_ship("board", profile, "user", cleanup=False, resume=True)
        assert entry["status"] == "succeeded"
        return entry

    resume(a)
    assert not (root / "reloads").exists()
    assert "尚未确认加载完成" in resume(b)["note"]
    assert (root / "reloads").read_text().splitlines() == [b]
    assert running.LOADED != _gateway(link).LOADED  # dispatch never advances the receipt
    monkeypatch.setattr(deploy, "gateway_release", _gateway(link))
    assert not resume(b).get("note")
    assert (root / "reloads").read_text().splitlines() == [b]


def test_final_dispatch_checks_live_sha_again_and_refuses_dirty_or_future_source(releases):
    root, repo, link, a, b, running = releases
    def check(sha, dispatch=False):
        return running.reconcile(str(repo), sha, str(root / "deploy.sh"), track_plugin=True,
                                 extra_change=False, dispatch=dispatch)

    (root / "live").write_text(a)
    assert check(a) == "pending"  # B is already on disk but its plugin tree equals A's.
    (root / "live").write_text(b)  # newer image overtakes A after verification, before notices finish
    assert check(a, True) == "superseded"
    (link / "handler.py").write_text("not the checked release")
    assert check(b, True) == "source-mismatch"
    (link / "handler.py").write_text("v2")
    (link / "extra.py").write_text("untracked")
    assert check(b, True) == "source-mismatch"
    (root / "live").write_text("unknown")
    assert check(b, True) == "unverified"
    assert not (root / "reloads").exists()


def test_custom_path_trigger_after_eighty_is_preserved_for_resume(monkeypatch):
    rec = {}
    monkeypatch.setattr(deploy, "_update_deploy", lambda _, mutate: mutate(rec))
    paths = [f"source/{i}" for i in range(80)] + ["my-plugin/last.py"]
    deploy._record_touched("board", {"restart_gateway_paths": ["my-plugin/", "other/"]}, paths)
    assert rec == {"touched_files": paths[:80], "restart_path_matches": ["my-plugin/"]}
