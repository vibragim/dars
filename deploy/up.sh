#!/usr/bin/env bash
# Собрать и запустить сайт: deploy/up.sh --host <адрес> --profile <профиль> [--live]
# --live — настоящий сайт, без общего пароля (ADR 0027); без него — временный показ.
# Повторный запуск обновляет сайт; настройки, пароли и данные сохраняются.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
export DEMO_ENV="${DEMO_ENV:-/etc/lectures-demo.env}"
host='' profile='' live=''
# Для deploy/site.sh: по этому файлу программа-установщик видит, что происходит.
stage() { [ -z "${SITE_STEP_FILE:-}" ] || echo "$1" > "$SITE_STEP_FILE"; }
while [ $# -gt 0 ]; do
  case "$1" in
    --host) host="$2"; shift 2 ;;
    --profile) profile="$2"; shift 2 ;;
    --live) live=1; shift ;;
    *) echo "Неизвестный параметр: $1"; exit 1 ;;
  esac
done

# Профиль настоящего сайта в открытый код не входит (ADR 0035). Он лежит на сервере рядом
# с настройками, с теми же путями, что в коде, и добавляется к каждой новой версии.
own="${SITE_PROFILE_DIR:-${DEMO_ENV%.env}.profile}"
if [ -d "$own" ]; then
  cp -R "$own/." "$here/.."
  chmod -R a+rX "$here/../profiles" "$here/../apps/web/public/site"
fi
current="$profile"
[ ! -f "$DEMO_ENV" ] || current="$(sed -n "s/^SITE_PROFILE='\(.*\)'$/\1/p" "$DEMO_ENV")"
if [ -n "$current" ] && [ ! -f "$here/../profiles/$current/profile.json" ]; then
  echo "Профиля «$current» нет ни в коде, ни в $own. Сайт не тронут."
  echo "Положите туда profiles/$current и apps/web/public/site/<картинки> (deploy/README.md)."
  exit 1
fi

if [ ! -f "$DEMO_ENV" ]; then
  [ -n "$host" ] && [ -n "$profile" ] || { echo 'Первый запуск: укажите --host и --profile'; exit 1; }
  umask 077
  # Одинарные кавычки: в хэше есть знаки $.
  cat > "$DEMO_ENV.new" <<EOF
SITE_HOST='$host'
SITE_PROFILE='$profile'
POSTGRES_PASSWORD='$(openssl rand -hex 24)'
AUTH_SECRET='$(openssl rand -hex 48)'
S3_ACCESS_KEY='$(openssl rand -hex 12)'
S3_SECRET_KEY='$(openssl rand -hex 24)'
YOUTUBE_API_KEY=''
EOF
  if [ -n "$live" ]; then
    # Почты ещё нет: письма не дойдут, поэтому регистрация и сброс пароля закрыты.
    # Их открывает deploy/site.sh, когда пробное письмо ушло.
    cat >> "$DEMO_ENV.new" <<EOF
SITE_MODE='live'
DEMO_DISABLED_PATHS='/auth/register /api/auth/register /auth/forgot /api/auth/password/forgot'
EOF
  else
    password="$(openssl rand -hex 6)"
    hash="$(docker run --rm caddy:2.11-alpine caddy hash-password --plaintext "$password")"
    cat >> "$DEMO_ENV.new" <<EOF
DEMO_USER='demo'
DEMO_PASSWORD='$password'
DEMO_PASSWORD_HASH='$hash'
DEMO_COOKIE='$(openssl rand -hex 32)'
EOF
  fi
  mv "$DEMO_ENV.new" "$DEMO_ENV"
fi

[ -f "$here/../apps/web/scripts/import-worker.ts" ] && export COMPOSE_PROFILES=import
# Отпечаток кода, который войдёт в образы (то же, что пропускает .dockerignore).
CODE_HASH="$(cd "$here/.." && find . \( -name .git -o -name .github -o -name node_modules -o -name .next \
  -o -name coverage -o -path ./docs \) -prune -o -type f ! -name '*.md' ! -name '*.tsbuildinfo' \
  ! -path ./.env ! -path './.env.*' -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum | cut -c1-32)"
