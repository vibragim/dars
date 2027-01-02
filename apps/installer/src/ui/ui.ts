import type { Api, Bridge, ConnectForm, Info, Reply, View } from '../api';
import { ERRORS, errorCode } from '../core/errors';
import type { Job, Status } from '../core/server';

declare global {
  interface Window {
    installer: Bridge;
  }
}
const { installer } = window;
const root = document.querySelector<HTMLElement>('#app')!;

type Child = Node | string | null;
type Props = Record<string, string | boolean | ((event: Event) => void)>;
/** Элемент страницы. Текст всегда попадает как текст, а не как разметка. */
function h(tag: string, props: Props = {}, ...children: Child[]): HTMLElement {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (typeof value === 'function') element.addEventListener(name, value);
    else if (value === true) element.setAttribute(name, '');
    else if (value !== false) element.setAttribute(name, value);
  }
  element.append(...children.filter((child) => child !== null));
  return element;
}
const p = (text: string, cls = '') => h('p', cls ? { class: cls } : {}, text);
const button = (text: string, onClick: () => unknown, cls = '') =>
  h('button', { type: 'button', class: cls, click: () => void onClick() }, text);

let info: Info;

function show(title: string, ...children: Child[]): void {
  const heading = h('h1', { tabindex: '-1' }, title);
  root.replaceChildren(heading, ...children.filter((child) => child !== null));
  window.scrollTo(0, 0);
  // чтецы экрана узнают, что страница сменилась
  heading.focus();
}

/** Место под сообщение об ошибке; его объявляют чтецы экрана. */
function messageBox() {
  const box = h('div', { role: 'alert' });
  return {
    box,
    bad: (text: string, ...more: Child[]) =>
      box.replaceChildren(h('div', { class: 'notice bad' }, p(text), ...more)),
    clear: () => box.replaceChildren(),
  };
}
type Message = ReturnType<typeof messageBox>;

/** Кнопки не нажать второй раз, пока идёт работа. */
async function busy<K extends keyof Api>(
  message: Message | null,
  name: K,
  ...args: Parameters<Api[K]>
): Promise<Extract<Reply<ReturnType<Api[K]>>, { ok: true }> | null> {
  const buttons = [...root.querySelectorAll('button')].filter((b) => !b.disabled);
  message?.clear();
  for (const b of buttons) b.disabled = true;
  root.setAttribute('aria-busy', 'true');
  const reply = await installer.call(name, ...args);
  root.removeAttribute('aria-busy');
  for (const b of buttons) b.disabled = false;
  if (reply.ok) return reply;
  if (reply.code === 'connection') connectScreen(reply.text);
  else message?.bad(reply.text);
  return null;
}

function field(
  label: string,
  name: string,
  { hint, ...props }: Record<string, string | boolean> & { hint?: string } = {},
) {
  const input = h('input', {
    name,
    autocomplete: 'off',
    autocapitalize: 'none',
    ...props,
  }) as HTMLInputElement;
  return { input, label: h('label', {}, label, input, hint ? p(hint, 'hint') : null) };
}

const values = (form: HTMLElement) =>
  Object.fromEntries(new FormData(form as HTMLFormElement)) as Record<string, string>;
const submit = (run: () => unknown) => (event: Event) => {
  event.preventDefault();
  void run();
};

// --- Вход на сервер ----------------------------------------------------------

