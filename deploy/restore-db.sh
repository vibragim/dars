#!/usr/bin/env bash
# Вернуть базу из копии: deploy/restore-db.sh /var/backups/lectures-demo/before-ДАТА.dump
# Копия разворачивается в новую пустую базу и только целиком удачная встаёт на место
# рабочей. Поверх рабочей базы восстанавливать нельзя: то, чего в копии ещё не было,
# осталось бы, и следующее обновление не прошло бы (ADR 0022).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dump="${1:-}"
[ -s "$dump" ] || { echo 'Укажите файл копии: deploy/restore-db.sh /var/backups/lectures-demo/before-ДАТА.dump'; exit 1; }

compose() { "$here/compose.sh" "$@"; }
query() { compose exec -T postgres psql -U lectures -d postgres -v ON_ERROR_STOP=1 -qAt -c "$1" < /dev/null; }

fresh="lectures_restore"
old="lectures_old_$(date +%Y%m%d%H%M%S)"
stopped=()

# Прервали на полпути (Ctrl+C, оборвалась связь по SSH) или что-то не вышло, а база
# ещё прежняя, — сайт не должен остаться выключенным.
finish() {
  code=$?
  trap '' HUP INT TERM PIPE
  trap - EXIT
  set +e
  [ "$code" -ne 0 ] || exit 0
  case "$(query "SELECT count(*) FROM pg_database WHERE datname = '$old'")" in
    1) echo "База уже заменена, прежняя — под именем $old. Дальше: deploy/rollback.sh или deploy/up.sh" ;;
    0)
      query "DROP DATABASE IF EXISTS $fresh" > /dev/null 2>&1
      if [ ${#stopped[@]} -eq 0 ]; then
        echo 'База не заменена. Рабочая база прежняя, сайт работает как работал.'
      elif COMPOSE_PROFILES=import compose start "${stopped[@]}" > /dev/null 2>&1; then
        echo 'База не заменена. Рабочая база прежняя, сайт снова запущен.'
      else
        echo 'База не заменена, а сайт запустить не вышло. Запустите его: deploy/up.sh'
      fi ;;
    *) echo 'База не отвечает. Посмотрите deploy/compose.sh ps и запустите сайт: deploy/up.sh' ;;
  esac
  exit "$code"
}
trap finish EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# Развернуть копию можно и при работающем сайте: рабочую базу это не трогает.
query "DROP DATABASE IF EXISTS $fresh"
query "CREATE DATABASE $fresh OWNER lectures"
if ! compose exec -T postgres pg_restore -U lectures -d "$fresh" --no-owner --exit-on-error < "$dump"; then
  echo 'Копия не развернулась.'
  exit 1
fi

# Всё, что пишет в базу, на время замены остановлено.
for service in web media-worker notify-worker backup-worker import-worker; do
  [ -n "$(COMPOSE_PROFILES=import compose ps -q "$service" 2>/dev/null || true)" ] && stopped+=("$service")
done
[ ${#stopped[@]} -eq 0 ] || COMPOSE_PROFILES=import compose stop "${stopped[@]}"

# Обе замены имени — одной транзакцией: без базы сайт не останется.
swap="BEGIN; ALTER DATABASE lectures RENAME TO $old; ALTER DATABASE $fresh RENAME TO lectures; COMMIT;"
if ! query "$swap"; then
  echo 'Заменить базу не вышло: к ней кто-то ещё подключён.'
  exit 1
fi

echo "База восстановлена из $dump. Прежняя сохранена под именем $old."
echo 'Сайт остановлен. Запустите прежнюю версию: deploy/rollback.sh'
echo 'или текущую, она сама обновит базу: deploy/up.sh'
echo "Когда убедитесь, что всё хорошо, удалите прежнюю базу:"
echo "  deploy/compose.sh exec postgres dropdb -U lectures $old"
