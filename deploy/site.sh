#!/usr/bin/env bash
# Сторона сервера для программы-установщика (apps/installer, ADR 0027). Можно запускать
# и руками, от root. Программа кладёт этот файл в /var/lib/lectures-site и вызывает:
#   check           подходит ли сервер; ничего не меняет
#   start ЗАДАЧА    install, update, domain, mail или rollback — в фоне, связь может оборваться
#   status          что стоит и чем занята задача
#   log             последние строки журнала
#   owner-link      одноразовая ссылка для входа преподавателя
#   backup          копия базы и ключей сайта в stdout (tar.gz)
# Ответы — строки КЛЮЧ=значение. Настройки приходят в stdin строками КЛЮЧ=base64, поэтому
# паролей нет ни в командной строке, ни в журнале. Причины отказа — короткие слова,
# по-русски их объясняет программа.
set -euo pipefail
export LC_ALL=C.UTF-8

APP_DIR="${SITE_APP_DIR:-/opt/lectures-demo}"
STATE="${SITE_STATE_DIR:-/var/lib/lectures-site}"
export DEMO_ENV="${DEMO_ENV:-/etc/lectures-demo.env}"
PROJECT=lectures-demo

say() { printf '%s=%s\n' "$1" "$2"; }
value() { [ ! -f "$DEMO_ENV" ] || sed -n "s/^$1='\(.*\)'$/\1/p" "$DEMO_ENV"; }
compose() { COMPOSE_PROFILES=import "$APP_DIR/deploy/compose.sh" "$@"; }

# Настройки от программы: читаем только известные ключи и только в переменные.
declare -A input=()
read_input() {
  local line key
  while IFS= read -r line; do
    key="${line%%=*}"
    [[ "$key" =~ ^[A-Z_]{1,32}$ ]] || continue
    input[$key]="$(printf '%s' "${line#*=}" | base64 -d)"
  done
}
valid() {
  [[ "${input[$1]:-}" =~ $2 ]] && return 0
  [ -z "${SITE_STEP_FILE:-}" ] || fail "bad_$1"
  say ERROR "bad_$1"
  exit 2
}
HOST_RE='^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$'
IP_RE='^([0-9]{1,3}\.){3}[0-9]{1,3}$'
MAIL_RE='^[^[:space:]<>"'\'']{1,64}@[^[:space:]<>"'\'']{3,190}$'

# Строка в файле настроек сайта: заменить или добавить. Кавычка сломала бы файл.
set_env() {
  local key="$1" new="$2" tmp
  case "$new" in *"'"* | *$'\n'*) return 1 ;; esac
  tmp="$(mktemp "$DEMO_ENV.XXXXXX")"
  chmod 600 "$tmp"
  # awk заодно ставит перевод строки в конце, если его не было
  awk -v key="$key=" 'index($0, key) != 1' "$DEMO_ENV" > "$tmp"
  printf "%s='%s'\n" "$key" "$new" >> "$tmp"
  mv "$tmp" "$DEMO_ENV"
}

# none — чисто, live — наш сайт, demo — временный показ, orphan — данные без настроек.
site_state() {
  if [ -f "$DEMO_ENV" ]; then
    if [ "$(value SITE_MODE)" = live ]; then echo live; else echo demo; fi
  elif command -v docker > /dev/null && docker volume inspect "${PROJECT}_pgdata" > /dev/null 2>&1; then
    echo orphan
  else
    echo none
  fi
}

running() { [ -f "$STATE/lock" ] && ! flock -n "$STATE/lock" true; }

port_owner() { ss -Hltnp "sport = :$1" 2>/dev/null | sed -n 's/.*users:(("\([^"]*\)".*/\1/p' | head -1; }

