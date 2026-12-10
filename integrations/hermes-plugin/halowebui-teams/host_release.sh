#!/bin/sh
# Serialize the board's script selection, deploy, verification and atomic promotion
# with manual host releases. FD 9 survives a gateway restart while the child runs.
set -eu
host=$1 mode=$2 sha=$3
repo=${HALO_DEPLOY_REPO:?}
export HALO_SOURCE_DIR="$repo"
export HALO_COMPOSE_DIR="${HALO_COMPOSE_DIR:-$(dirname "$host")}"
cd "$HALO_COMPOSE_DIR"
exec 9>.deploy.lock
flock -x 9
version() {
    docker container inspect --format '{{range .Config.Env}}{{println .}}{{end}}' halowebui |
        sed -n 's/^WEBUI_BUILD_VERSION=//p'
}
live=$(version)
case "$mode" in deploy|verify) :;; *) exit 3;; esac
valid_sha() {
    case "$1" in *[!0-9a-f]*) return 1;; esac
    [ "${#1}" -eq 40 ]
}
valid_sha "$live" && valid_sha "$sha" || { echo "Cannot identify the running or target release" >&2; exit 3; }
if [ "$sha" != "$live" ] && git -C "$repo" merge-base --is-ancestor "$sha" "$live"; then
    # Even historical entries which predate /health/ready must not relax this check.
    # This path never runs or installs the older script, even on a failed DB probe.
    [ "$(docker container inspect --format '{{.State.Health.Status}}' halowebui)" = healthy ] &&
        curl -fsS --max-time 10 http://127.0.0.1:3000/health >/dev/null &&
        body=$(curl -fsS --max-time 10 http://127.0.0.1:3000/health/ready) &&
        printf '%s' "$body" | python3 -c 'import json,sys; sys.exit(json.load(sys.stdin).get("database") != "ok")' &&
        [ "$(version)" = "$live" ] ||
        { echo "Live $live (includes $sha) is not ready" >&2; exit 1; }
    echo "health=healthy version=$live (includes $sha)"
    echo 'HALO_RELEASE_ALREADY_CONTAINED'
    exit 0
fi
git -C "$repo" merge-base --is-ancestor "$live" "$sha" ||
    { echo "Rejected stale, unknown or unrelated release: $sha (live $live)" >&2; exit 3; }

# Stage in the host directory so promotion is a single rename. Never run a script
# from the mutable working tree, and never promote a script after an unsuccessful switch.
tmp=$(mktemp "${host}.stage.XXXXXX")
trap 'rm -f "$tmp"' EXIT
selected=$host
if git -C "$repo" cat-file -e "$sha:scripts/deploy.sh" 2>/dev/null; then
    git -C "$repo" show "$sha:scripts/deploy.sh" > "$tmp"
    if grep -qxF '# halo-board-lock-v1' "$tmp"; then selected=$tmp; fi
fi
# An older target may use the newer installed implementation. If both entries
# predate lock handoff, fail closed rather than unlock between the check and switch.
grep -qxF '# halo-board-lock-v1' "$selected" ||
    { echo "No lock-aware deploy.sh; install the reviewed host entry before retrying" >&2; exit 3; }
case "$mode" in
    verify) sh "$selected" --board-locked --verify "$sha";;
    deploy) sh "$selected" --board-locked "$sha";;
    *) exit 3;;
esac
# Also reconciles a gateway interruption after the switch but before promotion.
if [ "$mode" = deploy ] && [ "$selected" = "$tmp" ] && ! cmp -s "$tmp" "$host"; then
    chmod 755 "$tmp"
    mv -f "$tmp" "$host"
    echo "Installed scripts/deploy.sh from $sha"
fi
