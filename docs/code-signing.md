# Code signing policy / Правила подписи программы

**Status:** the installer is not signed yet. This page is the policy it will follow. Пока программа выходит без подписи: заявка в SignPath Foundation подаётся после первого выпуска.

Once approved: free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## What is signed

Only `sayt-lektora.exe`, the Windows installer built from `apps/installer` with the `start` profile. It is built by GitHub Actions ([release.yml](../.github/workflows/release.yml)) from the `main` branch of this repository and published in Releases. Builds from a personal computer and from pull requests are never signed.

## Roles

- Committers and reviewers: [vibragim](https://github.com/vibragim)
- Approvers: [vibragim](https://github.com/vibragim)

Every change reaches `main` through a pull request with passing checks. Every release is started and every signing request is approved by hand. All members must use multi-factor authentication on GitHub and SignPath.

## Privacy policy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

Программа связывается только с тем, что указал человек: со своим сервером по SSH (адрес, логин и пароль вводит он сам) и с сайтом на этом сервере, чтобы проверить, открывается ли он. Ссылки на справку почты открываются в браузере по нажатию. Пароль сервера не сохраняется. На компьютере остаётся список серверов: адрес, порт, логин, отпечаток сервера, адрес сайта и почта преподавателя. Статистики и отчётов об ошибках разработчику нет.

До установки программа показывает, что изменит на сервере, и ждёт согласия. Как удалить программу и сайт: [инструкция](install/README.md#как-всё-удалить).
