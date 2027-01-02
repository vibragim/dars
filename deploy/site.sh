#!/usr/bin/env bash
# Сторона сервера для программы-установщика (apps/installer, ADR 0027). Можно запускать
# и руками, от root. Программа кладёт этот файл в /var/lib/lectures-site и вызывает:
#   check           подходит ли сервер; ничего не меняет
#   start ЗАДАЧА    install, update, domain, mail или rollback — в фоне, связь может оборваться
#   status          что стоит и чем занята задача
#   log             последние строки журнала
#   owner-link      одноразовая ссылка для входа преподавателя
#   backup          копия базы и ключей сайта в stdout (tar.gz)
#   tick            раз в минуту от systemd: новые выпуски и обновление (ADR 0036)
#   schedule        включить этот ежеминутный запуск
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
  # Свой профиль мог приехать только с программой (ADR 0035): в общем выпуске его нет.
  local own
  for own in "$APP_DIR"/profiles/*/ "$APP_DIR"/apps/web/public/site/*/; do
    own="${own#"$APP_DIR/"}"
    [ -d "$APP_DIR/$own" ] && [ ! -e "$APP_DIR.new/$own" ] || continue
    (umask 022 && mkdir -p "$APP_DIR.new/$(dirname "$own")")
    cp -Rp "$APP_DIR/$own" "$APP_DIR.new/$own"
  done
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
installed() {
  cp "$APP_DIR/VERSION" "$STATE/version"
  rm -f "$STATE/skip" "$STATE/attempts"
  # Расписание — из новой версии. Без него сайт работает, просто не обновляется сам.
  bash "$APP_DIR/deploy/site.sh" schedule || echo 'Автообновление не включилось'
}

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
  # сама эта версия больше не встанет, только по кнопке или следующая
  [ ! -s "$STATE/version" ] || cp "$STATE/version" "$STATE/skip"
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

# --- Обновление без программы (ADR 0036) -----------------------------------------

# Кабинет может только попросить «обнови» (таблица site_update). Что и откуда ставить,
# решает этот файл: взломанный сайт не заставит сервер запустить чужой код.
RELEASES="${SITE_RELEASES:-https://github.com/vibragim/dars/releases}"
VERSION_RE='^[0-9]{12}-[0-9a-f]{4,40}$'
CHECK_EVERY=21600 # выпуски смотрим раз в 6 часов
HOLD=86400        # сама ставится версия, которой больше суток: плохую успеют отозвать
MAX_ATTEMPTS=3    # столько ночей подряд пробуем одну и ту же версию

schedule() {
  local units="${SITE_UNIT_DIR:-/etc/systemd/system}"
  cat > "$units/lectures-update.service" <<EOF
[Unit]
Description=Site updates (deploy/site.sh tick)
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/env bash $APP_DIR/deploy/site.sh tick
TimeoutStartSec=3h
EOF
  cat > "$units/lectures-update.timer" <<EOF
[Unit]
Description=Site updates, every minute

[Timer]
OnBootSec=3min
OnUnitInactiveSec=1min

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now lectures-update.timer
}

sql() { timeout 30 "$APP_DIR/deploy/compose.sh" exec -T postgres psql -U lectures -d lectures -AtXq -v ON_ERROR_STOP=1 -c "$1" < /dev/null; }
content() { cat "$STATE/$1" 2> /dev/null || true; }
age() { echo $(($(date +%s) - $(stat -c %Y "$STATE/$1" 2> /dev/null || echo 0))); }
get() { curl -fsSL --proto '=https' --proto-redir '=https' --retry 2 --connect-timeout 20 "$@"; }

# Что показать в кабинете: state, step, error. В запрос попадают только проверенные слова.
# Пустой state — обновить только версии и время проверки.
report() {
  local state="$1" step="${2//[^a-z0-9_]/}" error="${3//[^a-z0-9_]/}" version latest checked=''
  version="$(content version | grep -xE '[0-9a-z-]{1,60}' || true)"
  latest="$(content latest | sed -n 1p | grep -xE "$VERSION_RE" || true)"
  [ ! -f "$STATE/checked" ] || checked="$(stat -c %Y "$STATE/checked")"
  sql "UPDATE site_update SET seen_at = now(), state = coalesce(nullif('$state', ''), state),
    step = CASE WHEN '$state' = '' THEN step ELSE nullif('$step', '') END,
    error = CASE WHEN '$state' = '' THEN error ELSE nullif('$error', '') END, current_version = nullif('$version', ''),
    latest_version = nullif('$latest', ''), checked_at = to_timestamp(nullif('$checked', '')::bigint),
    finished_at = CASE WHEN state = 'running' AND '$state' NOT IN ('', 'running') THEN now() ELSE finished_at END" \
    > /dev/null 2>&1 || true
}

