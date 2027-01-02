/*
 * Service worker сайта.
 * - Страницы: сначала сеть; без сети — страница /offline (личные страницы не кэшируем).
 * - Статика Next.js (/_next/static, имена с хэшем): из кэша; картинки сайта (/site): из кэша с обновлением.
 * - API и всё остальное не трогаем.
 * - Push (ADR 0020): показать уведомление и по нажатию открыть страницу сайта.
 */
// Версия приходит из адреса регистрации (/sw.js?v=<сборка>): новая сборка — новый кэш.
const VERSION = new URL(self.location.href).searchParams.get('v') || 'dev';
const STATIC = `it-static-${VERSION}`;
const OFFLINE_URL = '/offline';

/**
 * Страница «нет сети» хранится целиком и без скриптов: её показывают вместо любой
 * другой, а недокачанный скрипт или чужой адрес превращали её в «временный сбой».
 * Стили и знак сайта кладём рядом. Кнопка на ней — обычная ссылка.
 */
async function saveOffline() {
  const cache = await caches.open(STATIC);
  const response = await fetch(OFFLINE_URL, { cache: 'reload' });
  if (!response.ok) throw new Error('offline page');
  const html = (await response.text())
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<link\b[^>]*\bas="script"[^>]*>/gi, '');
  const files = [...html.matchAll(/(?:href|src)="(\/(?:_next\/static|site)\/[^"]+)"/g)].map((m) =>
    m[1].replaceAll('&amp;', '&'),
  );
  await cache.addAll([...new Set(files)]);
  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  await cache.put(OFFLINE_URL, new Response(html, { headers }));
}

self.addEventListener('install', (event) => {
  event.waitUntil(saveOffline().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith('it-') && k !== STATIC).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() => caches.match(OFFLINE_URL).then((r) => r || Response.error())),
    );
    return;
  }
  // Логотип могут заменить под тем же именем: показываем из кэша и сразу обновляем кэш.
  if (url.pathname.startsWith('/site/')) {
    const fresh = fetch(request).then(async (response) => {
      if (response.ok) await (await caches.open(STATIC)).put(request, response.clone());
      return response;
    });
    event.waitUntil(fresh.catch(() => {}));
    event.respondWith(caches.match(request).then((hit) => hit || fresh));
    return;
  }
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(STATIC).then((cache) => cache.put(request, copy));
            }
            return response;
          }),
      ),
    );
  }
});

/*
 * Push: сообщение сайта — {title, body, url, tag, icon, renotify}. Показываем
 * только текст; адрес для нажатия — только путь на этом сайте: чужой адрес в
 * сообщении не откроется. Одинаковая метка заменяет уже показанное
 * уведомление (повтор доставки не даёт второго); renotify — замена с
 * изменениями записи, о ней снова дают знать звуком.
 */
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

/**
 * Путь на этом сайте из сообщения; иначе — Главная. Путь вида //host (из
 * «/.//host») читался бы как адрес другого сайта — его тоже не пропускаем.
 */
function sitePath(value) {
  try {
    const url = new URL(typeof value === 'string' ? value : '/', self.location.origin);
    if (url.origin !== self.location.origin || url.pathname.startsWith('//')) return '/';
    return url.pathname + url.search + url.hash;
  } catch {
    return '/';
  }
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = (event.data && event.data.json()) || {};
  } catch {
    data = {};
  }
  const title = text(data.title, 200) || self.location.hostname;
  const tag = text(data.tag, 100);
  const icon = text(data.icon, 200);
  event.waitUntil(
    self.registration.showNotification(title, {
      body: text(data.body, 500),
      data: { url: sitePath(data.url) },
      ...(tag ? { tag } : {}),
      // без метки браузер renotify не принимает
      ...(tag && data.renotify === true ? { renotify: true } : {}),
      ...(icon && sitePath(icon) === icon ? { icon } : {}),
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(
    sitePath(event.notification.data && event.notification.data.url),
    self.location.origin,
  );
  event.waitUntil(
    (async () => {
      // эта страница уже открыта — переходим к ней, а не открываем вторую
      const tabs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const same = tabs.find((tab) => tab.url === target.href);
      if (same && 'focus' in same) return same.focus();
      return self.clients.openWindow(target.href);
    })(),
  );
});

/*
 * Браузер сменил подписку (истекла, сброшена): подписываемся заново тем же
 * ключом сервера и просим сайт перенести старую подписку на новую. Сайт
 * переносит, только если старая — того, кто сейчас вошёл: иначе в браузере,
 * где вошёл другой человек, push прежнего ушёл бы ему. Старого адреса браузер
 * не дал — переносить нечего (человек включит push заново в настройках).
 * Вышли из аккаунта — сайт ответит отказом, и подписка останется только в
 * браузере; старый адрес служба push отвергнет, и обработчик его удалит.
 */
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      const old = event.oldSubscription;
      if (!old || typeof old.endpoint !== 'string') return;
      const key = old.options && old.options.applicationServerKey;
      const sub =
        event.newSubscription ||
        (key &&
          (await self.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: key,
          })));
      if (!sub) return;
      const keys = sub.toJSON().keys || {};
      await fetch('/api/me/push', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'resubscribe',
          oldEndpoint: old.endpoint,
          endpoint: sub.endpoint,
          keys: { p256dh: keys.p256dh || '', auth: keys.auth || '' },
        }),
      });
    })().catch(() => {}),
  );
});
