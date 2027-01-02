// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clampZoom,
  createRangeLoader,
  MAX_PIXELS,
  outputScale,
  pageAt,
  parsePageNumber,
  savedPlace,
  savePlace,
  ZOOM,
} from './pdf-reader';

describe('масштаб и чёткость', () => {
  it('масштаб не выходит за пределы', () => {
    expect([0.2, 1, 2.5, 99, NaN].map(clampZoom)).toEqual([1, 1, 2.5, ZOOM.max, 1]);
  });

  it('на экране с высокой плотностью — чётко, но холст не больше предела', () => {
    expect(outputScale(390, 550, 3)).toBe(3);
    const big = outputScale(2000, 2800, 3);
    expect(2000 * 2800 * big ** 2).toBeCloseTo(MAX_PIXELS, -2);
    expect(outputScale(0, 0, 2)).toBe(1);
  });
});

describe('страницы', () => {
  it('какая страница на этой высоте', () => {
    const tops = [0, 100, 200, 300];
    expect([-5, 0, 99, 100, 250, 9999].map((y) => pageAt(tops, y))).toEqual([1, 1, 1, 2, 3, 4]);
    expect(pageAt([0], 50)).toBe(1);
  });

  it('введённый номер: целое в пределах книги', () => {
    expect(
      ['12', ' 3 ', '0', '999', '', 'abc', '-1', '1.5'].map((v) => parsePageNumber(v, 40)),
    ).toEqual([12, 3, 1, 40, null, null, null, null]);
  });
});

describe('место чтения на устройстве', () => {
  let data: Map<string, string>;
  beforeEach(() => {
    data = new Map();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => void data.set(k, v),
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('у каждого файла своё; новое заменяет прежнее', () => {
    savePlace('a', { page: 3, part: 0.25 });
    savePlace('b', { page: 7, part: 0 });
    savePlace('a', { page: 4, part: 0.51239 });
    expect(savedPlace('a')).toEqual({ page: 4, part: 0.512 });
    expect(savedPlace('b')).toEqual({ page: 7, part: 0 });
    expect(savedPlace('c')).toBeNull();
  });

  it('хранит 50 последних; испорченную запись не читает', () => {
    for (let i = 0; i < 60; i++) savePlace(`f${i}`, { page: 1, part: 0 });
    expect(savedPlace('f9')).toBeNull();
    expect(savedPlace('f59')).not.toBeNull();
    data.set('it:read', '[["x","2",0],["y",2,5],null]');
    expect([savedPlace('x'), savedPlace('y')]).toEqual([null, null]);
    data.set('it:read', '{');
    expect(savedPlace('x')).toBeNull();
  });
});

describe('загрузка кусками', () => {
  const part = (length: number, status = 206) => new Response(new Uint8Array(length), { status });
  const setup = (answers: Array<Response | Error>) => {
    const deliver = vi.fn();
    const onStall = vi.fn();
    const fetcher = vi.fn(async () => {
      const next = answers.shift();
      if (!next || next instanceof Error) throw next ?? new Error('offline');
      return next;
    });
    const loader = createRangeLoader({
      href: '/media/file/1',
      deliver,
      onStall,
      fetcher: fetcher as unknown as typeof fetch,
      wait: async () => {},
    });
    return { loader, deliver, onStall, fetcher };
  };

  it('просит ровно нужный кусок', async () => {
    const s = setup([part(10)]);
    await s.loader.request(20, 30);
    expect(s.fetcher).toHaveBeenCalledWith(
      '/media/file/1',
      expect.objectContaining({ headers: { Range: 'bytes=20-29' } }),
    );
    expect(s.deliver).toHaveBeenCalledWith(20, expect.any(Uint8Array));
  });

  it('обрыв, весь файл вместо куска и недокачанный кусок — повторяет', async () => {
    const s = setup([new Error('net'), part(10, 200), part(4), part(10)]);
    await s.loader.request(0, 10);
    expect(s.fetcher).toHaveBeenCalledTimes(4);
    expect(s.deliver).toHaveBeenCalledTimes(1);
    expect(s.onStall).not.toHaveBeenCalled();
  });

  it('связи нет — сообщает; «Повторить» просит недостающее', async () => {
    const s = setup([]);
    await s.loader.request(0, 10);
    expect(s.onStall).toHaveBeenLastCalledWith(true);
    s.fetcher.mockImplementation(async () => part(10));
    s.loader.retry();
    await vi.waitFor(() => expect(s.deliver).toHaveBeenCalledTimes(1));
    expect(s.onStall).toHaveBeenLastCalledWith(false);
  });

  it('закрыли — больше не просит и не отдаёт', async () => {
    const s = setup([part(10)]);
    s.loader.abort();
    await s.loader.request(0, 10);
    expect(s.fetcher).not.toHaveBeenCalled();
  });
});
