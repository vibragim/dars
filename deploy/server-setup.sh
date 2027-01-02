#!/usr/bin/env bash
# Подготовка чистого сервера Ubuntu: Docker, файл подкачки, брандмауэр.
# Можно запускать повторно. Нужны права root.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo 'Запустите от root'; exit 1; }
export DEBIAN_FRONTEND=noninteractive

# На только что созданном сервере Ubuntu сам ставит обновления и занимает apt: ждём.
apt() { apt-get -o DPkg::Lock::Timeout=900 -yq "$@"; }

# Программы, которые уже слушают порты наружу: на таком сервере брандмауэр не включаем.
busy="$(ss -Hltnu 2>/dev/null | awk '{ print $5 }' | grep -vE '^(127\.|\[::1\]|.*%lo:)' \
  | sed 's/.*://' | grep -vxE "22|68|80|123|443|546|5355|${SSH_PORT:-22}" | sort -u || true)"

tries=0
# «apt-get update» замка не ждёт, поэтому пробуем снова сами
until apt update; do
  tries=$((tries + 1))
  [ "$tries" -lt 20 ] || exit 1
  sleep 15
done
apt install ufw openssl curl ca-certificates tar
# Docker от Docker Inc. уже стоит — не трогаем: пакеты Ubuntu его бы удалили.
if ! command -v docker > /dev/null; then
  apt install docker.io docker-compose-v2 docker-buildx
  # Docker Hub из РФ бывает недоступен, поэтому сначала зеркало Timeweb.
  if [ ! -f /etc/docker/daemon.json ]; then
    mkdir -p /etc/docker
    echo '{ "registry-mirrors": ["https://dockerhub.timeweb.cloud"] }' > /etc/docker/daemon.json
    systemctl restart docker
  fi
fi
docker compose version > /dev/null 2>&1 || apt install docker-compose-v2 || apt install docker-compose-plugin
docker buildx version > /dev/null 2>&1 || apt install docker-buildx || apt install docker-buildx-plugin
systemctl enable --now docker

# Сборке сайта нужен запас: на 2 ГБ памяти подкачка 4 ГБ, иначе 2 ГБ.
if [ -z "$(swapon --show --noheadings)" ]; then
  size=2048
  [ "$(awk '/^MemTotal/ { print int($2 / 1024) }' /proc/meminfo)" -ge 3500 ] || size=4096
  rm -f /swapfile
  fallocate -l "${size}M" /swapfile || dd if=/dev/zero of=/swapfile bs=1M count="$size" status=none
  chmod 600 /swapfile
  mkswap /swapfile
  # на некоторых серверах своя подкачка запрещена: с 4 ГБ памяти обойдёмся и без неё
  if swapon /swapfile; then
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  else
    rm -f /swapfile
  fi
fi

# Порты SSH берём из настроек самого сервера, чтобы не закрыть себе вход.
ports="$( (sshd -T 2>/dev/null || true) | awk '$1 == "port" { print $2 }')"
for port in ${ports:-22} ${SSH_PORT:-}; do ufw allow "$port/tcp"; done
ufw allow 80/tcp
ufw allow 443
if [ -z "$busy" ] || [[ "$(ufw status)" == 'Status: active'* ]]; then
  ufw --force enable
else
  echo "Брандмауэр не включён: на сервере работают и другие программы (порты: ${busy//$'\n'/ })"
fi

# Пароли к серверам в интернете подбирают постоянно: после пяти ошибок адрес ждёт 10 минут.
command -v fail2ban-client > /dev/null || apt install fail2ban || echo 'fail2ban не установлен'
systemctl enable --now fail2ban || true
echo 'Сервер готов'
