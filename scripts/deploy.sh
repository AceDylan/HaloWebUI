#!/bin/sh
# Deploy the digest published by the successful main workflow for this commit.
# halo-board-lock-v1
set -eu
repo=${HALO_SOURCE_DIR:-/root/HaloWebUI}
cd "${HALO_COMPOSE_DIR:-/root/halowebui}"
image=dylanha009/halowebui
# Board dispatch has already opened the host lock. Confirm the inode, then still
# call flock on the inherited open description; an argument alone cannot bypass it.
if [ "${1:-}" = --board-locked ]; then
    shift
    [ .deploy.lock -ef "/proc/$$/fd/9" ] || { echo "Missing inherited deployment lock" >&2; exit 3; }
else
    exec 9>.deploy.lock
fi
verify=false
if [ "${1:-}" = --verify ]; then verify=true; shift; fi
case "${1:-}" in ''|*[!0-9a-f]*) echo "expected commit prefix" >&2; exit 1;; esac
[ "${#1}" -ge 7 ]
sha=$(git -C "$repo" rev-parse --verify "$1^{commit}")
flock -x 9
tmp=$(mktemp -d .deploy.XXXXXX)
trap 'rm -rf "$tmp"' EXIT
override=docker-compose.override.yaml
marker='# Managed by HaloWebUI scripts/deploy.sh'
if [ -e "$override" ] && [ "$(head -n1 "$override")" != "$marker" ]; then
    echo "Existing unmanaged compose override" >&2
    exit 1
