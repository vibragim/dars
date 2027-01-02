import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StudioRoute from '@/server/studio-route';

const searchPlaces = vi.fn();
const guard = vi.fn();
vi.mock('@/server/services', () => ({ db: () => 'db' }));
vi.mock('@/server/site-config', () => ({
  getTextContext: async () => ({ locale: 'ru', main: 'ru' }),
}));
vi.mock('@/server/places', () => ({ searchPlaces: (...a: unknown[]) => searchPlaces(...a) }));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: unknown) => guard(request, permission),
}));

const { GET } = await import('./route');
const call = (q: string) => GET(new Request(`http://localhost:3000/api/studio/places?q=${q}`));

beforeEach(() => {
  searchPlaces.mockReset();
  searchPlaces.mockResolvedValue([]);
  guard.mockReset();
  guard.mockResolvedValue({
    ok: true,
    user: { userId: 'u', role: 'assistant', mfaSatisfied: true },
  });
});

describe('GET /api/studio/places', () => {
  it('для создающих опросы или тесты; иначе без поиска', async () => {
    guard.mockResolvedValueOnce({ ok: false, response: Response.json({}, { status: 403 }) });
    expect((await call('Сира')).status).toBe(403);
    expect(guard.mock.calls[0]?.[1]).toEqual(['poll.create', 'quiz.create']);
    expect(searchPlaces).not.toHaveBeenCalled();
  });

  it('ищет по словам, запрос не длиннее 100 знаков', async () => {
    await call(encodeURIComponent('я'.repeat(300)));
    expect(searchPlaces).toHaveBeenCalledWith('db', 'я'.repeat(100));
  });

  it('название — строкой на языке кабинета; slug и лишнее не уходят', async () => {
    searchPlaces.mockResolvedValueOnce([
      { kind: 'lesson', id: 'l1', slug: 's', title: { ru: 'Урок', ar: 'درس' }, published: false },
    ]);
    expect(await (await call('Урок')).json()).toEqual({
      ok: true,
      places: [{ kind: 'lesson', id: 'l1', published: false, title: 'Урок' }],
    });
  });
});
