/**
 * Позиции просмотра на устройстве (localStorage). Работает и без входа.
 *
 * Устройством могут пользоваться несколько человек, поэтому записи разделены:
 * у гостя своё хранилище, у каждого вошедшего — своё. При входе гостевые
 * записи переходят в аккаунт и уходят на сервер. Когда человек выходит сам или
 * входит другой, записи аккаунта с устройства удаляются. Если же сеанс кончился
 * сам, они ждут: часть могла не дойти до сервера. Чужая история не попадает ни в
 * другой аккаунт, ни на экран следующему гостю.
 */
export type LocalProgress = { p: number; d: number | null; c: boolean; t: number };
/** null — гость, иначе id пользователя. */
export type Owner = string | null;

const GUEST_KEY = 'it:progress:v1';
const OWNER_KEY = 'it:progress:owner';
const userKey = (id: string) => `${GUEST_KEY}:u:${id}`;
const syncedKey = (id: string) => `${userKey(id)}:synced`;
const keyFor = (owner: Owner) => (owner ? userKey(owner) : GUEST_KEY);

const MAX_ENTRIES = 300;
const SEND_EVERY_MS = 15_000;
/** Записей в запросе: тело остаётся меньше 16 КБ даже с длинными адресами уроков. */
const BATCH = 40;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null; // приватный режим Safari и т. п.
  }
}

export function readAll(owner: Owner = null): Record<string, LocalProgress> {
  try {
    const raw = storage()?.getItem(keyFor(owner));
    const value: unknown = raw ? JSON.parse(raw) : {};
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, LocalProgress>)
      : {};
  } catch {
    return {};
  }
}

function writeAll(owner: Owner, all: Record<string, LocalProgress>): void {
  const entries = Object.entries(all);
  if (entries.length > MAX_ENTRIES) {
    entries.sort((a, b) => b[1].t - a[1].t);
    all = Object.fromEntries(entries.slice(0, MAX_ENTRIES));
  }
  try {
    storage()?.setItem(keyFor(owner), JSON.stringify(all));
  } catch {
    // переполнено или запрещено — позиция просто не сохранится на устройстве
  }
}

export function readOne(slug: string, owner: Owner = null): LocalProgress | null {
  return readAll(owner)[slug] ?? null;
}

/** Место урока, сохранённое на сервере у вошедшего; at — когда его записало устройство (мс). */
export type SavedPlace = { positionSec: number; completed: boolean; at: number };

/**
 * С какой секунды продолжить. Из места на сервере и записи на этом устройстве
 * берётся более позднее: после переключения вкладки «Видео»/«Аудио» или без
 * сети новее запись на устройстве, после прослушивания на другом устройстве —
 * на сервере. Досмотренное и первые 10 секунд — с начала (null).
 */
export function pickResume(server: SavedPlace | null, device: LocalProgress | null): number | null {
  const local =
    device && Number.isFinite(device.p) && Number.isFinite(device.t)
      ? { positionSec: device.p, completed: device.c === true, at: device.t }
      : null;
  const saved = server && (!local || server.at >= local.at) ? server : local;
  return saved && !saved.completed && saved.positionSec >= 10 ? saved.positionSec : null;
}

/** Досмотрено: явный конец или осталось меньше 30 с / 5 % (как на сервере). */
export function completedAt(p: number, d: number | null): boolean {
  return !!d && d > 0 && (d - p <= 30 || p / d >= 0.95);
}

type Entry = {
  slug: string;
  positionSec: number;
  durationSec: number | null;
  completed: boolean;
  at: number;
};
const toEntry = (slug: string, v: LocalProgress): Entry => ({
  slug,
  positionSec: v.p,
  durationSec: v.d,
  completed: v.c,
  at: v.t,
});

/** Неотправленное — только одного вошедшего; при смене аккаунта сбрасывается. */
const pending = new Map<string, Entry>();
let pendingOwner: Owner = null;
let lastSent = 0;
let timer: number | undefined;

function dropPending(): void {
  pending.clear();
  pendingOwner = null;
  if (timer !== undefined) window.clearTimeout(timer);
  timer = undefined;
}

async function send(entries: Entry[]): Promise<boolean> {
  for (let i = 0; i < entries.length; i += BATCH) {
    try {
      const response = await fetch('/api/progress', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ entries: entries.slice(i, i + BATCH) }),
        credentials: 'same-origin',
        keepalive: true, // долетит и при закрытии вкладки
      });
      if (!response.ok) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** Отправить накопленное сейчас (вызывать при паузе, конце, уходе со страницы). */
