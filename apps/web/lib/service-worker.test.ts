import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

/**
 * Push в service worker (public/sw.js, ADR 0020): что показывается и куда ведёт
 * нажатие. Сообщение приходит со службы push, и чужой адрес или картинка в нём
 * не должны открываться от имени сайта.
 */
const SOURCE = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://lectures.example';

type Shown = { title: string; options: Record<string, unknown> };
type Tab = { url: string; focused: boolean; focus: () => Promise<Tab> };

function worker() {
  const handlers = new Map<string, (event: unknown) => void>();
  const shown: Shown[] = [];
  const opened: string[] = [];
  const tabs: Tab[] = [];
  const posts: Array<{ url: string; body: unknown; credentials: unknown }> = [];
  const subscribed: unknown[] = [];
  const self = {
    location: new URL(`${ORIGIN}/sw.js?v=test`),
    addEventListener: (type: string, fn: (event: unknown) => void) => handlers.set(type, fn),
    skipWaiting: () => undefined,
    registration: {
      showNotification: async (title: string, options: Record<string, unknown>) => {
        shown.push({ title, options });
      },
      pushManager: {
        subscribe: async (options: unknown) => {
          subscribed.push(options);
          return {
            endpoint: 'https://fcm.googleapis.com/fcm/send/fresh',
            toJSON: () => ({ keys: { p256dh: 'P256', auth: 'AUTH' } }),
          };
        },
      },
    },
    clients: {
      matchAll: async () => tabs,
      openWindow: async (url: string) => {
        opened.push(url);
        return null;
      },
    },
  };
  const fetch = async (url: string, init: { body: string; credentials: unknown }) => {
    posts.push({ url, body: JSON.parse(init.body), credentials: init.credentials });
    return new Response('{}');
  };
  runInNewContext(SOURCE, { self, URL, Headers, Response, fetch, caches: {} });

  async function fire(type: string, event: Record<string, unknown>) {
    let pending: Promise<unknown> = Promise.resolve();
    handlers.get(type)?.({
      ...event,
      waitUntil: (p: Promise<unknown>) => {
        pending = p;
      },
    });
    await pending;
  }
  const push = (payload: unknown) =>
    fire('push', {
      data:
        payload === undefined
          ? null
          : {
              json: () => (typeof payload === 'string' ? JSON.parse(payload) : payload),
            },
    });
  const tab = (url: string) => {
    const t: Tab = {
      url,
      focused: false,
      focus: async () => {
        t.focused = true;
        return t;
      },
    };
    tabs.push(t);
    return t;
  };
  return { fire, push, tab, shown, opened, posts, subscribed };
}

describe('push: что показать', () => {
  it('заголовок, текст, метка, значок и путь на сайте', async () => {
    const w = worker();
    await w.push({
      title: 'Эфир: вопросы и ответы',
      body: '25 декабря в 19:30 (Москва)',
      url: '/news/01a2?from=push#top',
      tag: 'news:01a2',
      icon: '/site/demo/icon-192.png',
    });
    expect(w.shown).toEqual([
      {
        title: 'Эфир: вопросы и ответы',
        options: {
          body: '25 декабря в 19:30 (Москва)',
          data: { url: '/news/01a2?from=push#top' },
          tag: 'news:01a2',
          icon: '/site/demo/icon-192.png',
        },
      },
    ]);
  });

  it('чужой адрес и чужая картинка не проходят: нажатие ведёт на Главную, значка нет', async () => {
    const w = worker();
    for (const [url, icon] of [
      ['https://evil.example/login', 'https://evil.example/i.png'],
      ['//evil.example/login', '//evil.example/i.png'],
      // путь, который после разбора начинается с //, — тоже адрес чужого сайта
      ['/.//evil.example/login', '/x/..//evil.example/i.png'],
      ['javascript:alert(1)', 'data:image/png;base64,AAAA'],
      [42, { src: '/site/x.png' }],
    ]) {
      await w.push({ title: 'Новость', body: '', url, tag: 't', icon });
    }
    for (const { options } of w.shown) {
      expect(options.data).toEqual({ url: '/' });
      expect(options).not.toHaveProperty('icon');
    }
    expect(w.shown).toHaveLength(5);
  });

  it('изменения записи: та же метка и снова звук (renotify); без метки — нельзя', async () => {
    const w = worker();
    await w.push({
      title: 'Изменения: эфир',
      body: '',
      url: '/news/1',
      tag: 'news:1',
      renotify: true,
    });
    await w.push({ title: 'Без метки', body: '', url: '/', renotify: true });
    await w.push({ title: 'Не да', body: '', url: '/', tag: 'news:2', renotify: 'yes' });
    expect(w.shown.map((s) => s.options.renotify)).toEqual([true, undefined, undefined]);
    expect(w.shown[0]?.options.tag).toBe('news:1');
  });

  it('пустое или испорченное сообщение: имя сайта вместо заголовка, без метки', async () => {
    const w = worker();
    await w.push(undefined);
    await w.push('{не json');
    await w.push({ title: 7, body: ['x'] });
    expect(w.shown).toEqual(
      Array(3).fill({ title: 'lectures.example', options: { body: '', data: { url: '/' } } }),
    );
  });

  it('длинный текст обрезается: заголовок до 200 знаков, текст до 500', async () => {
    const w = worker();
    await w.push({ title: 'з'.repeat(300), body: 'т'.repeat(900), url: '/' });
    expect(w.shown[0]?.title).toHaveLength(200);
    expect(w.shown[0]?.options.body).toHaveLength(500);
  });
});

