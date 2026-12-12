"""Exercise the installed shell entry point with real Git, flock and simulated Docker/CI."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import time

import pytest


SCRIPT = Path(__file__).resolve().parents[1] / "deploy.sh"
RUN_ID = "47123928776"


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
    # The open-webui volume as the host sees it: a SQLite database at the old schema.
    data = tmp_path / "data"
    data.mkdir()
    db = sqlite3.connect(data / "webui.db")
    db.execute("create table alembic_version (version_num varchar(32) not null)")
    db.execute("insert into alembic_version values ('old_rev')")
    db.execute("create table chat (id text)")
    db.execute("insert into chat values ('before-deploy')")
    db.commit()
    db.close()
    (data / "webui.db").chmod(0o640)
    (data / ".webui_secret_key").write_text("login-key\n")
    (tmp_path / "ci-run.json").write_text(json.dumps({
        "id": int(RUN_ID),
        "path": ".github/workflows/docker-image.yml",
        "head_branch": "main",
        "event": "push",
        "head_sha": commits[1],
        "status": "completed",
        "conclusion": "success",
    }))
    gh = tmp_path / "gh"
    gh.write_text("""#!/bin/sh
set -eu
if [ "$1" = api ]; then
    case "$2" in
        "repos/AceDylan/HaloWebUI/actions/workflows/docker-image.yml/runs?branch=main&event=push&status=success&head_sha="*"&per_page=1")
            echo x >> list-calls
            if [ -z "${CI_RUN_LIST_EMPTY:-}" ] && [ "$(wc -l < list-calls)" -gt "${CI_RUN_LIST_LAG:-0}" ]; then
                echo "$FAKE_ACTIONS_RUN_ID"
            fi;;
        "repos/AceDylan/HaloWebUI/actions/runs/$FAKE_ACTIONS_RUN_ID")
            jq -r "$4" ci-run.json;;
        *) exit 8;;
    esac
else
    [ "$1 $2 $3 $4 $5 $6 $8" = "run download $FAKE_ACTIONS_RUN_ID -R AceDylan/HaloWebUI -n -D" ]
    printf '%s %s\\n' "$3" "$7" >> downloads
    printf 'sha256:%s%024d' "${7#image-}" "${DIGEST_VARIANT:-0}" > "$9/digest"
fi
""")
    docker = tmp_path / "docker"
    docker.write_text("""#!/bin/sh
set -eu
live=$(cat live)
echo "$1 $2" >> docker-calls
sql() { python3 -c 'import sqlite3, sys
db = sqlite3.connect(sys.argv[1]); db.execute(sys.argv[2]); db.commit(); db.close()' data/webui.db "$1"; }
if [ "$1" = exec ]; then
    # docker exec halowebui python3 -c CODE <container paths>: run it here, paths mapped.
    shift 2
    if [ "$1" = sh ]; then
        # the login-key check: its container paths are inside the script text
        exec sh -c "$(printf '%s' "$3" | sed "s#/app/backend/data#$PWD/data#g")"
    fi
    [ "${SNAPSHOT_FAILS:-}" = 1 ] && exit 1
    cmd=$1; shift
    for arg do
        shift
        case "$arg" in /app/backend/data*) arg="$PWD/data${arg#/app/backend/data}";; esac
        set -- "$@" "$arg"
    done
    exec "$cmd" "$@"
fi
case "$1 $2" in
'container inspect')
    case "$4" in
        *Config.Env*) echo "WEBUI_BUILD_VERSION=$live";;
        *Health*) if [ -e refused ] || [ "$live" = "${UNHEALTHY:-none}" ]; then echo unhealthy; else echo healthy; fi;;
        *Mounts*) echo "$PWD/data";;
        *Config.Image*) if [ -f live-ref ]; then cat live-ref; else echo test:old; fi;;
        *State.Running*) if [ -e stopped ]; then echo false; else echo true; fi;;
        *Image*) echo "$live";;
        *) exit 8;;
    esac;;
'compose stop'|'stop halowebui')
    [ "$1" != compose ] || [ -z "${COMPOSE_STOP_FAILS:-}" ] || exit 1
    [ -z "${STOP_FAILS:-}" ] || exit 1
    [ -n "${STILL_RUNNING:-}" ] || touch stopped
    echo stopped >> stops;;