check() {
  local os version ram disk state port owner virt found=''
  # shellcheck disable=SC1091
  os="$(. /etc/os-release 2>/dev/null && echo "${ID:-}")"
  # shellcheck disable=SC1091
  version="$(. /etc/os-release 2>/dev/null && echo "${VERSION_ID:-}")"
  ram="$(awk '/^MemTotal/ { print int($2 / 1024) }' /proc/meminfo)"
  disk="$(df -Pm /var/lib | awk 'NR == 2 { print $4 }')"
  state="$(site_state)"
  virt="$(systemd-detect-virt --container 2>/dev/null || true)"
  say OS "$os $version"
  say RAM "$ram"
  say DISK "$disk"
  say STATE "$state"
  [ ! -f "$STATE/job" ] || say USED yes
  case "$os $version" in 'ubuntu 22.04' | 'ubuntu 24.04') ;; *) found="$found os" ;; esac
  case "$(uname -m)" in x86_64 | aarch64) ;; *) found="$found arch" ;; esac
  case "$virt" in openvz | lxc | lxc-libvirt) found="$found container" ;; esac
  [ "$ram" -ge 1800 ] || found="$found ram"
  case "$state" in
    demo | orphan) found="$found $state" ;;
    none)
      [ "$disk" -ge 12000 ] || found="$found disk"
      for port in 80 443; do
        [ -z "$(ss -Hltn "sport = :$port" 2>/dev/null)" ] && continue
        owner="$(port_owner "$port")"
        found="$found port$port"
        say "PORT${port}_OWNER" "${owner:-?}"
      done ;;
  esac
  say PROBLEMS "${found# }"
}

# --- Задачи в фоне ---------------------------------------------------------

step() { echo "$1" > "$STATE/step"; echo "== $1 $(date -Is)"; }
fail() { echo "$1" > "$STATE/error"; exit 1; }

start() {
  local job="$1"
  case "$job" in install | update | domain | mail | rollback) ;; *) say ERROR job; exit 2 ;; esac
  umask 077
  mkdir -p "$STATE"
  # Вторую задачу поверх первой не запускаем: программа увидит первую через status.
  if running; then say ERROR busy; exit 3; fi
  cat > "$STATE/input"
  rm -f "$STATE/error" "$STATE/step"
  echo running > "$STATE/result"
  echo "$job" > "$STATE/job"
  : > "$STATE/log"
  setsid nohup bash "$STATE/site.sh" job "$job" < /dev/null >> "$STATE/log" 2>&1 &
  # дождаться, пока задача возьмёт замок: иначе первый status решит, что она прервалась
  for _ in $(seq 50); do
    { running || [ "$(cat "$STATE/result")" != running ]; } && break
    sleep 0.1
  done
  say STARTED "$job"
}

job() {
  local job="$1"
  exec 9> "$STATE/lock"
  # status на мгновение берёт тот же замок, поэтому немного ждём
  flock -w 10 9 || exit 3
  trap 'code=$?; rm -f "$STATE/input"
    if [ "$code" = 0 ]; then echo ok > "$STATE/result"; else
      [ -s "$STATE/error" ] || cp "$STATE/step" "$STATE/error" 2>/dev/null || echo other > "$STATE/error"
      echo fail > "$STATE/result"
    fi' EXIT
  read_input < "$STATE/input"
  rm -f "$STATE/input"
  export SITE_STEP_FILE="$STATE/step"
  # замок держит только сама задача, а не службы, которые она запустит
  "job_$job" 9>&-
}

