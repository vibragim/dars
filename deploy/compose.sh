#!/usr/bin/env bash
# docker compose с настройками сайта: deploy/compose.sh ps, logs web, down …
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
env_file="${DEMO_ENV:-/etc/lectures-demo.env}"
# Опечатка в режиме не должна открыть показ без пароля.
case "$(grep -E '^[[:space:]]*(export[[:space:]]+)?SITE_MODE\b' "$env_file" || true)" in
  "SITE_MODE='live'") ;;
  '' | "SITE_MODE=''")
    # Показ без общего пароля не запускаем. Проверка здесь, а не в compose.yml: вложенное
    # ${A:-${B:?}} Docker Compose 2.40 (Ubuntu 24.04) считает ошибкой, даже когда A задано.
    for name in DEMO_USER DEMO_PASSWORD_HASH DEMO_COOKIE; do
      grep -qE "^[[:space:]]*(export[[:space:]]+)?$name=['\"]?[^'\"[:space:]]" "$env_file" ||
        { echo "В $env_file нужен $name" >&2; exit 1; }
    done
    ;;
  *) echo "SITE_MODE в $env_file: бывает только 'live' или ''" >&2; exit 1 ;;
esac
CADDYFILE_HASH="$(cat "$here"/Caddyfile* | sha256sum | cut -c1-16)"
export CADDYFILE_HASH
unset SITE_MODE
exec docker compose --env-file "$env_file" -f "$here/compose.yml" "$@"