function connectScreen(problem?: string): void {
  const last = info.saved[0];
  const message = messageBox();
  const host = field('Адрес сервера', 'host', {
    placeholder: '203.0.113.10',
    value: last?.ip ?? '',
    required: true,
    hint: last?.site ? `Сайт ${last.site}` : '',
  });
  const port = field('Порт SSH', 'port', {
    value: String(last?.port ?? 22),
    inputmode: 'numeric',
    required: true,
  });
  const user = field('Логин', 'user', { value: last?.user ?? 'root', required: true });
  const password = field('Пароль', 'password', {
    type: 'password',
    required: true,
    hint: 'Пароль нужен только для входа на сервер. Программа его не сохраняет.',
  });
  const reveal = h('input', {
    type: 'checkbox',
    change: () => {
      password.input.type = (reveal as HTMLInputElement).checked ? 'text' : 'password';
    },
  });
  const letter = h('textarea', {
    'aria-label': 'Текст письма',
    placeholder: 'Вставьте сюда всё письмо от хостинга',
  }) as HTMLTextAreaElement;
  const found = h('p', { class: 'hint', role: 'status' });
  const letterBox = h(
    'details',
    {},
    h('summary', {}, 'Вставить письмо хостинга целиком'),
    p(
      'Программа сама найдёт в нём адрес, логин, пароль и порт. Письмо никуда не отправляется.',
      'hint',
    ),
    letter,
    found,
  );
  letter.addEventListener('input', () => {
    void installer.call('parseLetter', letter.value).then((reply) => {
      if (!reply.ok) return;
      const data = reply.data;
      if (data.host) host.input.value = data.host;
      if (data.user) user.input.value = data.user;
      if (data.password) password.input.value = data.password;
      if (data.port) port.input.value = String(data.port);
      const names = { host: 'адрес', user: 'логин', password: 'пароль', port: 'порт' } as const;
      const got = (Object.keys(names) as (keyof typeof names)[]).filter((key) => data[key]);
      found.textContent = !letter.value.trim()
        ? ''
        : got.length
          ? `Нашли: ${got.map((key) => names[key]).join(', ')}. Проверьте поля ниже.`
          : 'В этом тексте ничего не нашли. Заполните поля сами.';
    });
  });

  const connect = async (trust = false) => {
    const form = values(root.querySelector('form')!);
    const reply = await installerConnect({ ...(form as Omit<ConnectForm, 'trust'>), trust });
    if (!reply) return;
    letter.value = '';
    openView(reply);
  };
  async function installerConnect(form: ConnectForm): Promise<View | null> {
    action.textContent = 'Подключаемся…';
    const buttons = [...root.querySelectorAll('button')];
    for (const b of buttons) b.disabled = true;
    message.clear();
    const reply = await installer.call('connect', form);
    for (const b of buttons) b.disabled = false;
    action.textContent = 'Подключиться';
    if (reply.ok) return reply.data;
    message.bad(
      reply.text,
      reply.code === 'host_key'
        ? button('Я переустановил сервер, подключиться', () => connect(true))
        : null,
    );
    return null;
  }

  const action = h('button', { type: 'submit', class: 'main' }, 'Подключиться');
  show(
    last ? 'Войдите на свой сервер' : 'Поставим ваш сайт на сервер',
    last
      ? null
      : p(
          'Понадобятся адрес, логин и пароль сервера: их присылает хостинг, когда вы арендуете сервер. Остальное программа сделает сама.',
        ),
    message.box,
    letterBox,
    h(
      'form',
      { submit: submit(() => connect()), novalidate: true },
      h('div', { class: 'pair' }, host.label, port.label),
      user.label,
      password.label,
      h('label', { class: 'check' }, reveal, 'Показать пароль'),
      action,
    ),
    h(
      'details',
      {},
      h('summary', {}, 'У меня ещё нет сервера'),
      p(
        'Сервер — это компьютер, который всегда включён и показывает ваш сайт. Его арендуют на месяц у российского хостинга. При заказе выберите:',
      ),
      h(
        'ul',
        {},
        h('li', {}, 'раздел «Облачные серверы», «VPS» или «VDS», сервер в России;'),
        h('li', {}, 'систему Ubuntu 24.04;'),
        h('li', {}, 'память 4 ГБ (не меньше 2), 2 процессора, диск от 40 ГБ;'),
        h('li', {}, 'адрес IPv4 (иногда его включают отдельной галочкой).'),
      ),
      p('Сервер нужен чистый: без панели управления, других сайтов и VPN.'),
    ),
    p(`Версия ${info.version}`, 'hint'),
  );
  if (problem) message.bad(problem);
}

/** Какое окно показать, решает состояние сервера. */
function openView(view: View): void {
  const { status, check } = view;
  if (status?.result === 'running') return void work(status.job as Job, 'resume');
  if (check.problems.length > 0) return problemsScreen(view);
  if (status?.state === 'live' && status.version) return siteScreen(view);
  if (status?.state === 'live' && status.healthy) return siteScreen(view);
  installScreen(view);
}

function problemsScreen(view: View): void {
  show(
    'Этот сервер пока не подходит',
    h(
      'div',
      { class: 'notice bad' },
      ...view.check.problems.map((problem) => p(ERRORS[errorCode(problem)])),
    ),
    p('На сервере ничего не изменено.'),
    h('div', { class: 'row' }, button('Назад', disconnect)),
  );
}

async function disconnect(): Promise<void> {
  await installer.call('disconnect');
  info = await loadInfo();
  connectScreen();
}

