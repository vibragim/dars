#!/usr/bin/env bash
# Складывать ночные копии в хранилище S3 у другого хостинга: deploy/backup-storage.sh
# Спрашивает адрес, имя хранилища и ключи, проверяет их и только потом записывает.
# Секретный ключ при вводе не виден и не попадает ни в историю команд, ни в журнал.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
export DEMO_ENV="${DEMO_ENV:-/etc/lectures-demo.env}"
compose() { "$here/compose.sh" "$@"; }
stop() { echo "$1" >&2; exit 1; }
[ -f "$DEMO_ENV" ] || stop "Нет файла настроек $DEMO_ENV: сайт здесь не установлен."

ask() { # имя, вопрос, что подходит
  local answer
  read -rp "$2: " answer
  [[ "$answer" =~ $3 ]] || stop 'Это значение не подходит. Ничего не изменено.'
  printf -v "$1" '%s' "$answer"
  export "${1?}"
}
echo 'Данные выдаёт хостинг хранилища, см. docs/operations.md.'
ask BACKUP_S3_ENDPOINT 'Адрес, например https://s3.ru-7.storage.selcloud.ru' '^https://[A-Za-z0-9.:-]+/?$'
ask BACKUP_S3_REGION 'Регион, например ru-7' '^[A-Za-z0-9-]{1,40}$'
ask BACKUP_S3_BUCKET 'Имя хранилища (бакета или контейнера)' '^[a-z0-9][a-z0-9.-]{1,62}$'
ask BACKUP_S3_ACCESS_KEY 'Ключ доступа (Access key)' '^[A-Za-z0-9_:.-]{3,200}$'
read -rsp 'Секретный ключ (Secret key), при вводе не виден: ' BACKUP_S3_SECRET_KEY
echo
# кавычка и обратная черта сломали бы файл настроек
[[ "$BACKUP_S3_SECRET_KEY" =~ ^[^\'\\[:space:]]{8,300}$ ]] || stop 'Это значение не подходит. Ничего не изменено.'
export BACKUP_S3_SECRET_KEY

keys=(BACKUP_S3_ENDPOINT BACKUP_S3_REGION BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY BACKUP_S3_SECRET_KEY)
pass=()
for key in "${keys[@]}"; do pass+=(-e "$key"); done
# только имена: значения docker берёт из окружения, в списке процессов их нет
compose exec -T "${pass[@]}" backup-worker node --import tsx scripts/backup-check.ts < /dev/null \
  || stop 'Хранилище не подошло, настройки не изменены.'

umask 077
tmp="$(mktemp "$DEMO_ENV.XXXXXX")"
awk '!/^BACKUP_S3_/' "$DEMO_ENV" > "$tmp"
for key in "${keys[@]}"; do printf "%s='%s'\n" "$key" "${!key}" >> "$tmp"; done
cp -p "$DEMO_ENV" "$DEMO_ENV.before-backup"
mv "$tmp" "$DEMO_ENV"
# значения из окружения важнее файла: дальше нужен только файл
unset "${keys[@]}"
compose up -d --wait --no-build --no-deps backup-worker

echo 'Делаю первую копию и проверяю её пробным восстановлением. Это может занять несколько минут.'
if ! compose exec -T backup-worker node --import tsx scripts/backup-worker.ts --now < /dev/null; then
  mv "$DEMO_ENV.before-backup" "$DEMO_ENV"
  compose up -d --wait --no-build --no-deps backup-worker || true
  stop 'Первая копия не удалась. Возвращены прежние настройки, копии снова лежат на этом сервере.'
fi
rm -f "$DEMO_ENV.before-backup"
echo 'Готово. Дальше копия делается сама каждую ночь в 3:00 по Москве.'
echo 'Сохраните отдельно файл настроек' "$DEMO_ENV:" 'без ключей из него копия базы не заменит сайт целиком.'
