#!/bin/sh
# Deploy the digest published by the successful main workflow for this commit.
set -eu
repo=${HALO_SOURCE_DIR:-/root/HaloWebUI}
cd "${HALO_COMPOSE_DIR:-/root/halowebui}"
image=dylanha009/halowebui
verify=false
if [ "${1:-}" = --verify ]; then verify=true; shift; fi
case "${1:-}" in ''|*[!0-9a-f]*) echo "expected commit prefix" >&2; exit 1;; esac
[ "${#1}" -ge 7 ]
sha=$(git -C "$repo" rev-parse --verify "$1^{commit}")
exec 9>.deploy.lock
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
    printf '%s\nservices:\n  halowebui:\n    image: %s\n' "$marker" "$1" > "$tmp/override"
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
# Only this repository's images: other services keep their own rollback images.
# An older release is pulled again by its CI digest (AGENTS.md).
prune_old() {
    docker image ls --no-trunc --format '{{.ID}}' "$image" | sort -u | while read -r old; do
        [ "$old" = "$1" ] || docker image rm -f "$old" >/dev/null 2>&1 || echo "kept $old (in use)" >&2
    done
}

previous=$(docker container inspect --format '{{.Image}}' halowebui)
old_sha=$(version container halowebui)
# A newer live release already contains this commit: nothing to switch (and never go back).
if [ -n "$old_sha" ] && [ "$old_sha" != "$sha" ] &&
    git -C "$repo" merge-base --is-ancestor "$sha" "$old_sha" 2>/dev/null; then
    healthy "$previous" "$old_sha" && curl -fsS http://127.0.0.1:3000/health >/dev/null ||
        { echo "Live $old_sha (includes $sha) is not healthy" >&2; exit 1; }
    echo "health=healthy version=$old_sha (includes $sha)"
    exit 0
fi
[ -n "$old_sha" ] && git -C "$repo" merge-base --is-ancestor "$old_sha" "$sha" || {
    echo "Rejected stale or unrelated release: $sha (live $old_sha)" >&2
    exit 3
}
run=$(gh api "repos/AceDylan/HaloWebUI/actions/workflows/docker-image.yml/runs?branch=main&event=push&status=success&head_sha=$sha&per_page=1" \
    --jq '.workflow_runs[0].id // empty')
[ -n "$run" ] || { echo "No successful CI for $sha" >&2; exit 1; }
gh run download "$run" -R AceDylan/HaloWebUI -n "image-$sha" -D "$tmp"
digest=$(cat "$tmp/digest")
printf '%s\n' "$digest" | grep -Eq '^sha256:[0-9a-f]{64}$'
target="$image@$digest"
if "$verify"; then
    id=$(docker image inspect --format '{{.Id}}' "$target")
    [ "$previous" = "$id" ] && [ "$old_sha" = "$sha" ] && healthy "$id" "$sha" &&
        curl -fsS http://127.0.0.1:3000/health >/dev/null
    exit $?
fi
docker pull -q "$target"
[ "$(version image "$target")" = "$sha" ] || { echo "VERSION MISMATCH before switch" >&2; exit 3; }
id=$(docker image inspect --format '{{.Id}}' "$target")
rollback="$image:rollback-$old_sha"
docker image tag "$previous" "$rollback"
# Keep the previous exact digest if the prior deployment already pinned one.
old_ref=$(docker container inspect --format '{{.Config.Image}}' halowebui)
case "$old_ref" in "$image"@sha256:*) rollback="$old_ref";; esac
restore() {
    trap - HUP INT TERM
    pin "$rollback"
    if up && healthy "$previous" "$old_sha"; then
        echo "Rollback healthy: $old_sha" >&2
        exit 2
    fi
    echo "ROLLBACK FAILED for $old_sha ($previous)" >&2
    exit 4
}
trap restore HUP INT TERM
pin "$target"
if up && healthy "$id" "$sha"; then
    trap - HUP INT TERM
    echo "health=healthy version=$sha digest=$digest"
    prune_old "$id"
else
    restore
fi