# Новый код встаёт на место старого целиком; прежний остаётся рядом, в .prev.
unpack() {
  step unpack
  rm -rf "$APP_DIR.new"
  mkdir -p "$APP_DIR.new"
  tar -xzf "$STATE/site.tar.gz" -C "$APP_DIR.new" --no-same-owner
  chmod 755 "$APP_DIR.new"
  chmod 755 "$APP_DIR.new"/deploy/*.sh
  [ -f "$APP_DIR.new/deploy/up.sh" ] || fail archive
  if [ -d "$APP_DIR" ]; then
    rm -rf "$APP_DIR.prev"
    mv "$APP_DIR" "$APP_DIR.prev"
  fi
  mv "$APP_DIR.new" "$APP_DIR"
  rm -f "$STATE/site.tar.gz"
}

# Версию записываем, только когда она заработала: по ней программа предлагает обновить.
installed() { cp "$APP_DIR/VERSION" "$STATE/version"; }

# Сборка оставляет много временного: на небольшом диске убираем заранее.
free_disk() {
  [ "$(df -Pm /var/lib | awk 'NR == 2 { print $4 }')" -ge 10000 ] || docker builder prune -af > /dev/null
  [ "$(df -Pm /var/lib | awk 'NR == 2 { print $4 }')" -ge "$1" ] || fail disk
}

# Сайт отвечает по HTTPS со своего же сервера. Без сертификата это не сбой установки:
# Caddy продолжает получать его сам, а программа проверит адрес с компьютера.
wait_https() {
  step https
  local host
  host="$(value SITE_HOST)"
  for _ in $(seq 24); do
    curl -fsS -o /dev/null -m 5 --noproxy '*' --resolve "$host:443:127.0.0.1" "https://$host/api/health" 2> /dev/null \
      && return 0
    sleep 5
  done
  echo 'Сертификат ещё не получен'
}

job_install() {
  case "$(site_state)" in none | live) ;; *) fail "$(site_state)" ;; esac
  valid HOST "$HOST_RE"
  valid PROFILE '^[a-z0-9-]{1,40}$'
  step system
  tar -xzOf "$STATE/site.tar.gz" deploy/server-setup.sh > "$STATE/server-setup.sh" || fail archive
  SSH_PORT="$(printf '%s' "${input[SSH_PORT]:-}" | grep -xE '[0-9]{1,5}' || true)" \
    bash "$STATE/server-setup.sh"
  rm -f "$STATE/server-setup.sh"
  docker info > /dev/null || fail docker
  free_disk 8000
  unpack
  "$APP_DIR/deploy/up.sh" --live --host "${input[HOST]}" --profile "${input[PROFILE]}"
  installed
  wait_https
}

# Имя latest снова у образов, из которых сделаны нынешние службы.
keep_images() {
  local service id
  for service in web media-worker backup-worker; do
    id="$(compose ps -aq "$service" | head -1)"
    [ -z "$id" ] || docker tag "$(docker inspect -f '{{.Image}}' "$id")" "$(docker inspect -f '{{.Config.Image}}' "$id"):latest"
  done
}

# Неудачный запуск мог убрать прежний Caddy, а rollback.sh здесь — из прежней версии,
# которая об этом могла ещё не знать.
door() { compose up -d --wait --no-build --no-deps caddy mailpit; }

job_update() {
  [ "$(site_state)" = live ] || fail not_installed
  free_disk 5000
  unpack
  if ! "$APP_DIR/deploy/up.sh"; then
    local failed
    failed="$(cat "$STATE/step")"
    rm -rf "$APP_DIR.failed"
    if [ -d "$APP_DIR.prev" ]; then
      mv "$APP_DIR" "$APP_DIR.failed"
      mv "$APP_DIR.prev" "$APP_DIR"
      rm -rf "$APP_DIR.failed"
    fi
    # До запуска новой версии старая и не останавливалась; после — возвращаем её.
    # Собранные образы неудачной версии при этом не должны запуститься потом сами.
    if [ "$failed" = start ]; then
      step restore
      { "$APP_DIR/deploy/rollback.sh" && door; } || fail update_broken
    else
      keep_images
    fi
    fail update_kept
  fi
  installed
  wait_https
}

job_rollback() {
  [ "$(site_state)" = live ] || fail not_installed
  docker image inspect lectures-demo-app:previous > /dev/null 2>&1 || fail no_previous
  step start
  "$APP_DIR/deploy/rollback.sh"
  door
  # пусть программа снова предложит обновить
  rm -f "$STATE/version"
}

# Перезапуск с новыми настройками, без сборки.
apply() {
  step start
  compose up -d --wait --no-build web media-worker notify-worker backup-worker import-worker caddy mailpit
}

# С новыми настройками не запустилось — возвращаем прежний файл настроек целиком.
apply_or_restore() {
  if apply; then
    rm -f "$STATE/env.before"
    return 0
  fi
  mv "$STATE/env.before" "$DEMO_ENV"
  apply || true
  fail settings_kept
}

job_domain() {
  [ "$(site_state)" = live ] || fail not_installed
  valid HOST "$HOST_RE"
  valid IP "$IP_RE"
  local host="${input[HOST]}" before v4 v6
  before="$(value SITE_HOST)"
  [ "$host" != "$before" ] || return 0
  step dns
  # Одного чужого адреса среди ответов достаточно, чтобы сертификат не выдали.
  # 127.* — хостинг вписал имя сервера в /etc/hosts: домен может быть и верным, покажет сертификат.
  v4="$(getent ahostsv4 "$host" | awk '{ print $1 }' | sort -u || true)"
  [ -n "$v4" ] || fail dns
  v4="$(grep -v '^127\.' <<< "$v4" || true)"
  [ -z "$v4" ] || [ "$v4" = "${input[IP]}" ] || fail dns
  v6="$(getent ahostsv6 "$host" | awk '{ print $1 }' | grep -vE '^(::ffff:|::1$)' | sort -u || true)"
  if [ -n "$v6" ]; then
    grep -qwF "${v6%%$'\n'*}" <<< "$(ip -6 -o addr)" || fail dns6
  fi
  cp -p "$DEMO_ENV" "$STATE/env.before"
  set_env SITE_OLD_HOST "$before"
  set_env SITE_HOST "$host"
  apply_or_restore
  wait_https
}

job_mail() {
  [ "$(site_state)" = live ] || fail not_installed
  valid SMTP_HOST "$HOST_RE"
  valid SMTP_PORT '^[0-9]{2,5}$'
  valid SMTP_SECURE '^(true|false)$'
  valid SMTP_USER "$MAIL_RE"
  valid MAIL_TO "$MAIL_RE"
  # обратная черта перед кавычкой сломала бы файл настроек
  valid SMTP_PASSWORD "^[^'\\\\[:cntrl:]]{1,200}\$"
  step letter
  local answer key
  # Пароль передаём через окружение: в списке процессов его не видно.
  answer="$(
    for key in SMTP_HOST SMTP_PORT SMTP_SECURE SMTP_USER SMTP_PASSWORD; do export "$key=${input[$key]}"; done
    export MAIL_FROM="${input[SMTP_USER]}" MAIL_TEST_TO="${input[MAIL_TO]}"
    compose exec -T -e SMTP_HOST -e SMTP_PORT -e SMTP_SECURE -e SMTP_USER -e SMTP_PASSWORD \
      -e MAIL_FROM -e MAIL_TEST_TO web node --import tsx scripts/mail-test.ts < /dev/null
  )" || true
  answer="$(printf '%s' "$answer" | tail -n 1)"
  case "$answer" in
    ok) ;;
    auth | connect | rejected) fail "mail_$answer" ;;
    *) fail mail_other ;;
  esac
  cp -p "$DEMO_ENV" "$STATE/env.before"
  for key in SMTP_HOST SMTP_PORT SMTP_SECURE SMTP_USER SMTP_PASSWORD; do set_env "$key" "${input[$key]}"; done
  set_env MAIL_FROM "${input[SMTP_USER]}"
  # Письма дойдут: открываем регистрацию и сброс пароля.
  set_env DEMO_DISABLED_PATHS ''
  apply_or_restore
}

# --- Ответы программе --------------------------------------------------------

status() {
  local state result
  state="$(site_state)"
  say STATE "$state"
  result="$(cat "$STATE/result" 2>/dev/null || true)"
  if running; then result=running; elif [ "$result" = running ]; then result=interrupted; fi
  say JOB "$(cat "$STATE/job" 2>/dev/null || true)"
  say RESULT "$result"
  say STEP "$(cat "$STATE/step" 2>/dev/null || true)"
  say ERROR "$(cat "$STATE/error" 2>/dev/null || true)"
  [ "$state" = live ] || return 0
  say HOST "$(value SITE_HOST)"
  say PROFILE "$(value SITE_PROFILE)"
  say MAIL "$(value SMTP_USER)"
  say PREVIOUS "$(docker image inspect lectures-demo-app:previous > /dev/null 2>&1 && echo yes || true)"
  say VERSION "$(cat "$STATE/version" 2>/dev/null || true)"
  say WEB "$(docker inspect -f '{{.State.Health.Status}}' "$(compose ps -q web 2>/dev/null)" 2>/dev/null || true)"
}

owner_link() {
  local out code=0
  read_input
  valid EMAIL "$MAIL_RE"
  out="$(compose exec -T web node --import tsx scripts/create-owner.ts --email "${input[EMAIL]}" 2>&1 < /dev/null)" || code=$?
  case "$code" in
    0) say LINK "$(printf '%s\n' "$out" | grep -oE 'https://[^[:space:]]+' | head -1)" ;;
    2) say ERROR email_taken ;;
    3) say ERROR other_email ;;
    *) say ERROR link ;;
  esac
}

backup() {
  local dir
  umask 077
  mkdir -p "$STATE"
  dir="$(mktemp -d "$STATE/backup.XXXXXX")"
  # shellcheck disable=SC2064
  trap "rm -rf '$dir'" EXIT
  compose exec -T postgres pg_dump -U lectures -Fc lectures > "$dir/site.dump" < /dev/null
  cp "$DEMO_ENV" "$dir/site.env"
  tar -czf - -C "$dir" site.dump site.env
}

command="${1:-}"
[ "$command" = check ] || [ "$(id -u)" = 0 ] || { say ERROR root; exit 1; }
case "$command" in
  check | status | backup) "$command" ;;
  owner-link) owner_link ;;
  start | job) "$command" "${2:-}" ;;
  log) tail -n 200 "$STATE/log" 2>/dev/null || true ;;
  *) sed -n '2,13p' "$0"; exit 1 ;;
esac
