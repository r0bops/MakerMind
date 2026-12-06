#!/usr/bin/env bash
set -euo pipefail

# This script is installed outside the repository as the forced SSH command.
if [[ -v SSH_ORIGINAL_COMMAND ]]; then
  [[ $# == 0 && $SSH_ORIGINAL_COMMAND =~ ^deploy\ ([a-f0-9]{40})$ ]] || {
    echo 'Expected deploy and a full Git revision' >&2
    exit 2
  }
  revision=${BASH_REMATCH[1]}
else
  [[ $# == 1 && $1 =~ ^[a-f0-9]{40}$ ]] || {
    echo 'Pass a full Git revision' >&2
    exit 2
  }
  revision=$1
fi

cd /srv/makermind
state=/var/lib/makermind
install -d -m 0755 "$state"
exec 9>"$state/deploy.lock"
flock 9

git fetch --no-tags origin refs/heads/main:refs/remotes/origin/main
main_revision=$(git rev-parse refs/remotes/origin/main)
if [[ $revision != "$main_revision" ]]; then
  echo "Skipping ${revision:0:12}. Current main is ${main_revision:0:12}."
  exit 0
fi
previous=
if [[ -f "$state/deployed-sha" ]]; then
  read -r previous < "$state/deployed-sha"
fi

compose() {
  local -a files=(-f compose.yaml)
  if [[ -f deploy/vps/compose.vps.yaml ]]; then files+=(-f deploy/vps/compose.vps.yaml); fi
  MAKERMIND_DEPLOY_SHA="$release" docker compose --project-name makermind \
    --env-file /etc/makermind/vps.env "${files[@]}" -f /etc/makermind/compose.vps.yaml "$@"
}

smoke() {
  curl --fail --silent --show-error --max-time 12 -o /dev/null http://127.0.0.1:3107/desk || return 1
  if [[ -f packages/decision/desk-evaluation-worker.mjs ]]; then
    for attempt in {1..12}; do
      if curl -fsS --max-time 5 http://127.0.0.1:3107/api/desk/evaluations | python3 -c 'import json,sys; sys.exit(json.load(sys.stdin).get("online") is not True)'; then return 0; fi
      sleep 2
    done
    return 1
  fi
}

git switch --detach "$revision"
release=$revision
if ! compose build --pull ledger dashboard; then
  if [[ -n "$previous" ]]; then git switch --detach "$previous"; fi
  exit 1
fi

if compose up -d --no-build --wait --wait-timeout 120 dashboard && smoke; then
  printf '%s\n' "$revision" > "$state/deployed-sha.new"
  chmod 0644 "$state/deployed-sha.new"
  mv "$state/deployed-sha.new" "$state/deployed-sha"
  printf 'Deployed %s\n' "$revision"
  exit 0
fi

compose logs --tail 60 dashboard ledger >&2 || true
if [[ -n "$previous" && "$previous" != "$revision" ]]; then
  echo "Restoring $previous" >&2
  git switch --detach "$previous"
  release=$previous
  compose up -d --no-build --wait --wait-timeout 120 dashboard
  smoke
fi
exit 1
