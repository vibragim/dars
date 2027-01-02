/**
 * Связь со встроенными плеерами через postMessage — без загрузки их скриптов
 * на нашу страницу (строгая CSP, без внешних CDN). Нужны текущее время,
 * длительность и конец ролика: для «Продолжить», «Сохранить момент» и
 * «Следующая серия».
 */
export type PlayerEvent =
  | { kind: 'time'; currentTime: number; duration?: number }
  | { kind: 'duration'; duration: number }
  | { kind: 'ended' }
  | { kind: 'playing' }
  | { kind: 'paused' };

export const YOUTUBE_ORIGIN = 'https://www.youtube-nocookie.com';
export const RUTUBE_ORIGIN = 'https://rutube.ru';

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e6 ? v : undefined;

function parseJson(data: unknown): Record<string, unknown> | null {
  if (typeof data === 'object' && data !== null) return data as Record<string, unknown>;
  if (typeof data !== 'string' || data.length > 100_000) return null;
  try {
    const value: unknown = JSON.parse(data);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Сообщения виджета YouTube (тот же протокол, что у его iframe API). */
export function parseYoutube(data: unknown): PlayerEvent[] {
  const msg = parseJson(data);
  if (!msg) return [];
  const events: PlayerEvent[] = [];
  const info = msg.info;
  if (msg.event === 'onStateChange') {
    if (info === 0) events.push({ kind: 'ended' });
    if (info === 1) events.push({ kind: 'playing' });
    if (info === 2) events.push({ kind: 'paused' });
  }
  if (msg.event === 'infoDelivery' && typeof info === 'object' && info !== null) {
    const i = info as Record<string, unknown>;
    const currentTime = num(i.currentTime);
    const duration = num(i.duration);
    if (currentTime !== undefined) {
      events.push(
        duration ? { kind: 'time', currentTime, duration } : { kind: 'time', currentTime },
      );
    } else if (duration) events.push({ kind: 'duration', duration });
    if (i.playerState === 0) events.push({ kind: 'ended' });
  }
  return events;
}

/** Сообщения плеера Rutube (player:*). */
export function parseRutube(data: unknown): PlayerEvent[] {
  const msg = parseJson(data);
  if (!msg || typeof msg.type !== 'string') return [];
  const d = (typeof msg.data === 'object' && msg.data !== null ? msg.data : {}) as Record<
    string,
    unknown
  >;
  switch (msg.type) {
    case 'player:currentTime': {
      const t = num(d.time);
      return t === undefined ? [] : [{ kind: 'time', currentTime: t }];
    }
    case 'player:durationChange': {
      const t = num(d.duration);
      return t ? [{ kind: 'duration', duration: t }] : [];
    }
    case 'player:playComplete':
      return [{ kind: 'ended' }];
    case 'player:changeState':
      return d.state === 'playing'
        ? [{ kind: 'playing' }]
        : d.state === 'paused'
          ? [{ kind: 'paused' }]
          : d.state === 'stopped'
            ? [{ kind: 'ended' }]
            : [];
    default:
      return [];
  }
}

/** Подписаться на события плеера в iframe. Сообщения чужих окон и доменов игнорируются. */
export function connectEmbed(
  iframe: HTMLIFrameElement,
  provider: 'youtube' | 'rutube' | 'vk',
  onEvent: (e: PlayerEvent) => void,
): () => void {
  if (provider === 'vk') return () => {}; // VK отдаёт события только через свой скрипт
  const origin = provider === 'youtube' ? YOUTUBE_ORIGIN : RUTUBE_ORIGIN;
  const parse = provider === 'youtube' ? parseYoutube : parseRutube;
  const onMessage = (event: MessageEvent) => {
    if (event.origin !== origin || event.source !== iframe.contentWindow) return;
    for (const e of parse(event.data)) onEvent(e);
  };
  window.addEventListener('message', onMessage);
  // YouTube начинает присылать события после «listening»; повторяем, пока плеер грузится.
  let tries = 0;
  const hello = () => {
    if (provider !== 'youtube' || !iframe.contentWindow) return;
    iframe.contentWindow.postMessage(
      JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }),
      origin,
    );
  };
  iframe.addEventListener('load', hello);
  const timer = window.setInterval(() => {
    hello();
    if (++tries >= 10) window.clearInterval(timer);
  }, 1000);
  return () => {
    window.removeEventListener('message', onMessage);
    iframe.removeEventListener('load', hello);
    window.clearInterval(timer);
  };
}