'image inspect')
    sha=$(echo "${5##*:}" | cut -c1-40)
    case "$4" in *Config.Env*) echo "WEBUI_BUILD_VERSION=${WRONG:-$sha}";; *) echo "$sha";; esac;;
'image tag'|'pull -q') :;;
'image ls') cat live; for extra in ${EXTRA_IMAGES:-}; do echo "$extra"; done;;
'image rm') echo "$4" >> removed;;
'compose up')
    ref=$(awk '/image:/ {print $2}' docker-compose.override.yaml)
    case "$ref" in *@sha256:*) sha=$(echo "${ref##*:}" | cut -c1-40);; *) sha=${ref##*rollback-};; esac
    rm -f stopped
    echo "$ref" > live-ref
    echo "$sha" >> switches
    sleep "${SWITCH_DELAY:-0}"
    case "$ref" in
    *@sha256:*)
        # the new release: writes a chat, and migrates when MIGRATE is set
        sql "insert into chat values ('during-deploy')"
        if [ -n "${PARTIAL_DDL:-}" ]; then sql "$PARTIAL_DDL"; fi
        if [ -n "${MIGRATE:-}" ]; then sql "update alembic_version set version_num = 'new_rev'"; fi;;
    *)
        # the previous release refuses a schema it does not know (as alembic does)
        rm -f refused
        version=$(python3 -c 'import sqlite3; print(sqlite3.connect("data/webui.db").execute("select version_num from alembic_version").fetchone()[0])')
        [ "$version" = old_rev ] || touch refused;;
    esac
    echo "$sha" > live;;
*) exit 9;;
esac
""")
    curl = tmp_path / "curl"
    # Hermes is down even on success. Select DB failures by the actual running version
    # so a failed target and a healthy (or independently failed) rollback are distinguishable.
    curl.write_text("""#!/bin/sh
case "$*" in
    *health/busy*)
        # busy-seq: one answer per call, the last one repeated; none = an older release (404)
        [ -f busy-seq ] || exit 22
        echo "$(cat live)" >> busy-calls
        head -n1 busy-seq
        if [ "$(wc -l < busy-seq)" -gt 1 ]; then tail -n +2 busy-seq > busy-seq.next && mv busy-seq.next busy-seq; fi;;
    *health/ready*)
        echo "$(cat live)" >> ready-calls
        if [ "$(cat live)" = "${BAD_DB_SHA:-none}" ]; then
            echo '{"status":false,"database":"error","hermes":"error"}'
        else
            [ -z "${READY_BODY:-}" ] &&
                echo '{"status":true,"database":"ok","hermes":"error"}' || echo "$READY_BODY"
        fi;;