export CODE_HASH
# Для возврата (deploy/rollback.sh) у образов две метки: current — что запустилось в
# последний раз, previous — что было до этого. Метка current держит образ и во время
# сборки: иначе новый забирает его имя, и Docker 29 (containerd) старый удаляет.
images='app media backup'
image() { docker image inspect "lectures-demo-$1" > /dev/null 2>&1; }
running="$("$here/compose.sh" ps -q web 2>/dev/null || true)"
# current станет previous, только если сайт жив (иначе удачную версию затёрла бы
# неудачная) и код другой (повторный запуск ради настройки прежнюю версию не меняет).
replace=''
if [ -n "$running" ] && [ "$(docker inspect -f '{{.State.Health.Status}}' "$running")" = healthy ]; then
  if [ "$(docker inspect -f '{{index .Config.Labels "lectures.code"}}' "$running")" != "$CODE_HASH" ]; then
    replace=1
  fi
  # сайт поставлен до появления метки current
  for name in $images; do
    if ! image "$name:current" && image "$name:latest"; then
      docker tag "lectures-demo-$name:latest" "lectures-demo-$name:current"
    fi
  done
fi

APP_VERSION="$(date +%Y%m%d%H%M%S)"
export APP_VERSION
stage build
# Сборка качает много пакетов: из-за одного обрыва связи начинать заново не нужно.
"$here/compose.sh" build || { sleep 15; "$here/compose.sh" build; }
stage backup

# Копия базы перед миграциями; без неё не обновляем. Есть том с данными — есть что
# копировать, даже если сайт остановлен (compose.sh down): тогда сначала поднимаем базу.
data="$(docker volume ls -q --filter "label=com.docker.compose.project=${COMPOSE_PROJECT_NAME:-lectures-demo}" \
  --filter label=com.docker.compose.volume=pgdata)"
if [ -n "$data" ]; then
  if [ -z "$("$here/compose.sh" ps -q --status running postgres)" ]; then
    "$here/compose.sh" up -d --wait postgres
  fi
  if [ -z "$running" ]; then
    echo 'Сайт был остановлен: deploy/rollback.sh вернёт не последнюю версию, а ту, что была до неё.'
  fi
  dumps="${DEMO_BACKUPS:-/var/backups/lectures-demo}"
  (
    umask 077
    mkdir -p "$dumps"
    "$here/compose.sh" exec -T postgres pg_dump -U lectures -Fc lectures > "$dumps/.new"
    mv "$dumps/.new" "$dumps/before-$APP_VERSION.dump"
  )
  # Две недели храним все: после нескольких неудачных попыток подряд копия базы до
  # первой из них нужна больше всего. Три последние — всегда.
  ls -1t "$dumps"/before-*.dump | tail -n +4 | xargs -r -I{} find {} -mtime +13 -delete
  echo "Копия базы перед обновлением: $dumps/before-$APP_VERSION.dump"
fi

# Ключи связи «вопрос → автор» (ADR 0018) создаются один раз; закрытый получает
# только notify-worker. Новая пара не открыла бы конверты уже заданных вопросов,
# поэтому, если в файле одна строка из двух, останавливаемся, а не создаём пару.
count() { grep -c "^$1=" "$DEMO_ENV" || true; }
keys_found="$(count QUESTION_AUTHOR_PUBLIC_KEY)$(count QUESTION_AUTHOR_PRIVATE_KEY)"
if [ "$keys_found" = 00 ]; then
  # без сети и без журнала Docker: ключи не должны остаться в логах
  keys="$(docker run --rm --network none --log-driver none lectures-demo-app \
    node --import tsx scripts/question-keys.ts)"
  public="$(printf '%s\n' "$keys" | sed -n 's/^QUESTION_AUTHOR_PUBLIC_KEY=\(qpk1_[A-Za-z0-9_-]\{43\}\)$/\1/p')"
  private="$(printf '%s\n' "$keys" | sed -n 's/^QUESTION_AUTHOR_PRIVATE_KEY=\(qsk1_[A-Za-z0-9_-]\{43\}\)$/\1/p')"
  [ -n "$public" ] && [ -n "$private" ] || { echo 'Не удалось создать ключи вопросов'; exit 1; }
  # файл мог кончаться без перевода строки: ключ не должен приклеиться к последней строке
  [ -z "$(tail -c 1 "$DEMO_ENV")" ] || echo >> "$DEMO_ENV"
  printf "QUESTION_AUTHOR_PUBLIC_KEY='%s'\nQUESTION_AUTHOR_PRIVATE_KEY='%s'\n" "$public" "$private" >> "$DEMO_ENV"
  unset keys public private