export function flush(): void {
  if (pending.size === 0 || pendingOwner === null) return;
  const batch = [...pending.values()];
  pending.clear();
  lastSent = Date.now();
  void send(batch);
}

export function record(
  slug: string,
  positionSec: number,
  durationSec: number | null,
  opts: { completed?: boolean; owner: Owner },
): void {
  const { owner } = opts;
  const all = readAll(owner);
  const prev = all[slug];
  const c = Boolean(prev?.c || opts.completed || completedAt(positionSec, durationSec));
  const entry: LocalProgress = {
    p: Math.floor(positionSec),
    d: durationSec ? Math.floor(durationSec) : (prev?.d ?? null),
    c,
    t: Date.now(),
  };
  all[slug] = entry;
  writeAll(owner, all);
  if (c !== (prev?.c ?? false)) announce(slug, c);
  if (owner === null) return; // гость: только на устройстве
  if (pendingOwner !== owner) dropPending();
  pendingOwner = owner;
  pending.set(slug, toEntry(slug, entry));
  if (opts.completed || Date.now() - lastSent >= SEND_EVERY_MS) flush();
  else if (timer === undefined) {
    timer = window.setTimeout(() => {
      timer = undefined;
      flush();
    }, SEND_EVERY_MS);
  }
}

/**
 * «Просмотрено» изменилось на этой странице: кнопка урока и отметка в списке рядом
 * обновляются сразу, не дожидаясь сервера.
 */
export type DoneChange = { slug: string; done: boolean };
const listeners = new Set<(change: DoneChange) => void>();
const announce = (slug: string, done: boolean) => {
  for (const l of listeners) l({ slug, done });
};
export function onDoneChange(listener: (change: DoneChange) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Снять «Просмотрено»: урок снова не начат. У вошедшего — сначала на сервере:
 * без связи отметка вернулась бы со следующей страницей. false — не получилось.
 */
export async function forget(slug: string, owner: Owner): Promise<boolean> {
  if (owner !== null) {
    pending.delete(slug); // неотправленное не должно вернуть отметку
    try {
      const response = await fetch('/api/progress', {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slug }),
        credentials: 'same-origin',
      });
      if (!response.ok) return false;
    } catch {
      return false;
    }
  }
  const all = readAll(owner);
  delete all[slug];
  writeAll(owner, all);
  announce(slug, false);
  return true;
}

function dropAccount(s: Storage, id: string): void {
  s.removeItem(userKey(id));
  s.removeItem(syncedKey(id));
}

/** Человек вышел сам: его записей на устройстве остаться не должно. */
export function forgetAccount(): void {
  dropPending();
  const s = storage();
  const id = s?.getItem(OWNER_KEY);
  if (!s || !id) return;
  dropAccount(s, id);
  s.removeItem(OWNER_KEY);
}

/**
 * Вызывается на каждой странице с текущим пользователем (или null).
 * Гость: сеанс кончился сам — записи ждут, пока войдёт тот же человек.
 * Вошёл другой: убрать с устройства записи прежнего и его неотправленное.
 * Вход: перенести гостевые записи в аккаунт и отправить на сервер всё,
 * что ещё не дошло (в том числе то, что не ушло из-за обрыва сети).
 */
export async function syncOwner(owner: Owner): Promise<void> {
  const s = storage();
  if (!s) return;
  const previous = s.getItem(OWNER_KEY) || null;
  if (previous !== owner) {
    dropPending();
    if (owner) {
      if (previous) dropAccount(s, previous);
      s.setItem(OWNER_KEY, owner);
    }
  }
  if (!owner) return;

  const guest = readAll(null);
  const mine = readAll(owner);
  for (const [slug, v] of Object.entries(guest)) {
    const m = mine[slug];
    if (!m || m.t < v.t) mine[slug] = { ...v, c: v.c || !!m?.c };
    else if (v.c) m.c = true;
  }
  if (Object.keys(guest).length > 0) {
    writeAll(owner, mine);
    s.removeItem(GUEST_KEY);
  }

  const since = Number(s.getItem(syncedKey(owner)) ?? 0);
  const startedAt = Date.now();
  const fresh = Object.entries(mine)
    .filter(([, v]) => v.t > since)
    .map(([slug, v]) => toEntry(slug, v));
  if (fresh.length === 0) return;
  if (await send(fresh)) s.setItem(syncedKey(owner), String(startedAt)); // иначе — при следующем заходе
}