describe('push: нажатие на уведомление', () => {
  const click = (w: ReturnType<typeof worker>, url: unknown) => {
    const note = { closed: false, data: { url }, close: () => (note.closed = true) };
    return w.fire('notificationclick', { notification: note }).then(() => note);
  };

  it('страница уже открыта — переходим к ней, вторую не открываем', async () => {
    const w = worker();
    const other = w.tab(`${ORIGIN}/`);
    const same = w.tab(`${ORIGIN}/news/01a2`);
    const note = await click(w, '/news/01a2');
    expect(note.closed).toBe(true);
    expect(same.focused).toBe(true);
    expect(other.focused).toBe(false);
    expect(w.opened).toEqual([]);
  });

  it('страницы нет — открываем её на этом сайте; чужой адрес — Главную', async () => {
    const w = worker();
    const lectures = w.tab(`${ORIGIN}/lectures`);
    await click(w, '/news/01a2');
    await click(w, 'https://evil.example/login');
    await click(w, undefined);
    expect(w.opened).toEqual([`${ORIGIN}/news/01a2`, `${ORIGIN}/`, `${ORIGIN}/`]);
    expect(lectures.focused).toBe(false);
  });
});

describe('push: браузер сменил подписку', () => {
  const OLD = 'https://fcm.googleapis.com/fcm/send/old';

  it('подписываемся заново тем же ключом и просим перенести старую подписку', async () => {
    const w = worker();
    const key = new Uint8Array([4, 1, 2, 3]).buffer;
    await w.fire('pushsubscriptionchange', {
      oldSubscription: { endpoint: OLD, options: { applicationServerKey: key } },
      newSubscription: null,
    });
    expect(w.subscribed).toEqual([{ userVisibleOnly: true, applicationServerKey: key }]);
    expect(w.posts).toEqual([
      {
        url: '/api/me/push',
        credentials: 'same-origin',
        body: {
          // перенос, а не новая подписка: сайт проверит, что старая — того, кто вошёл
          action: 'resubscribe',
          oldEndpoint: OLD,
          endpoint: 'https://fcm.googleapis.com/fcm/send/fresh',
          keys: { p256dh: 'P256', auth: 'AUTH' },
        },
      },
    ]);
  });

  it('новая подписка уже есть — берём её; без старой — ничего не делаем', async () => {
    const w = worker();
    const fresh = {
      endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/new',
      toJSON: () => ({ keys: { p256dh: 'N', auth: 'M' } }),
    };
    await w.fire('pushsubscriptionchange', {
      oldSubscription: { endpoint: OLD, options: { applicationServerKey: null } },
      newSubscription: fresh,
    });
    // чью подписку меняют, неизвестно: к тому, кто сейчас вошёл, её не привязываем
    await w.fire('pushsubscriptionchange', { oldSubscription: null, newSubscription: fresh });
    await w.fire('pushsubscriptionchange', { oldSubscription: null, newSubscription: null });
    expect(w.subscribed).toEqual([]);
    expect(w.posts).toEqual([
      {
        url: '/api/me/push',
        credentials: 'same-origin',
        body: {
          action: 'resubscribe',
          oldEndpoint: OLD,
          endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/new',
          keys: { p256dh: 'N', auth: 'M' },
        },
      },
    ]);
  });
});