# Последний выпуск: две строки VERSION и SHA256 рядом с программой для лекторов.
look() {
  local answer version sum
  answer="$(get -m 60 "$RELEASES/latest/download/site.txt")" || return 1
  version="$(sed -n 's/^VERSION=//p' <<< "$answer")"
  sum="$(sed -n 's/^SHA256=//p' <<< "$answer")"
  [[ "$version" =~ $VERSION_RE && "$sum" =~ ^[0-9a-f]{64}$ ]] || return 1
  # время файла latest — когда эту версию увидели впервые: от него считаем сутки
  [ "$(content latest)" = "$version"$'\n'"$sum" ] || printf '%s\n%s\n' "$version" "$sum" > "$STATE/latest"
  touch "$STATE/checked"
}

newer() {
  local latest
  latest="$(content latest | sed -n 1p)"
  [ -n "$latest" ] && [[ "$latest" > "$(content version)" ]]
}

# Ночью по Москве (4:00–6:00), после резервной копии, которую делают в три часа.
due() {
  local version count=0 day=''
  newer || return 1
  case "$(date -u +%H)" in 01 | 02) ;; *) return 1 ;; esac
  [ "$(age latest)" -ge "$HOLD" ] || return 1
  version="$(sed -n 1p "$STATE/latest")"
  [ "$version" != "$(content skip)" ] || return 1
  if [[ "$(content attempts)" == "$version "* ]]; then read -r _ count day < "$STATE/attempts"; fi
  [ "$count" -lt "$MAX_ATTEMPTS" ] && [ "$day" != "$(date -u +%F)" ] || return 1
  echo "$version $((count + 1)) $(date -u +%F)" > "$STATE/attempts"
}

# Архив берём по номеру версии: latest мог смениться, пока мы читали site.txt.
download() {
  local version sum file="$STATE/download.tar.gz"
  { read -r version; read -r sum; } < "$STATE/latest"
  rm -f "$file"
  get -m 1800 --max-filesize 300000000 -o "$file" "$RELEASES/download/v$version/site.tar.gz" || return 1
  echo "$sum  $file" | sha256sum -c --quiet - || return 1
  [ "$(tar -xzOf "$file" VERSION)" = "$version" ] || return 1
  mv "$file" "$STATE/site.tar.gz"
}

# Ход задачи виден в кабинете, кто бы её ни запустил. Ждём здесь же: systemd
# останавливает всё, что запустила служба, как только она закончится.
follow() {
  while running; do
    report running "$(content step)" ''
    sleep 5
  done
  case "$(content job) $(content result)" in
    'update ok') report ok '' '' ;;
    'update '*) report fail '' "$(content error | grep . || echo interrupted)" ;;
    *) report idle '' '' ;;
  esac
}

tick() {
  local row auto asked state shown
  [ "$(site_state)" = live ] || return 0
  umask 077
  mkdir -p "$STATE"
  exec 8> "$STATE/tick.lock"
  flock -n 8 || return 0
  # Просьбу забираем сразу; старше часа (сервер был выключен) — уже неожиданность.
  # «Идёт» ставим тем же запросом: кабинет не должен увидеть «просьбы уже нет, работы ещё нет».
  row="$(sql "UPDATE site_update u SET seen_at = now(), requested_at = NULL,
      state = CASE WHEN old.asked THEN 'running' ELSE u.state END
    FROM (SELECT id, state, coalesce(requested_at > now() - interval '1 hour', false) AS asked FROM site_update) old
    WHERE old.id = u.id RETURNING u.auto, old.asked, old.state, coalesce(u.current_version, '')" 2> /dev/null)" || return 0
  IFS='|' read -r auto asked state shown <<< "$row"
  # «Идёт», а задачи нет: сервер перезагрузили посередине. follow покажет, чем кончилось.
  if running || [ "$state" = running ]; then follow; return 0; fi
  [ "$shown" = "$(content version)" ] || report '' '' ''

  if [ "$asked" = t ]; then
    report running check ''
    touch "$STATE/tried"
    look || { report fail '' check; return 0; }
    newer || { report ok '' ''; return 0; }
  else
    if [ "$(age tried)" -ge "$CHECK_EVERY" ]; then
      touch "$STATE/tried"
      look || true
      report '' '' ''
    fi
    [ "$auto" = t ] && due || return 0
  fi

  report running send ''
  download || { report fail '' download; return 0; }
  # программа на компьютере могла оставить здесь сценарий другой версии
  cp "$APP_DIR/deploy/site.sh" "$STATE/site.sh.part"
  mv "$STATE/site.sh.part" "$STATE/site.sh"
  start update < /dev/null 8>&-
  follow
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
  check | status | backup | tick | schedule) "$command" ;;
  owner-link) owner_link ;;
  start | job) "$command" "${2:-}" ;;
  log) tail -n 200 "$STATE/log" 2>/dev/null || true ;;
  *) sed -n '2,15p' "$0"; exit 1 ;;
esac