elif [ "$keys_found" != 11 ]; then
  echo "В $DEMO_ENV нужны обе строки QUESTION_AUTHOR_PUBLIC_KEY и QUESTION_AUTHOR_PRIVATE_KEY, по одной."
  echo 'Верните недостающую из копии файла: новая пара не откроет конверты уже заданных вопросов.'
  exit 1
fi

# Ключи push (ADR 0020) тоже создаются один раз: с новой парой подписки браузеров
# перестанут работать, и слушателям придётся включать push заново. Закрытый ключ
# получает только notify-worker, сайту и браузерам нужен открытый.
push_found="$(count PUSH_VAPID_PUBLIC_KEY)$(count PUSH_VAPID_PRIVATE_KEY)"
if [ "$push_found" = 00 ]; then
  keys="$(docker run --rm --network none --log-driver none lectures-demo-app \
    node --import tsx scripts/push-keys.ts)"
  public="$(printf '%s\n' "$keys" | sed -n 's/^PUSH_VAPID_PUBLIC_KEY=\(B[A-Za-z0-9_-]\{86\}\)$/\1/p')"
  private="$(printf '%s\n' "$keys" | sed -n 's/^PUSH_VAPID_PRIVATE_KEY=\([A-Za-z0-9_-]\{43\}\)$/\1/p')"
  [ -n "$public" ] && [ -n "$private" ] || { echo 'Не удалось создать ключи push'; exit 1; }
  [ -z "$(tail -c 1 "$DEMO_ENV")" ] || echo >> "$DEMO_ENV"
  printf "PUSH_VAPID_PUBLIC_KEY='%s'\nPUSH_VAPID_PRIVATE_KEY='%s'\n" "$public" "$private" >> "$DEMO_ENV"
  unset keys public private
elif [ "$push_found" != 11 ]; then
  echo "В $DEMO_ENV нужны обе строки PUSH_VAPID_PUBLIC_KEY и PUSH_VAPID_PRIVATE_KEY, по одной."
  echo 'Верните недостающую из копии файла. Или удалите обе: up.sh создаст новую пару, но push'
  echo 'придётся включить заново всем, кто его уже включил.'
  exit 1
fi

# Только теперь: сборка или копия базы могли не удаться, и тогда всё остаётся как было.
if [ -n "$replace" ]; then
  for name in $images; do
    if image "$name:current"; then
      docker tag "lectures-demo-$name:current" "lectures-demo-$name:previous"
    fi
  done
fi

stage start
"$here/compose.sh" up -d --wait --remove-orphans web media-worker notify-worker backup-worker \
  caddy mailpit \
  ${COMPOSE_PROFILES:+import-worker}
for name in $images; do docker tag "lectures-demo-$name:latest" "lectures-demo-$name:current"; done
docker image prune -f > /dev/null

value() { sed -n "s/^$1='\(.*\)'$/\1/p" "$DEMO_ENV"; }
echo
echo "Сайт:   https://$(value SITE_HOST)"
if [ -z "$(value SITE_MODE)" ]; then
  echo "Логин:  $(value DEMO_USER)"
  echo "Пароль: $(value DEMO_PASSWORD)"
fi
