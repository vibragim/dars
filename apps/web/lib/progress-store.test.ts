import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

let fetchMock: ReturnType<typeof vi.fn>;
const sent = (i: number): Array<{ slug: string; positionSec: number }> =>
  JSON.parse(fetchMock.mock.calls[i]![1].body as string).entries;
async function load() {
  vi.resetModules();
  return import('./progress-store');
}

beforeEach(() => {
  fetchMock = vi.fn(async () => new Response('{"ok":true}'));
  vi.stubGlobal('window', {
    localStorage: new MemoryStorage(),
    // через globalThis — чтобы работали поддельные таймеры теста
    setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id: number) => globalThis.clearTimeout(id),
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('отметка «Просмотрено» рукой', () => {
  it('гость: ставится и снимается на устройстве, страница узнаёт сразу', async () => {
    const store = await load();
    const seen: unknown[] = [];
    store.onDoneChange((c) => seen.push(c));
    store.record('a', 0, null, { owner: null, completed: true });
    store.record('a', 5, null, { owner: null });
    expect(await store.forget('a', null)).toBe(true);
    expect(store.readOne('a')).toBeNull();
    expect(seen).toEqual([
      { slug: 'a', done: true },
      { slug: 'a', done: false },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('вошедший: без ответа сервера отметка остаётся', async () => {
    const store = await load();
    store.record('a', 0, null, { owner: 'A', completed: true });
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 503 }));
    expect(await store.forget('a', 'A')).toBe(false);
    expect(store.readOne('a', 'A')?.c).toBe(true);
    expect(await store.forget('a', 'A')).toBe(true);
    expect(store.readOne('a', 'A')).toBeNull();
    expect(fetchMock.mock.calls.at(-1)![1]).toMatchObject({ method: 'DELETE' });
  });
});

describe('позиции на устройстве', () => {
  it('гость: пишет только на устройство, без запросов на сервер', async () => {
    const store = await load();
    store.record('a', 125.7, 1000, { owner: null });
    expect(store.readOne('a')).toMatchObject({ p: 125, d: 1000, c: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('досмотренный остаётся досмотренным при повторном просмотре', async () => {
    const store = await load();
    store.record('a', 990, 1000, { owner: null });
    store.record('a', 10, 1000, { owner: null });
    expect(store.readOne('a')?.c).toBe(true);
  });

  it('вошедший: первая запись уходит сразу, следующие — пачкой не чаще раза в 15 с', async () => {
    vi.useFakeTimers();
    const store = await load();
    store.record('a', 10, 1000, { owner: 'A' });
    store.record('a', 15, 1000, { owner: 'A' });
    store.record('b', 20, 1000, { owner: 'A' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(15_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sent(1).map((e) => [e.slug, e.positionSec])).toEqual([
      ['a', 15],
      ['b', 20],
    ]);
    vi.useRealTimers();
  });

  it('после входа гостевое переходит в аккаунт и уходит на сервер один раз', async () => {
    const store = await load();
    store.record('a', 100, 1000, { owner: null });
    store.record('b', 200, 1000, { owner: null });
    await store.syncOwner('A');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sent(0)).toHaveLength(2);
    expect(store.readAll(null)).toEqual({}); // следующий гость их не увидит
    expect(store.readOne('a', 'A')?.p).toBe(100);
    await store.syncOwner('A');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('сеанс кончился сам: место не теряется и уходит на сервер после нового входа', async () => {
    vi.useFakeTimers();
    const store = await load();
    await store.syncOwner('A');
    store.record('a', 10, 1000, { owner: 'A' }); // ушло сразу
    vi.advanceTimersByTime(1000);
    store.record('a', 425, 1000, { owner: 'A' }); // ждёт пачки, а сеанса уже нет
    await store.syncOwner(null);
    expect(store.readAll(null)).toEqual({}); // гостю чужое не показываем
    await store.syncOwner('A');
    expect(store.readOne('a', 'A')?.p).toBe(425);
    const last = sent(fetchMock.mock.calls.length - 1);
    expect(last).toEqual([expect.objectContaining({ slug: 'a', positionSec: 425 })]);
    vi.useRealTimers();
  });

  it('человек вышел сам: его записей на устройстве не остаётся', async () => {
    const store = await load();
    await store.syncOwner('A');
    store.record('a', 10, 1000, { owner: 'A' });
    store.forgetAccount();
    expect(store.readAll('A')).toEqual({});
    await store.syncOwner(null);
    await store.syncOwner('A');
    expect(store.readAll('A')).toEqual({});
  });

  it('история одного аккаунта не попадает в другой на том же устройстве', async () => {
    vi.useFakeTimers();
    const store = await load();
    await store.syncOwner('A');
    store.record('a', 10, 1000, { owner: 'A' }); // ушло сразу
    store.record('secret', 50, 1000, { owner: 'A' }); // ждёт пачки
    // A вышел, B вошёл раньше, чем ушла пачка
    await store.syncOwner(null);
    await store.syncOwner('B');
    vi.advanceTimersByTime(60_000);
    const all = fetchMock.mock.calls.flatMap((_, i) => sent(i));
    expect(all.map((e) => e.slug)).not.toContain('secret');
    expect(store.readAll('A')).toEqual({});
    expect(store.readAll(null)).toEqual({});
    vi.useRealTimers();
  });

  it('много записей уходит пачками по 40', async () => {
    const store = await load();
    for (let i = 0; i < 100; i++) store.record(`s${i}`, 10, 100, { owner: null });
    await store.syncOwner('A');
    expect(fetchMock.mock.calls.map((_, i) => sent(i).length)).toEqual([40, 40, 20]);
  });

  it('если сервер не принял, повторит при следующем заходе', async () => {
    const store = await load();
    store.record('a', 100, 1000, { owner: null });
    fetchMock.mockResolvedValueOnce(new Response('', { status: 500 }));
    await store.syncOwner('A');
    await store.syncOwner('A');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sent(1).map((e) => e.slug)).toEqual(['a']);
  });

  it('хранит не больше 300 последних уроков', async () => {
    const store = await load();
    for (let i = 0; i < 320; i++) store.record(`s${i}`, 10, 100, { owner: null });
    expect(Object.keys(store.readAll())).toHaveLength(300);
  });

  it('испорченные данные на устройстве не ломают страницу', async () => {
    const store = await load();
    (window.localStorage as unknown as MemoryStorage).setItem('it:progress:v1', '{нет');
    expect(store.readAll()).toEqual({});
    store.record('a', 10, 100, { owner: null });
    expect(store.readOne('a')?.p).toBe(10);
  });
});

describe('с какого места продолжить', () => {
  const server = (positionSec: number, at: number, completed = false) => ({
    positionSec,
    completed,
    at,
  });
  const device = (p: number, t: number, c = false) => ({ p, d: 1000, c, t });

  it('берёт более позднее: устройство после переключения вкладки, сервер после другого устройства', async () => {
    const { pickResume } = await load();
    // слушал здесь после загрузки страницы: на устройстве новее, чем пришло с сервера
    expect(pickResume(server(120, 1_000), device(600, 2_000))).toBe(600);
    // потом слушал на телефоне: на сервере новее
    expect(pickResume(server(900, 3_000), device(600, 2_000))).toBe(900);
    expect(pickResume(server(300, 1_000), null)).toBe(300);
    expect(pickResume(null, device(450, 1_000))).toBe(450);
    expect(pickResume(null, null)).toBeNull();
  });

  it('досмотренное и первые 10 секунд — с начала; решает более позднее событие', async () => {
    const { pickResume } = await load();
    expect(pickResume(server(5, 1_000), null)).toBeNull();
    expect(pickResume(server(990, 1_000, true), null)).toBeNull();
    // досмотрел на другом устройстве, здесь пересматривает
    expect(pickResume(server(990, 1_000, true), device(300, 2_000))).toBe(300);
    // досмотрел здесь, потом пересматривал на другом устройстве
    expect(pickResume(server(200, 3_000), device(990, 2_000, true))).toBe(200);
  });

  it('испорченная запись на устройстве не мешает взять место с сервера', async () => {
    const { pickResume } = await load();
    const broken = { p: 'x', d: null, c: false, t: Number.NaN } as unknown as Parameters<
      typeof pickResume
    >[1];
    expect(pickResume(server(300, 1_000), broken)).toBe(300);
    expect(pickResume(null, broken)).toBeNull();
  });
});
