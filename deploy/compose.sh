#!/usr/bin/env bash
# docker compose с настройками сайта: deploy/compose.sh ps, logs web, down …
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
env_file="${DEMO_ENV:-/etc/lectures-demo.env}"
# Опечатка в режиме не должна открыть показ без пароля.
case "$(grep -E '^[[:space:]]*(export[[:space:]]+)?SITE_MODE\b' "$env_file" || true)" in
  '' | "SITE_MODE=''" | "SITE_MODE='live'") ;;
  *) echo "SITE_MODE в $env_file: бывает только 'live' или ''" >&2; exit 1 ;;
esac
CADDYFILE_HASH="$(cat "$here"/Caddyfile* | sha256sum | cut -c1-16)"
export CADDYFILE_HASH
unset SITE_MODE
exec docker compose --env-file "$env_file" -f "$here/compose.yml" "$@"