async function loadInfo(): Promise<Info> {
  const reply = await installer.call('info');
  if (!reply.ok) throw new Error(reply.text);
  return reply.data;
}

// --- Установка ---------------------------------------------------------------

function installScreen(view: View): void {
  const { check, status } = view;
  const again = status?.job === 'install' && ['fail', 'interrupted'].includes(status.result);
  const failure = status?.result === 'fail' ? status.error : 'interrupted';
  show(
    again ? 'Продолжим установку' : 'Сервер подходит',
    again ? h('div', { class: 'notice bad' }, p(ERRORS[errorCode(failure)])) : null,
    h(
      'div',
      { class: 'card' },
      p('Что будет сделано:'),
      h(
        'ul',
        {},
        h('li', {}, 'на сервер встанут системные программы, база, хранилище файлов и сам сайт;'),
        h('li', {}, 'сайт получит адрес и защищённое соединение (замок в браузере);'),
        h('li', {}, 'каждую ночь сервер будет делать копию данных;'),
        h('li', {}, 'откроется кабинет, где вы зададите название, цвет и подключите YouTube.'),
      ),
      p('Первый адрес сайта временный:'),
      p(status?.host || view.temporaryHost, 'address'),
      p('Свой адрес, например moi-uroki.ru, подключите потом в этой же программе.', 'hint'),
    ),
    check.ramMb < 3500
      ? p('На сервере меньше 4 ГБ памяти: установка займёт больше времени, до 30 минут.', 'hint')
      : p('Установка займёт около 10–20 минут.', 'hint'),
    h(
      'div',
      { class: 'row' },
      button('Поставить сайт', () => work('install', 'install'), 'main'),
      button('Назад', disconnect),
    ),
  );
}

const STEPS: Record<string, string> = {
  send: 'Передаём файлы на сервер',
  system: 'Готовим сервер: системные программы и защита',
  unpack: 'Раскладываем файлы сайта',
  build: 'Собираем сайт, это самая долгая часть',
  backup: 'Готовим базу данных',
  start: 'Запускаем сайт',
  https: 'Получаем защищённый адрес',
  dns: 'Проверяем новый адрес',
  letter: 'Отправляем пробное письмо',
  restore: 'Возвращаем прежнюю версию',
};
const WORK: Record<Job, { title: string; steps: string[]; done: string }> = {
  install: {
    title: 'Ставим сайт',
    steps: ['send', 'system', 'unpack', 'build', 'backup', 'start', 'https'],
    done: 'Сайт установлен',
  },
  update: {
    title: 'Обновляем сайт',
    steps: ['send', 'unpack', 'build', 'backup', 'start', 'https'],
    done: 'Сайт обновлён',
  },
  domain: {
    title: 'Подключаем адрес',
    steps: ['dns', 'start', 'https'],
    done: 'Новый адрес подключён. Прежний адрес тоже работает и ведёт на новый.',
  },
  mail: {
    title: 'Подключаем почту',
    steps: ['letter', 'start'],
    done: 'Почта подключена, пробное письмо отправлено. Чтобы открыть регистрацию слушателям, заполните в кабинете сайта «Настройки», «Персональные данные».',
  },
  rollback: {
    title: 'Возвращаем прежнюю версию',
    steps: ['start'],
    done: 'Работает прежняя версия сайта',
  },
};

let onStatus: ((status: Status) => void) | null = null;
installer.onStatus((status) => onStatus?.(status));

type WorkCall = 'install' | 'update' | 'rollback' | 'resume' | 'domain' | 'mail';
async function work<K extends WorkCall>(
  job: Job,
  call: K,
  ...args: Parameters<Api[K]>
): Promise<void> {
  const { title, steps, done } = WORK[job] ?? WORK.update;
  const items = new Map(steps.map((step) => [step, h('li', {}, STEPS[step] ?? step)]));
  // то же самое словами для чтецов экрана
  const now = h('p', { class: 'spoken', role: 'status' });
  const time = p('', 'hint');
  const started = Date.now();
  const timer = setInterval(() => {
    const minutes = Math.floor((Date.now() - started) / 60_000);
    time.textContent = minutes ? `Прошло ${minutes} мин.` : '';
  }, 1000);
  const mark = (step: string) => {
    const at = steps.indexOf(step);
    now.textContent = STEPS[step] ?? '';
    if (at < 0) return;
    steps.forEach((name, i) => {
      const item = items.get(name)!;
      item.className = i < at ? 'done' : i === at ? 'now' : '';
      if (i === at) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    });
  };
  show(
    title,
    h('ul', { class: 'steps' }, ...items.values()),
    now,
    time,
    job === 'install' || job === 'update'
      ? p(
          'Когда файлы переданы, программу можно закрыть: работа продолжится на сервере. Откройте её снова и войдите, чтобы увидеть результат.',
          'hint',
        )
      : null,
  );
  mark(steps[0]!);
  onStatus = (status) => status.step && mark(status.step);
  const reply = (await installer.call(call, ...args)) as Reply<View>;
  onStatus = null;
  clearInterval(timer);
  if (reply.ok) {
    if (job === 'install') return installedScreen(reply.data);
    return siteScreen(reply.data, done);
  }
  if (reply.code === 'connection') return connectScreen(reply.text);
  failedScreen(job, reply.text);
}

