#!/usr/bin/env bash
# Вернуть версию сайта, которая работала до последнего обновления: deploy/rollback.sh
# Данные не трогает. Если старому коду мешает новая база, см. deploy/README.md.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
export DEMO_ENV="${DEMO_ENV:-/etc/lectures-demo.env}"
docker image inspect lectures-demo-app:previous > /dev/null 2>&1 \
  || { echo 'Прежней версии нет: обновлений ещё не было'; exit 1; }
services='web media-worker'
docker tag lectures-demo-app:previous lectures-demo-app:latest
for name in media backup; do
  if docker image inspect "lectures-demo-$name:previous" > /dev/null 2>&1; then
    docker tag "lectures-demo-$name:previous" "lectures-demo-$name:latest"
  fi
done
docker image inspect lectures-demo-backup:previous > /dev/null 2>&1 && services="$services backup-worker"
# письма об ответах (ADR 0018) — из образа сайта; в версиях до вопросов этой службы нет
if docker run --rm --network none --log-driver none --entrypoint test lectures-demo-app:previous \
  -f scripts/notify-worker.ts; then
  services="$services notify-worker"
fi
if [ -n "$("$here/compose.sh" --profile import ps -aq import-worker)" ]; then
  export COMPOSE_PROFILES=import
  services="$services import-worker"
fi
# --no-deps: миграции и начальные данные прежней версии заново не запускаем
# shellcheck disable=SC2086
"$here/compose.sh" up -d --wait --no-build --no-deps --force-recreate $services
# Неудачный запуск новой версии мог остановиться, уже убрав прежний Caddy: без него сайт недоступен.
"$here/compose.sh" up -d --wait --no-build --no-deps caddy mailpit
# теперь работает она: следующее обновление запомнит для возврата её, а не сломанную
for name in app media backup; do
  if docker image inspect "lectures-demo-$name:previous" > /dev/null 2>&1; then
    docker tag "lectures-demo-$name:previous" "lectures-demo-$name:current"
  fi
done
echo 'Работает прежняя версия'
