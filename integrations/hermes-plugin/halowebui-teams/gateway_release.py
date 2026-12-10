"""Reconcile the gateway that is running, not the team's (possibly truncated) file list.

The supported install is a symlink into the host checkout. Remember the clean plugin
tree when Hermes imports the plugin. A successful reload request is *not* evidence
of loading that tree: only the next gateway process can observe that.
"""
from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path

PLUGIN = "integrations/hermes-plugin/halowebui-teams"
SOURCE = Path(__file__).resolve().parent
_SHA = re.compile(r"[a-f0-9]{40}")


def _output(*args, cwd=None) -> str:
    return subprocess.check_output(args, cwd=cwd, stderr=subprocess.PIPE, text=True, timeout=15).strip()


def _tree(source: Path) -> str:
    # Pin the ref before checking disk; never report a clean HEAD for dirty source.
    sha = _output("git", "rev-parse", "--verify", "HEAD", cwd=source)
    try:
        _output("git", "diff", "--quiet", sha, "--", ".", cwd=source)
    except subprocess.CalledProcessError as exc:
        if exc.returncode == 1:
            return ""
        raise
    if _output("git", "ls-files", "--others", "--exclude-standard", "--", ".", cwd=source):
        return ""
    return _output("git", "rev-parse", "--verify", sha + ":./", cwd=source)


def _at_import():
    try:
        return _tree(SOURCE)
    except (OSError, subprocess.SubprocessError):
        return ""


# Captured by the plugin entry point before importing its handlers, never during shipping.
LOADED = _at_import()


def reconcile(repo: str, sha: str, host: str, *, track_plugin: bool, extra_change: bool,
              dispatch: bool = False) -> str:
    """Only a release still serving this SHA may ask systemd to reload. Check again
    *at dispatch*, under the same lock as manual and board image switches."""
    if os.environ.get("HALO_TEAMS_NO_GATEWAY_RESTART") == "1":
        return "disabled"
    if not _SHA.fullmatch(sha):
        return "unverified"
    try:
        import fcntl  # Linux host deploy only; other plugin installs need no flock.

        lock = Path(os.environ.get("HALO_COMPOSE_DIR") or Path(host).parent) / ".deploy.lock"
        with lock.open("a") as stream:
            fcntl.flock(stream, fcntl.LOCK_EX)
            env = _output("docker", "container", "inspect", "--format",
                          "{{range .Config.Env}}{{println .}}{{end}}", "halowebui")
            versions = [v.removeprefix("WEBUI_BUILD_VERSION=") for v in env.splitlines()
                        if v.startswith("WEBUI_BUILD_VERSION=")]
            if len(versions) != 1 or not _SHA.fullmatch(versions[0]):
                return "unverified"
            if versions != [sha]:
                return "superseded"
            if track_plugin:
                target = _output("git", "rev-parse", "--verify", f"{sha}:{PLUGIN}", cwd=repo)
                if not _SHA.fullmatch(target):
                    return "unverified"
                if LOADED == target and not extra_change:
                    return "current"
                # A newer merge can change the symlinked source before its image is live.
                # Never load ahead of the verified release (or from a dirty install).
                if SOURCE != (Path(repo) / PLUGIN).resolve() or _tree(SOURCE) != target:
                    return "source-mismatch"
            elif not extra_change:
                return "current"
            if not dispatch:
                return "pending"
            # Queue the drain while we still own the lock, after notices are sent. Waiting
            # for restart to complete here could deadlock against our own gateway process.
            _output("systemctl", "--user", "--no-block", "reload", "hermes-gateway")
            return "requested"
    except (ImportError, OSError, subprocess.SubprocessError):
        return "unverified"