async function back(job?: Job): Promise<void> {
  const reply = await installer.call('refresh');
  if (!reply.ok) return connectScreen(reply.text);
  if (job === 'domain') return domainScreen(reply.data);
  if (job === 'mail') return mailScreen(reply.data);
  openView(reply.data);
}

function failedScreen(job: Job, text: string): void {
  const message = messageBox();
  show(
    'Не получилось',
    h('div', { class: 'notice bad', role: 'alert' }, p(text)),
    message.box,
    h(
      'div',
      { class: 'row' },
      job === 'install'
        ? button('Попробовать ещё раз', () => work('install', 'install'), 'main')
        : button(
            job === 'domain' || job === 'mail' ? 'Исправить' : 'Вернуться',
            () => back(job),
            'main',
          ),
      button('Сохранить журнал', () => busy(message, 'saveLog')),
      job === 'install' ? button('Назад', () => back()) : null,
    ),
    p('Журнал — это технические записи для разработчика. Паролей в нём нет.', 'hint'),
  );
}

/** Проверка с компьютера человека: с самого сервера не видно, что порты закрыл хостинг. */
function reachBox(view: View): HTMLElement {
  const box = h('div', { role: 'status' });
  const look = async () => {
    box.replaceChildren(p('Проверяем, открывается ли сайт с вашего компьютера…', 'hint'));
    for (let i = 0; i < 9 && box.isConnected; i += 1) {
      const reply = await installer.call('reachable');
      if (reply.ok && reply.data) {
        return box.replaceChildren(h('div', { class: 'notice' }, p('Сайт открывается.')));
      }
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
    box.replaceChildren(
      h(
        'div',
        { class: 'notice bad' },
        p('Сайт запущен, но с вашего компьютера пока не открывается. Обычно причина одна из этих:'),
        h(
          'ul',
          {},
          h('li', {}, 'сертификат ещё выдаётся: подождите 10 минут;'),
          h(
            'li',
            {},
            'хостинг закрывает порты: откройте 80 и 443 в разделе «Брандмауэр» или «Firewall»;',
          ),
          view.status?.host.endsWith('.sslip.io')
            ? h(
                'li',
                {},
                'временный адрес не открывается у вашего провайдера: подключите свой адрес;',
              )
            : h('li', {}, 'запись домена ещё не дошла до вашего провайдера: подождите до суток.'),
        ),
        button('Проверить ещё раз', look),
      ),
    );
  };
  queueMicrotask(() => void look());
  return box;
}

function ownerForm(view: View, label: string): HTMLElement {
  const message = messageBox();
  const email = field('Почта преподавателя', 'email', {
    type: 'email',
    required: true,
    value: view.email,
    hint: 'С этой почтой преподаватель входит в кабинет.',
  });
  const form = h(
    'form',
    {
      novalidate: true,
      submit: submit(async () => {
        const reply = await busy(message, 'ownerLink', email.input.value);
        if (!reply) return;
        message.box.replaceChildren(
          h(
            'div',
            { class: 'notice' },
            p(
              'Страница открылась в браузере: задайте там пароль. Ссылка одноразовая и действует 1 час.',
            ),
            p('Если преподаватель не вы, отправьте ему эту ссылку лично:', 'hint'),
            p(reply.data, 'address'),
          ),
        );
      }),
    },
    email.label,
    message.box,
    h('button', { type: 'submit', class: 'main' }, label),
  );
  return form;
}

function installedScreen(view: View): void {
  show(
    'Сайт установлен',
    h('div', { class: 'card' }, p('Адрес вашего сайта:'), p(view.status!.host, 'address')),
    reachBox(view),
    h('h2', {}, 'Остался один шаг: вход в кабинет'),
    p(
      'Укажите почту преподавателя. Откроется страница, где вы зададите пароль, а потом кабинет подскажет, что делать дальше.',
    ),
    ownerForm(view, 'Задать пароль и войти'),
    h(
      'div',
      { class: 'row' },
      button('Открыть сайт', () => installer.call('openSite')),
      button('Управление сайтом', () => siteScreen(view)),
    ),
  );
}

// --- Готовый сайт --------------------------------------------------------------

function siteScreen(view: View, done?: string): void {
  const status = view.status!;
  const message = messageBox();
  // о неудаче с адресом и почтой уже сказано сразу, здесь важно только обновление
  const failed = !['update', 'rollback'].includes(status.job)
    ? ''
    : status.result === 'interrupted'
      ? 'interrupted'
      : status.result === 'fail'
        ? status.error
        : '';
  const saved = h('div', { role: 'status' });
  const temporary = status.host.endsWith('.sslip.io');
  show(
    'Ваш сайт',
    done ? h('div', { class: 'notice', role: 'status' }, p(done)) : null,
    !done && failed
      ? h(
          'div',
          { class: 'notice bad' },
          p(`В прошлый раз не получилось. ${ERRORS[errorCode(failed)]}`),
        )
      : null,
    h(
      'div',
      { class: 'card' },
      p(status.host, 'address'),
      status.healthy
        ? null
        : p('Сайт сейчас не отвечает. Нажмите «Обновить» или подождите минуту.'),
      h(
        'div',
        { class: 'row' },
        button('Открыть сайт', () => installer.call('openSite'), 'main'),
      ),
    ),
    done || !status.healthy ? reachBox(view) : null,
    message.box,
    temporary
      ? h(
          'div',
          { class: 'card' },
          h('h2', {}, 'Свой адрес'),
          p('Сейчас у сайта временный адрес. Свой, например moi-uroki.ru, проще запомнить.'),
          button('Подключить адрес', () => domainScreen(view)),
        )
      : null,
    status.mail
      ? null
      : h(
          'div',
          { class: 'card' },
          h('h2', {}, 'Почта'),
          p(
            'Пока почта не подключена, слушатели не могут зарегистрироваться, задать вопрос и получать письма.',
          ),
          button('Подключить почту', () => mailScreen(view)),
        ),
    view.update === 'available' || !status.healthy
      ? h(
          'div',
          { class: 'card' },
          h('h2', {}, 'Обновление'),
          view.update === 'other_profile'
            ? p(ERRORS.profile)
            : p(
                'В этой программе есть более новая версия сайта. Данные и настройки сохранятся, перед обновлением сервер сделает копию.',
              ),
          view.update === 'other_profile'
            ? null
            : button('Обновить', () => work('update', 'update')),
        )
      : p(
          view.update === 'other_profile'
            ? ERRORS.profile
            : 'В этой программе версии новее нет. Сайт обновляется и сам: кабинет, «Настройки», «Обновления».',
          'hint',
        ),
    h(
      'details',
      {},
      h('summary', {}, 'Вход преподавателя и забытый пароль'),
      p('Новая ссылка позволит задать пароль заново.', 'hint'),
      ownerForm(view, 'Создать ссылку для входа'),
    ),
    h(
      'details',
      {},
      h('summary', {}, 'Копия данных на этот компьютер'),
      p(
        'В копии вся база: уроки, вопросы, слушатели и ключи сайта. Храните её как пароль и никому не отправляйте. Аудиофайлы в неё не входят, их копии лежат на сервере.',
      ),
      button('Сохранить копию', async () => {
        const reply = await busy(message, 'backup');
        if (reply?.data) {
          saved.replaceChildren(h('div', { class: 'notice' }, p(`Копия сохранена: ${reply.data}`)));
        }
      }),
      saved,
    ),
    h(
      'details',
      {},
      h('summary', {}, 'Другие настройки'),
      h(
        'div',
        { class: 'row' },
        temporary ? null : button('Сменить адрес', () => domainScreen(view)),
        status.mail ? button('Сменить почту', () => mailScreen(view)) : null,
        status.hasPrevious ? button('Вернуть прежнюю версию', () => rollbackScreen(view)) : null,
        button('Сохранить журнал', () => busy(message, 'saveLog')),
      ),
    ),
    h('div', { class: 'row' }, button('Отключиться от сервера', disconnect)),
  );
}

function rollbackScreen(view: View): void {
  show(
    'Вернуть прежнюю версию?',
    p(
      'Сайт станет таким, каким был до последнего обновления. Уроки, вопросы и слушатели останутся.',
    ),
    h(
      'div',
      { class: 'row' },
      button('Вернуть', () => work('rollback', 'rollback'), 'main'),
      button('Отмена', () => siteScreen(view)),
    ),
  );
}

function domainScreen(view: View): void {
  const host = field('Адрес сайта', 'host', { placeholder: 'moi-uroki.ru', required: true });
  show(
    'Свой адрес сайта',
    h(
      'ol',
      {},
      h(
        'li',
        {},
        'Купите домен у регистратора, например там же, где арендуете сервер. Для .ru и .рф нужна подтверждённая запись на Госуслугах.',
      ),
      h(
        'li',
        {},
        'В настройках домена найдите «DNS-записи» и добавьте запись: тип A, имя @ (сам домен), значение — адрес вашего сервера:',
      ),
    ),
    p(view.ip, 'address'),
    p(
      'Если уже есть другая запись A или AAAA с именем @, удалите её. Подождите от 15 минут до нескольких часов и впишите домен сюда.',
    ),
    h(
      'form',
      {
        novalidate: true,
        submit: submit(() => work('domain', 'domain', host.input.value)),
      },
      host.label,
      h('button', { type: 'submit', class: 'main' }, 'Проверить и подключить'),
    ),
    p(
      'После смены адреса всем нужно войти на сайт заново, а уведомления в браузере включить ещё раз. Поэтому лучше подключить адрес до того, как вы позовёте слушателей.',
      'hint',
    ),
    h(
      'div',
      { class: 'row' },
      button('Назад', () => siteScreen(view)),
    ),
  );
}

function mailScreen(view: View): void {
  const email = field('Почта сайта', 'email', {
    type: 'email',
    required: true,
    placeholder: 'moi-uroki@yandex.ru',
    hint: 'С неё слушателям придут письма. Лучше завести отдельный ящик на Яндексе или Mail.ru.',
  });
  const password = field('Пароль приложения', 'password', {
    type: 'password',
    required: true,
    hint: 'Это не обычный пароль от почты, а отдельный, только для сайта.',
  });
  const server = field('Сервер исходящей почты', 'server', {
    placeholder: 'smtp.example.ru',
    hint: 'Его пишут в справке вашей почты, в разделе про почтовые программы (SMTP).',
  });
  const to = field('Куда отправить пробное письмо', 'to', { type: 'email', value: view.email });
  server.label.hidden = true;
  email.input.addEventListener('change', () => {
    void installer.call('mailServer', email.input.value).then((reply) => {
      server.label.hidden = !reply.ok || reply.data !== null || !email.input.value.includes('@');
    });
  });
  show(
    'Почта сайта',
    h(
      'details',
      { open: true },
      h('summary', {}, 'Где взять пароль приложения'),
      h(
        'ul',
        {},
        h(
          'li',
          {},
          'Яндекс: Яндекс ID, раздел «Безопасность», «Пароли приложений», новый пароль для почты. В настройках Почты, «Почтовые программы», разрешите доступ по паролю приложения.',
        ),
        h(
          'li',
          {},
          'Mail.ru: настройки Mail ID, «Безопасность», «Пароли для внешних приложений», новый пароль с полным доступом к почте.',
        ),
      ),
      h(
        'div',
        { class: 'row' },
        button('Справка Яндекса', () => installer.call('openHelp', 'yandex')),
        button('Справка Mail.ru', () => installer.call('openHelp', 'mailru')),
      ),
    ),
    h(
      'form',
      {
        novalidate: true,
        submit: submit(() =>
          work('mail', 'mail', {
            email: email.input.value,
            password: password.input.value,
            server: server.input.value,
            to: to.input.value,
          }),
        ),
      },
      email.label,
      server.label,
      password.label,
      to.label,
      h('button', { type: 'submit', class: 'main' }, 'Отправить пробное письмо и подключить'),
    ),
    h(
      'div',
      { class: 'row' },
      button('Назад', () => siteScreen(view)),
    ),
  );
}

void loadInfo().then((loaded) => {
  info = loaded;
  document.title = info.title;
  connectScreen();
});