esac
""")
    df = tmp_path / "df"
    df.write_text("#!/bin/sh\necho 'Filesystem 1024-blocks Used Available Capacity Mounted'\n"
                  "echo \"/dev/x 100 0 ${DF_AVAIL:-999999999} 1% /\"\n")
    for tool in (docker, gh, curl, df):
        tool.chmod(0o755)

    def deploy(sha, *, verify=False, ci_run_id="", board_entry=None, **flags):
        env = {**os.environ, "PATH": f"{tmp_path}:{os.environ['PATH']}",
               "HALO_SOURCE_DIR": str(tmp_path), "HALO_COMPOSE_DIR": str(tmp_path),
               "HALO_DEPLOY_CI_RUN_ID": ci_run_id, "FAKE_ACTIONS_RUN_ID": RUN_ID,
               "HALO_READY_TRIES": "1", "HALO_READY_WAIT": "0", **flags}
        cmd = ["sh", str(SCRIPT), *(["--verify"] if verify else []), sha]
        if board_entry is not None:
            dispatch = SCRIPT.parents[1] / "integrations/hermes-plugin/halowebui-teams/host_release.sh"
            env["HALO_DEPLOY_REPO"] = str(tmp_path)
            cmd = ["sh", str(dispatch), str(board_entry), "verify" if verify else "deploy", sha]
        return subprocess.Popen(cmd, cwd=tmp_path, env=env)

    git("checkout", "-q", "--orphan", "side")
    git("-c", "user.email=test@localhost", "-c", "user.name=test", "commit", "-q", "--allow-empty", "-m", "side")
    unrelated = git("rev-parse", "HEAD")
    deploy.unrelated = unrelated
    return commits, deploy


def test_deploy_and_verify_use_the_successful_run_when_the_list_is_empty(host, tmp_path):
    (_, target, _), deploy = host
    assert deploy(target, ci_run_id=RUN_ID, CI_RUN_LIST_EMPTY="1").wait() == 0
    assert deploy(target, verify=True, ci_run_id=RUN_ID, CI_RUN_LIST_EMPTY="1").wait() == 0
    assert (tmp_path / "live").read_text().strip() == target
    assert (tmp_path / "switches").read_text().splitlines() == [target]
    assert (tmp_path / "downloads").read_text().splitlines() == [f"{RUN_ID} image-{target}"] * 2


def test_without_a_run_id_the_lagging_list_is_asked_again(host, tmp_path):
    (_, target, _), deploy = host
    assert deploy(target, CI_RUN_LIST_LAG="2", HALO_DEPLOY_CI_LIST_DELAY="0").wait() == 0
    assert (tmp_path / "list-calls").read_text().count("x") == 3
    assert (tmp_path / "live").read_text().strip() == target


def test_without_a_run_id_an_empty_list_gives_up_after_its_tries(host, tmp_path, capfd):
    (old, target, _), deploy = host
    flags = {"CI_RUN_LIST_EMPTY": "1", "HALO_DEPLOY_CI_LIST_TRIES": "3", "HALO_DEPLOY_CI_LIST_DELAY": "0"}
    assert deploy(target, **flags).wait() == 1
    assert f"No successful CI for {target}" in capfd.readouterr().err
    assert (tmp_path / "list-calls").read_text().count("x") == 3
    assert (tmp_path / "live").read_text().strip() == old
    assert not (tmp_path / "switches").exists()


@pytest.mark.parametrize(("field", "value"), [
    ("id", 123),
    ("path", ".github/workflows/another.yml"),
    ("head_branch", "other"),
    ("event", "workflow_dispatch"),
    ("head_sha", "0" * 40),
    ("status", "in_progress"),
    ("conclusion", "failure"),
])
def test_rejects_a_supplied_run_that_does_not_match_the_release(host, tmp_path, capfd, field, value):
    (old, target, _), deploy = host
    response = tmp_path / "ci-run.json"
    run = json.loads(response.read_text())
    run[field] = value
    response.write_text(json.dumps(run))

    assert deploy(target, ci_run_id=RUN_ID).wait() == 1
    assert f"CI run {RUN_ID} is not a successful main image build for {target}" in capfd.readouterr().err
    assert (tmp_path / "live").read_text().strip() == old
    assert not (tmp_path / "downloads").exists()
    assert not (tmp_path / "switches").exists()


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


def _db(tmp_path, path="data/webui.db"):
    db = sqlite3.connect(tmp_path / path)
    try:
        version = db.execute("select version_num from alembic_version").fetchone()[0]
        chats = sorted(row[0] for row in db.execute("select id from chat"))
    finally:
        db.close()
    return version, chats


def test_success_snapshots_the_database_and_keeps_only_that_snapshot(host, tmp_path):
    (old, target, _), deploy = host
    snapdir = tmp_path / "backups" / "db"
    snapdir.mkdir(parents=True)
    for stale in ("webui-0000000.db", "webui-0000000.db-wal", "webui-0000000.db-shm", "webui-0000000.alembic",
                  "failed-x-20260101-000000.db", "failed-x-20260101-000000.db-wal"):
        (snapdir / stale).write_text("old")
    assert deploy(target, MIGRATE="1").wait() == 0
    assert sorted(p.name for p in snapdir.iterdir()) == [f"webui-{old}.alembic", f"webui-{old}.db"]
    # taken before the switch: the old schema, without what the new release wrote
    assert _db(tmp_path, f"backups/db/webui-{old}.db") == ("old_rev", ["before-deploy"])
    assert (snapdir / f"webui-{old}.alembic").read_text().strip() == "old_rev"
    assert ((snapdir / f"webui-{old}.db").stat().st_mode & 0o777) == 0o600
    assert _db(tmp_path) == ("new_rev", ["before-deploy", "during-deploy"])
    assert not (tmp_path / "data" / ".deploy-snapshot.tmp").exists()


def test_a_failed_release_that_migrated_is_rolled_back_with_the_snapshot(host, tmp_path):
    (old, target, _), deploy = host
    assert deploy(target, MIGRATE="1", UNHEALTHY=target).wait() == 2
    assert (tmp_path / "switches").read_text().splitlines() == [target, old]
    assert (tmp_path / "stops").read_text().split() == ["stopped"]  # restored while stopped
    assert _db(tmp_path) == ("old_rev", ["before-deploy"])
    assert ((tmp_path / "data" / "webui.db").stat().st_mode & 0o777) == 0o640
    assert not (tmp_path / "refused").exists()  # the old release accepted it
    failed = sorted((tmp_path / "backups" / "db").glob(f"failed-{target}-*.db"))
    assert len(failed) == 1 and _db(tmp_path, failed[0].relative_to(tmp_path)) == (
        "new_rev", ["before-deploy", "during-deploy"])
    assert not (tmp_path / "removed").exists()


@pytest.mark.parametrize("ddl", [
    "create table image_archive_receipt (id text primary key)",
    "alter table chat add column interrupted text",
    "create index interrupted_idx on chat(id)",
    "create view interrupted_view as select id from chat",
    "create trigger interrupted_trigger after insert on chat begin select 1; end",
])
def test_rollback_after_ddl_before_revision_preserves_failed_copy(host, tmp_path, ddl):
    (old, target, _), deploy = host
    assert deploy(target, PARTIAL_DDL=ddl, UNHEALTHY=target).wait() == 2
    assert (tmp_path / "switches").read_text().splitlines() == [target, old]
    assert _db(tmp_path) == ("old_rev", ["before-deploy"])
    failed, = (tmp_path / "backups" / "db").glob(f"failed-{target}-*.db")
    assert _db(tmp_path, failed) == ("old_rev", ["before-deploy", "during-deploy"])
    # The failed file has the new structure (the problem would recur on rerun).
    with sqlite3.connect(failed) as db:
        with pytest.raises(sqlite3.OperationalError):
            db.execute(ddl)
    # The target migration can now be retried, not just reported healthy.
    assert deploy(target, PARTIAL_DDL=ddl).wait() == 0


@pytest.mark.parametrize("maintenance", ["", "analyze"])
def test_a_failed_release_that_did_not_migrate_keeps_what_was_written(host, tmp_path, maintenance):
    (old, target, _), deploy = host
    assert deploy(target, UNHEALTHY=target, PARTIAL_DDL=maintenance).wait() == 2
    assert _db(tmp_path) == ("old_rev", ["before-deploy", "during-deploy"])
    assert not list((tmp_path / "backups" / "db").glob("failed-*"))
    assert (tmp_path / "live").read_text().strip() == old


def test_too_little_disk_stops_before_anything_switches(host, tmp_path):
    (old, target, _), deploy = host
    assert deploy(target, DF_AVAIL="1000").wait() == 5
    assert not (tmp_path / "switches").exists()
    assert (tmp_path / "live").read_text().strip() == old
    assert not list((tmp_path / "backups" / "db").glob("webui-*"))


def test_a_missing_login_key_stops_before_anything_changes(host, tmp_path, capfd):
    (old, target, _), deploy = host
    (tmp_path / "data" / ".webui_secret_key").unlink()
    assert deploy(target).wait() == 1
    assert "Login key not in the data volume" in capfd.readouterr().err
    assert "pull -q" not in (tmp_path / "docker-calls").read_text()
    assert not (tmp_path / "switches").exists()
    assert not (tmp_path / "stops").exists()
    assert not (tmp_path / "docker-compose.override.yaml").exists()
    assert not (tmp_path / "backups").exists()
    assert (tmp_path / "live").read_text().strip() == old


def test_a_login_key_from_compose_is_enough(host, tmp_path):
    (_, target, _), deploy = host
    (tmp_path / "data" / ".webui_secret_key").unlink()
    assert deploy(target, WEBUI_SECRET_KEY="from-compose").wait() == 0
    assert (tmp_path / "live").read_text().strip() == target


def test_a_failed_snapshot_stops_before_anything_switches(host, tmp_path):
    (old, target, _), deploy = host
    assert deploy(target, SNAPSHOT_FAILS="1").wait() == 5
    assert not (tmp_path / "switches").exists()
    assert (tmp_path / "live").read_text().strip() == old


def test_a_release_whose_database_is_not_ready_is_rolled_back(host, tmp_path):
    (old, target, _), deploy = host
    # Hermes "error" in the readiness answer never matters; the database does.
    proc = deploy(target, BAD_DB_SHA=target, HALO_READY_TRIES="2")
    assert proc.wait(timeout=120) == 2
    assert (tmp_path / "switches").read_text().splitlines() == [target, old]
    assert (tmp_path / "live").read_text().strip() == old
    assert (tmp_path / "ready-calls").read_text().splitlines() == [target, target, old]


def test_retry_of_same_digest_preserves_previous_snapshot_and_does_not_switch(host, tmp_path):
    (old, target, _), deploy = host
    assert deploy(target, MIGRATE="1").wait() == 0
    backup = tmp_path / "backups/db"
    before = {path.name: path.read_bytes() for path in backup.iterdir()}
    assert _db(tmp_path, f"backups/db/webui-{old}.db") == ("old_rev", ["before-deploy"])
    (tmp_path / "docker-calls").write_text("")
    assert deploy(target, SNAPSHOT_FAILS="1").wait() == 0
    assert {path.name: path.read_bytes() for path in backup.iterdir()} == before
    assert (tmp_path / "switches").read_text().splitlines() == [target]
    assert all(line in {"container inspect", "image inspect"}
               for line in (tmp_path / "docker-calls").read_text().splitlines())


def test_same_commit_different_ci_digest_is_not_the_live_artifact(host, tmp_path):
    (_, target, _), deploy = host
    assert deploy(target).wait() == 0
    assert deploy(target, verify=True, DIGEST_VARIANT="1").wait() == 1
    assert deploy(target, DIGEST_VARIANT="1").wait() == 0
    assert (tmp_path / "switches").read_text().splitlines() == [target, target]


@pytest.mark.parametrize("verify", [True, False])
def test_unready_or_malformed_response_on_live_artifact_fails_without_switching(host, tmp_path, verify):
    (_, target, _), deploy = host
    assert deploy(target).wait() == 0
    assert deploy(target, verify=verify, BAD_DB_SHA=target).wait() == 1
    # Nested fields that look like a good database are not the top-level readiness answer.
    assert deploy(target, verify=verify, READY_BODY='{"detail":{"database":"ok"}}').wait() == 1
    assert (tmp_path / "switches").read_text().splitlines() == [target]


def test_newer_live_release_containing_the_target_still_needs_database_readiness(host, tmp_path):
    (_, target, newer), deploy = host
    assert deploy(newer).wait() == 0
    assert deploy(target, verify=True, BAD_DB_SHA=newer).wait() == 1
    assert (tmp_path / "switches").read_text().splitlines() == [newer]


def test_unready_rollback_is_not_reported_healthy(host, tmp_path, capfd):
    (old, target, _), deploy = host
    assert deploy(target, UNHEALTHY=target, BAD_DB_SHA=old).wait() == 4
    err = capfd.readouterr().err
    assert "ROLLBACK FAILED" in err and "Rollback healthy" not in err
    assert (tmp_path / "switches").read_text().splitlines() == [target, old]


@pytest.mark.parametrize("flags", [{"STOP_FAILS": "1"}, {"STILL_RUNNING": "1"}])
def test_rollback_refuses_to_touch_database_without_a_confirmed_stop(host, tmp_path, capfd, flags):
    (old, target, _), deploy = host
    assert deploy(target, MIGRATE="1", UNHEALTHY=target, **flags).wait() == 4
    err = capfd.readouterr().err
    assert "ROLLBACK FAILED" in err and "database untouched" in err and "Rollback healthy" not in err
    assert (tmp_path / "switches").read_text().splitlines() == [target]
    assert _db(tmp_path) == ("new_rev", ["before-deploy", "during-deploy"])
    assert _db(tmp_path, f"backups/db/webui-{old}.db") == ("old_rev", ["before-deploy"])


def test_failed_restore_does_not_start_old_image_on_wrong_schema(host, tmp_path, capfd):
    (old, target, _), deploy = host
    # Fail only the snapshot -> data copy, with the new container already stopped.
    cp = tmp_path / "cp"
    cp.write_text("#!/bin/sh\nexit 1\n")
    cp.chmod(0o755)
    assert deploy(target, MIGRATE="1", UNHEALTHY=target).wait() == 4
    err = capfd.readouterr().err
    assert "DATABASE RESTORE FAILED" in err and "Rollback healthy" not in err
    assert (tmp_path / "stopped").exists()
    assert (tmp_path / "switches").read_text().splitlines() == [target]
    assert _db(tmp_path, f"backups/db/webui-{old}.db") == ("old_rev", ["before-deploy"])


def test_fallback_docker_stop_can_confirm_rollback(host, tmp_path):
    (_, target, _), deploy = host
    assert deploy(target, MIGRATE="1", UNHEALTHY=target, COMPOSE_STOP_FAILS="1").wait() == 2
    assert "stop halowebui" in (tmp_path / "docker-calls").read_text().splitlines()
    assert _db(tmp_path) == ("old_rev", ["before-deploy"])

def test_board_upgrades_a_legacy_entry_and_checks_a_superseded_release_without_mutation(host, tmp_path):
    (_, middle, newest), deploy = host
    def git(*args):
        return subprocess.check_output(["git", "-C", str(tmp_path), "-c", "user.name=t",
                                        "-c", "user.email=t@localhost", *args], text=True).strip()
    git("checkout", "--detach", "-q", newest)
    script = tmp_path / "scripts" / "deploy.sh"
    script.parent.mkdir()
    script.write_bytes(SCRIPT.read_bytes())
    git("add", "scripts/deploy.sh")
    git("commit", "-qm", "lock-aware release")
    b = git("rev-parse", "HEAD")
    entry = tmp_path / "deploy.sh"
    entry.write_text("exit 0  # legacy verifier would miss a DB failure")
    first = deploy(b, board_entry=entry, SWITCH_DELAY=".2")
    deadline = time.monotonic() + 5
    while not (tmp_path / "switches").exists() and time.monotonic() < deadline:
        time.sleep(.01)
    late = deploy(middle, board_entry=entry, BAD_DB_SHA=b)
    assert first.wait(timeout=10) == 0 and late.wait(timeout=10) != 0
    assert entry.read_bytes() == SCRIPT.read_bytes()
    backup = tmp_path / "backups" / "db"
    before = {p.name: p.read_bytes() for p in backup.iterdir()}
    inode = entry.stat().st_ino
    assert deploy(middle, board_entry=entry).wait(timeout=5) == 0
    assert entry.stat().st_ino == inode
    assert (tmp_path / "switches").read_text().splitlines() == [b]
    assert (tmp_path / "ready-calls").read_text().splitlines() == [b, b, b]
    assert {p.name: p.read_bytes() for p in backup.iterdir()} == before


def test_waits_for_running_replies_before_switching(host, tmp_path, capfd):
    (old, target, _), deploy = host
    (tmp_path / "busy-seq").write_text('{"busy": 2}\n{"busy": 1}\n{"busy": 0}\n')
    assert deploy(target, ci_run_id=RUN_ID, HALO_BUSY_POLL_SECONDS="1").wait() == 0
    err = capfd.readouterr().err
    assert "Waiting for 2 running reply(s) to finish before switching" in err
    assert "Running replies finished after 2s" in err
    # every answer came from the release being replaced, before the switch
    assert (tmp_path / "busy-calls").read_text().splitlines() == [old] * 3
    assert (tmp_path / "live").read_text().strip() == target


def test_switches_anyway_when_replies_keep_running(host, tmp_path, capfd):
    (_, target, _), deploy = host
    (tmp_path / "busy-seq").write_text('{"busy": 1}\n')
    flags = {"HALO_BUSY_POLL_SECONDS": "1", "HALO_BUSY_WAIT_SECONDS": "2"}
    assert deploy(target, ci_run_id=RUN_ID, **flags).wait() == 0
    assert "Still 1 running after 2s; switching anyway" in capfd.readouterr().err
    assert (tmp_path / "busy-calls").read_text().count("\n") == 3
    assert (tmp_path / "live").read_text().strip() == target


@pytest.mark.parametrize("answer", ['{"busy": 0}', "not json", '{"busy": "3"}', '{"busy": true}'])
def test_an_idle_or_unreadable_answer_does_not_wait(host, tmp_path, capfd, answer):
    (_, target, _), deploy = host
    (tmp_path / "busy-seq").write_text(answer + "\n")
    assert deploy(target, ci_run_id=RUN_ID, HALO_BUSY_POLL_SECONDS="1").wait() == 0
    assert "Waiting for" not in capfd.readouterr().err
    assert (tmp_path / "busy-calls").read_text().count("\n") == 1
    assert (tmp_path / "live").read_text().strip() == target