fi
pin() {
    printf '%s\nservices:\n  halowebui:\n    image: %s\n' "$marker" "$1" > "$tmp/override" &&
        mv "$tmp/override" "$override"
}
version() {
    docker "$1" inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$2" |
        sed -n 's/^WEBUI_BUILD_VERSION=//p'
}
healthy() {
    for i in $(seq 1 72); do
        state=$(docker container inspect --format '{{.State.Health.Status}}' halowebui 2>/dev/null || true)
        [ "$state" != unhealthy ] || return 1
        if [ "$state" = healthy ]; then
            [ "$(docker container inspect --format '{{.Image}}' halowebui)" = "$1" ] &&
                [ "$(version container halowebui)" = "$2" ] && return 0
            return 1
        fi
        sleep 5
    done
    return 1
}
up() {
    docker compose up -d --no-deps --no-build --pull never halowebui
}
# The new release answers its readiness check with a working database (/health/ready;
# Hermes is reported there but deliberately not required: a Hermes restart is not a
# reason to roll HaloWebUI back).
database_ready() {
    for i in $(seq 1 "${HALO_READY_TRIES:-12}"); do
        if body=$(curl -fsS --max-time 10 http://127.0.0.1:3000/health/ready 2>/dev/null) &&
            printf '%s' "$body" | python3 -c 'import json, sys
sys.exit(0 if json.load(sys.stdin).get("database") == "ok" else 1)' 2>/dev/null; then
            return 0
        fi
        sleep "${HALO_READY_WAIT:-5}"
    done
    echo "database not ready at /health/ready" >&2
    return 1
}
live_ready() {
    healthy "$1" "$2" &&
        curl -fsS --max-time 10 http://127.0.0.1:3000/health >/dev/null &&
        database_ready
}
# Only this repository's images: other services keep their own rollback images.
# An older release is pulled again by its CI digest (AGENTS.md).
prune_old() {
    docker image ls --no-trunc --format '{{.ID}}' "$image" | sort -u | while read -r old; do
        [ "$old" = "$1" ] || docker image rm -f "$old" >/dev/null 2>&1 || echo "kept $old (in use)" >&2
    done
}

# Database snapshot (SQLite in the open-webui volume). A new image upgrades the schema
# when it starts (alembic); the previous image refuses a schema version it does not
# know, so a rollback has to bring the database back too — but only when this
# deployment changed its revision or structure: otherwise keep ordinary writes.
# backups/db/ keeps one snapshot (webui-<sha it was taken from>.db + .alembic) and,
# after a restore, the database the failed release left (failed-*, for inspection);
# the next successful deployment removes both kinds of older files.
snapdir=backups/db
db_in_container=/app/backend/data/webui.db
datadir=
snapshot=
snapshot_version=
# Read-only, including any pending WAL. Ignore page layout, schema cookies and
# row data; compare the recorded DDL of tables, indexes, triggers and views.
db_signature() {
    python3 -c 'import hashlib, json, sqlite3, sys
from pathlib import Path
uri = Path(sys.argv[1]).resolve().as_uri() + "?mode=ro"
with sqlite3.connect(uri, uri=True, timeout=30) as db:
    db.execute("begin")
    revisions = db.execute("select version_num from alembic_version order by version_num").fetchall()
    ddl = db.execute("select type, name, tbl_name, sql from sqlite_master "
                     "where substr(name, 1, 7) != ? order by type, name", ("sqlite_",)).fetchall()
print(hashlib.sha256(json.dumps([revisions, ddl], separators=(",", ":")).encode()).hexdigest())' "$1"
}
kib() { df -Pk "$1" | awk 'NR == 2 {print $4}'; }
take_snapshot() {
    datadir=$(docker container inspect --format \
        '{{range .Mounts}}{{if eq .Destination "/app/backend/data"}}{{.Source}}{{end}}{{end}}' halowebui)
    [ -n "$datadir" ] && [ -f "$datadir/webui.db" ] ||
        { echo "Database not found on the host (data volume: ${datadir:-none})" >&2; return 1; }
    command -v python3 >/dev/null || { echo "python3 is needed for the database snapshot" >&2; return 1; }
    # Called as `take_snapshot || ...`, where set -e does not apply: every step checks itself.
    mkdir -p "$snapdir" || return 1
    rm -f "$datadir/.deploy-snapshot.tmp" || return 1
    size=0
    for part in "$datadir/webui.db" "$datadir/webui.db-wal"; do
        [ -f "$part" ] && size=$((size + $(stat -c %s "$part") / 1024 + 1))
    done
    # Room for the snapshot and, if it comes to that, a restored copy, plus 200 MB.
    need=$((size * 2 + 204800))
    for dir in "$datadir" "$snapdir"; do
        free=$(kib "$dir")
        [ "$free" -ge "$need" ] ||
            { echo "Not enough disk for the database snapshot in $dir: ${free} KiB free, ${need} KiB needed" >&2; return 1; }
    done
    # SQLite's online backup, run by the live container's own Python: a consistent
    # copy while it keeps writing (a plain cp of a WAL database is not).
    snapshot_version=$(docker exec halowebui python3 -c 'import sqlite3, sys
src = sqlite3.connect(sys.argv[1], timeout=30)
dst = sqlite3.connect(sys.argv[2])
src.backup(dst)
src.close()
assert dst.execute("pragma quick_check").fetchone()[0] == "ok", "snapshot check failed"
row = dst.execute("select version_num from alembic_version").fetchone()
dst.close()
print(row[0] if row else "")' "$db_in_container" "${db_in_container%/*}/.deploy-snapshot.tmp") ||
        { rm -f "$datadir/.deploy-snapshot.tmp"; echo "Database snapshot failed" >&2; return 1; }
    snapshot="$snapdir/webui-$old_sha.db"
    # The whole database, password hashes included: owner only.
    chmod 600 "$datadir/.deploy-snapshot.tmp" &&
        mv "$datadir/.deploy-snapshot.tmp" "$snapshot.tmp" && mv "$snapshot.tmp" "$snapshot" &&
        printf '%s\n' "$snapshot_version" > "$snapdir/webui-$old_sha.alembic" ||
        { rm -f "$datadir/.deploy-snapshot.tmp" "$snapshot.tmp"; echo "Could not store the snapshot" >&2; return 1; }
    echo "database snapshot: $snapshot (schema $snapshot_version)"
}
# Container stopped. Back to the snapshot when the failed release moved the schema.
restore_db() {
    [ -n "$snapshot" ] && [ -f "$snapshot" ] || return 1
    baseline=$(db_signature "$snapshot") || { echo "Cannot inspect database snapshot" >&2; return 1; }
    current=$(db_signature "$datadir/webui.db") || current=unreadable
    if [ "$current" = "$baseline" ]; then
        echo "database schema unchanged ($snapshot_version): kept as it is" >&2
        return 0
    fi
    stamp=$(date -u +%Y%m%d-%H%M%S)
    failed="$snapdir/failed-$sha-$stamp.db"
    cp "$snapshot" "$datadir/.deploy-restore.tmp" || { rm -f "$datadir/.deploy-restore.tmp"; return 1; }
    # Same owner and mode as the file it replaces (the app runs as another user).
    chown --reference="$datadir/webui.db" "$datadir/.deploy-restore.tmp" || return 1
    chmod --reference="$datadir/webui.db" "$datadir/.deploy-restore.tmp" || return 1
    for suffix in "" -wal -shm; do
        if [ -e "$datadir/webui.db$suffix" ]; then mv "$datadir/webui.db$suffix" "$failed$suffix" || return 1; fi
    done
    mv "$datadir/.deploy-restore.tmp" "$datadir/webui.db" || return 1
    echo "database restored to $snapshot_version (schema changed or unreadable); failed copy: $failed" >&2
}
# After a successful deployment: only this deployment's snapshot stays.
prune_snapshots() {
    [ -d "$snapdir" ] || return 0
    # A snapshot opened later (an inspection) leaves its -wal/-shm beside it: they go with it.
    for old in "$snapdir"/webui-*.db "$snapdir"/webui-*.db-wal "$snapdir"/webui-*.db-shm \
        "$snapdir"/webui-*.alembic "$snapdir"/failed-*; do
        [ -e "$old" ] || continue
        case "$old" in "$snapdir/webui-$old_sha.db"*|"$snapdir/webui-$old_sha.alembic") continue;; esac
        rm -f "$old"
    done
}

previous=$(docker container inspect --format '{{.Image}}' halowebui)
old_sha=$(version container halowebui)
# A newer live release already contains this commit: nothing to switch (and never go back).
if [ -n "$old_sha" ] && [ "$old_sha" != "$sha" ] &&
    git -C "$repo" merge-base --is-ancestor "$sha" "$old_sha" 2>/dev/null; then
    live_ready "$previous" "$old_sha" ||
        { echo "Live $old_sha (includes $sha) is not ready" >&2; exit 1; }
    echo "health=healthy version=$old_sha (includes $sha)"
    exit 0
fi
[ -n "$old_sha" ] && git -C "$repo" merge-base --is-ancestor "$old_sha" "$sha" || {
    echo "Rejected stale or unrelated release: $sha (live $old_sha)" >&2
    exit 3
}
github_repo=AceDylan/HaloWebUI
ci_run_id=${HALO_DEPLOY_CI_RUN_ID:-}
if [ -n "$ci_run_id" ]; then
    case "$ci_run_id" in *[!0-9]*) echo "Invalid CI run ID for $sha" >&2; exit 1;; esac
    # The board has already found the successful run. Check it directly before using its artifact.
    run=$(gh api "repos/$github_repo/actions/runs/$ci_run_id" --jq "
        select(.head_sha == \"$sha\" and .head_branch == \"main\" and .event == \"push\"
            and .path == \".github/workflows/docker-image.yml\"
            and .status == \"completed\" and .conclusion == \"success\") | .id")
    [ "$run" = "$ci_run_id" ] || { echo "CI run $ci_run_id is not a successful main image build for $sha" >&2; exit 1; }
else
    # The filtered list lags a run's completion by a few seconds (2026-12-03: done at 22:23:03,
    # still empty at 22:23:08), so a deploy started right after CI asks again before giving up.
    tries=${HALO_DEPLOY_CI_LIST_TRIES:-6}
    run=
    while :; do
        run=$(gh api "repos/$github_repo/actions/workflows/docker-image.yml/runs?branch=main&event=push&status=success&head_sha=$sha&per_page=1" \
            --jq '.workflow_runs[0].id // empty')
        tries=$((tries - 1))
        [ -z "$run" ] && [ "$tries" -gt 0 ] || break
        sleep "${HALO_DEPLOY_CI_LIST_DELAY:-10}"
    done
    [ -n "$run" ] || { echo "No successful CI for $sha" >&2; exit 1; }
fi
gh run download "$run" -R "$github_repo" -n "image-$sha" -D "$tmp"
digest=$(cat "$tmp/digest")
printf '%s\n' "$digest" | grep -Eq '^sha256:[0-9a-f]{64}$'
target="$image@$digest"
old_ref=$(docker container inspect --format '{{.Config.Image}}' halowebui)
# A retry of the live CI artifact is verification ONLY. Do not replace the previous
# release's snapshot, tag/prune images or restart a degraded DB just to "verify" it.
if "$verify" || { [ "$old_sha" = "$sha" ] && [ "$old_ref" = "$target" ]; }; then
    id=$(docker image inspect --format '{{.Id}}' "$target")
    [ "$old_ref" = "$target" ] && [ "$previous" = "$id" ] && [ "$old_sha" = "$sha" ] &&
        live_ready "$id" "$sha" ||
        { echo "Live release does not match $sha at $digest or is not ready" >&2; exit 1; }
    echo "health=healthy version=$sha digest=$digest (already live)"
    exit 0
fi
# The login key must survive the switch: a new container started without it signs
# everyone out and cannot read two-factor secrets. Stop here, before anything changes,
# unless compose passes the key or it sits in the data volume (one-time move: AGENTS.md).
docker exec halowebui sh -c 'test -n "${WEBUI_SECRET_KEY:-}${WEBUI_JWT_SECRET_KEY:-}" ||
    test -s /app/backend/data/.webui_secret_key' || {
    echo "Login key not in the data volume (/app/backend/data/.webui_secret_key) and not set by compose;" >&2
    echo "nothing was changed. Copy it first: docker exec halowebui sh -c 'umask 077 && test -s /app/backend/data/.webui_secret_key || cp /app/backend/.webui_secret_key /app/backend/data/.webui_secret_key'" >&2
    exit 1
}
docker pull -q "$target"
[ "$(version image "$target")" = "$sha" ] || { echo "VERSION MISMATCH before switch" >&2; exit 3; }
id=$(docker image inspect --format '{{.Id}}' "$target")
rollback="$image:rollback-$old_sha"
docker image tag "$previous" "$rollback"
# Keep the previous exact digest if the prior deployment already pinned one.
case "$old_ref" in "$image"@sha256:*) rollback="$old_ref";; esac
rollback_failed() {
    echo "ROLLBACK FAILED for $old_sha ($previous): $1. Database snapshot: $snapshot" >&2
    exit 4
}
restore() {
    trap - HUP INT TERM
    if ! docker compose stop halowebui && ! docker stop halowebui; then
        rollback_failed "cannot stop halowebui; database untouched"
    fi
    [ "$(docker container inspect --format '{{.State.Running}}' halowebui)" = false ] ||
        rollback_failed "container not confirmed stopped; database untouched"
    restore_db || rollback_failed "DATABASE RESTORE FAILED; not starting previous image"
    pin "$rollback" || rollback_failed "cannot pin previous image"
    if up && live_ready "$previous" "$old_sha"; then
        echo "Rollback healthy: $old_sha" >&2
        exit 2
    fi
    rollback_failed "previous release is not ready"
}
# Replies being written right now (ordinary chat, 精答, 讨论台, pictures) would be cut short
# by the switch: wait for /health/busy to report none, up to HALO_BUSY_WAIT_SECONDS (default
# 300), then switch anyway. A live release without that endpoint (older) answers nothing
# usable and is not waited for. Hermes runs are not counted: they resume after a restart.
busy_count() {
    curl -fsS --max-time 5 http://127.0.0.1:3000/health/busy 2>/dev/null | python3 -c 'import json, sys
n = json.load(sys.stdin).get("busy")
if not isinstance(n, int) or isinstance(n, bool) or n < 0:
    sys.exit(1)
print(n)' 2>/dev/null
}
wait_until_idle() {
    limit=${HALO_BUSY_WAIT_SECONDS:-300}
    poll=${HALO_BUSY_POLL_SECONDS:-10}
    [ "$poll" -ge 1 ] || poll=1
    waited=0
    while n=$(busy_count) && [ "$n" -gt 0 ]; do
        if [ "$waited" -ge "$limit" ]; then
            echo "Still $n running after ${waited}s; switching anyway" >&2
            return 0
        fi
        [ "$waited" -gt 0 ] || echo "Waiting for $n running reply(s) to finish before switching" >&2
        sleep "$poll"
        waited=$((waited + poll))
    done
    [ "$waited" -eq 0 ] || echo "Running replies finished after ${waited}s" >&2
}
wait_until_idle
take_snapshot || { echo "Deployment stopped before switching: no database snapshot" >&2; exit 5; }
trap restore HUP INT TERM
pin "$target"
if up && live_ready "$id" "$sha"; then
    trap - HUP INT TERM
    echo "health=healthy version=$sha digest=$digest"
    prune_old "$id"
    prune_snapshots
else
    restore
fi
