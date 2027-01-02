#!/usr/bin/env bash
# Сделать из сайта показа настоящий, на этом же сервере (ADR 0032):
#   deploy/go-live.sh --email почта_преподавателя
# Материалы, картинки, настройки и ключи остаются. Исчезают временные входы admin и
# student, снова нужен код из приложения, общий пароль и заглушка показа отключаются.
# В конце печатает одноразовую ссылку: по ней преподаватель сам задаёт пароль.
# Регистрация остаётся закрытой, пока не подключена почта.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
export DEMO_ENV="${DEMO_ENV:-/etc/lectures-demo.env}"
export COMPOSE_PROFILES=import
compose() { "$here/compose.sh" "$@"; }
value() { sed -n "s/^$1='\(.*\)'$/\1/p" "$DEMO_ENV"; }
stop() { echo "$1" >&2; exit 1; }

email=''
while [ $# -gt 0 ]; do
  case "$1" in
    --email) email="${2:-}"; shift $(($# > 1 ? 2 : 1)) ;;
    *) stop "Неизвестный параметр: $1" ;;
  esac
done
[[ "$email" =~ ^[^[:space:]\<\>\"\']{1,64}@[^[:space:]\<\>\"\']+\.[^[:space:]\<\>\"\']{2,}$ ]] \
  || stop 'Укажите настоящую почту преподавателя: deploy/go-live.sh --email адрес@почты'
[ -f "$DEMO_ENV" ] || stop "Нет файла настроек $DEMO_ENV: сайт здесь не установлен."
[ -f "$here/Caddyfile.live" ] || stop 'В этой версии нет режима настоящего сайта. Сначала обновите сайт: deploy/up.sh.'
[ "$(value SITE_MODE)" != live ] || stop 'Сайт уже настоящий. Новая ссылка преподавателю: scripts/create-owner.ts (deploy/README.md).'
[ -n "$(compose ps -q --status running web)" ] || stop 'Сайт не запущен. Сначала: deploy/up.sh.'
# без этого файла в образе работает прежний код: копия на диске новее сайта
compose exec -T web test -f scripts/go-live.ts < /dev/null || stop 'Код новее, чем запущенный сайт. Сначала: deploy/up.sh.'

echo "Сайт https://$(value SITE_HOST) станет настоящим: входы admin и student исчезнут."
echo "Преподаватель будет входить с адресом $email и кодом из приложения."
read -rp 'Продолжить? Напишите да: ' answer
[ "$answer" = да ] || stop 'Ничего не изменено.'

umask 077
stamp="$(date +%Y%m%d%H%M%S)"
dumps="${DEMO_BACKUPS:-/var/backups/lectures-demo}"
mkdir -p "$dumps"
# не before-*: такие up.sh со временем удаляет
compose exec -T postgres pg_dump -U lectures -Fc lectures > "$dumps/.new" < /dev/null
mv "$dumps/.new" "$dumps/demo-$stamp.dump"
cp -p "$DEMO_ENV" "$dumps/demo-$stamp.env"
echo "Копия базы и настроек показа: $dumps/demo-$stamp.dump и .env"

# Сначала убираем простые пароли, потом открываем кабинет наружу, а не наоборот.
compose exec -T web node --import tsx scripts/go-live.ts < /dev/null

tmp="$(mktemp "$DEMO_ENV.XXXXXX")"
awk '!/^(SITE_MODE|DEMO_LOGIN_DOMAIN|DEMO_DISABLED_PATHS|DEMO_PRIVATE_PATHS)=/' "$DEMO_ENV" > "$tmp"
cat >> "$tmp" <<EOF
SITE_MODE='live'
DEMO_DISABLED_PATHS='/auth/register /api/auth/register /auth/forgot /api/auth/password/forgot'
EOF
mv "$tmp" "$DEMO_ENV"
if ! compose up -d --wait --no-build web media-worker notify-worker backup-worker import-worker caddy mailpit; then
  cp -p "$dumps/demo-$stamp.env" "$DEMO_ENV"
  compose up -d --wait --no-build web caddy || true
  stop 'С новыми настройками сайт не запустился, настройки возвращены. Временные входы уже убраны. Посмотрите deploy/compose.sh logs web caddy и запустите сценарий снова.'
fi

echo
echo 'Сайт стал настоящим. Ссылку откройте на устройстве преподавателя:'
compose exec -T web node --import tsx scripts/create-owner.ts --email "$email" < /dev/null
echo
echo 'Дальше: подключите почту и свой домен в программе-установщике, затем в кабинете'
echo 'заполните «Настройки → Персональные данные». После этого откроется регистрация.'
