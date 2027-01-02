#!/usr/bin/env bash
# Задать пароль временным входам admin и student (только сервер показа).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
read -rsp 'Введите пароль для admin и student и нажмите Enter: ' DEMO_ACCOUNT_PASSWORD
echo
# Пароль идёт через окружение: в списке процессов и истории команд его нет.
export DEMO_ACCOUNT_PASSWORD
"$here/compose.sh" exec -T -e DEMO_ACCOUNT_PASSWORD web \
  node --import tsx --input-type=module - < "$here/demo-accounts.mjs"
