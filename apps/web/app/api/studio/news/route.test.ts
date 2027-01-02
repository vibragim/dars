import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StudioRoute from '@/server/studio-route';

const service = {
  create: vi.fn(),
  update: vi.fn(),
  publish: vi.fn(),
  unpublish: vi.fn(),
  notify: vi.fn(),
  remove: vi.fn(),
};
const guard = vi.fn();
vi.mock('@/server/services', () => ({ newsPosts: () => service }));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: unknown) => guard(request, permission),
}));

const collection = await import('./route');
const item = await import('./[id]/route');
const ID = '0193d6f0-1111-7000-8000-00000000000b';
const ASSISTANT = { userId: 'assistant-1', role: 'assistant', mfaSatisfied: true };
const POST = {
  kind: 'live',
  title: 'Эфир: вопросы и ответы',
  body: '',
  link: 'https://t.me/example_channel',
  startsOn: '2027-01-15',
  startsTime: '19:30',
  platform: 'telegram',
};
const request = (method: string, body?: unknown, id = ID) =>
  new Request(`http://localhost:3000/api/studio/news/${id}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const ctx = (id = ID) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  for (const fn of Object.values(service)) {
    fn.mockReset();
    fn.mockResolvedValue({ ok: true });
  }
  guard.mockReset();
  guard.mockResolvedValue({ ok: true, user: ASSISTANT });
});

const SEEN = '2026-12-24T10:00:00.000Z';

describe('/api/studio/news', () => {
  it('вход — announcement.publish; отказ проверки — без действий', async () => {
    guard.mockResolvedValue({ ok: false, response: Response.json({}, { status: 403 }) });
    const body = { post: POST, publish: false, notify: false };
    expect((await collection.POST(request('POST', body))).status).toBe(403);
    expect((await item.PATCH(request('PATCH', POST), ctx())).status).toBe(403);
    expect((await item.POST(request('POST', { action: 'notify' }), ctx())).status).toBe(403);
    expect((await item.DELETE(request('DELETE'), ctx())).status).toBe(403);
    for (const call of guard.mock.calls) expect(call[1]).toBe('announcement.publish');
    for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
  });

  it('создание — от имени вошедшего: роль после проверки второго шага', async () => {
    guard.mockResolvedValue({
      ok: true,
      user: { userId: 'teacher-1', role: 'teacher', mfaSatisfied: false },
    });
    service.create.mockResolvedValueOnce({ ok: true, id: ID, recipients: null });
    const res = await collection.POST(request('POST', { post: POST, publish: true, notify: true }));
    expect(await res.json()).toEqual({ ok: true, id: ID, recipients: null });
    // без кода из приложения преподаватель действует как слушатель: сервис откажет
    expect(service.create).toHaveBeenCalledWith({ userId: 'teacher-1', role: 'listener' }, POST, {
      publish: true,
      notify: true,
    });
  });

  it('ошибка поля — 400 с полем и причиной для формы; прочие отказы — по коду', async () => {
    service.create.mockResolvedValueOnce({
      ok: false,
      error: 'invalid',
      field: 'startsTime',
      reason: 'past',
    });
    let res = await collection.POST(request('POST', { post: POST, publish: false, notify: false }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      ok: false,
      error: 'invalid',
      field: 'startsTime',
      reason: 'past',
    });
    for (const [error, status] of [
      ['forbidden', 403],
      ['module_off', 409],
      ['already', 409],
      ['past', 409],
      ['draft', 409],
      ['changed', 409],
      ['not_found', 404],
    ] as const) {
      service.notify.mockResolvedValueOnce({ ok: false, error });
      res = await item.POST(request('POST', { action: 'notify', seen: SEEN }), ctx());
      expect([error, res.status]).toEqual([error, status]);
    }
  });

  it('неизвестная площадка и лишние действия отклоняются до сервиса', async () => {
    const bad = { ...POST, platform: 'tiktok' };
    expect(
      (await collection.POST(request('POST', { post: bad, publish: false, notify: false }))).status,
    ).toBe(400);
    expect((await item.POST(request('POST', { action: 'close' }), ctx())).status).toBe(400);
    expect((await item.POST(request('POST', { action: 'publish' }), ctx())).status).toBe(400);
    // без версии не узнать, тот ли текст видел преподаватель
    expect((await item.POST(request('POST', { action: 'notify' }), ctx())).status).toBe(400);
    expect((await item.PATCH(request('PATCH', POST), ctx('не-uuid'))).status).toBe(404);
    expect(service.create).not.toHaveBeenCalled();
    expect(service.update).not.toHaveBeenCalled();
  });

  it('действия доходят до сервиса; уведомление отвечает, скольким людям', async () => {
    const seen = '2026-12-24T10:00:00.000Z';
    await item.POST(request('POST', { action: 'publish', seen }), ctx());
    expect(service.publish).toHaveBeenCalledWith(
      { userId: 'assistant-1', role: 'assistant' },
      ID,
      new Date(seen),
    );
    service.notify.mockResolvedValueOnce({ ok: true, recipients: 12 });
    const res = await item.POST(request('POST', { action: 'notify', seen }), ctx());
    expect(await res.json()).toEqual({ ok: true, recipients: 12 });
    expect(service.notify).toHaveBeenLastCalledWith(
      { userId: 'assistant-1', role: 'assistant' },
      ID,
      new Date(seen),
    );
    await item.PATCH(request('PATCH', { ...POST, publish: true }), ctx());
    expect(service.update).toHaveBeenCalledWith(
      { userId: 'assistant-1', role: 'assistant' },
      ID,
      POST,
      { publish: true, notify: false },
    );
    await item.DELETE(request('DELETE'), ctx());
    expect(service.remove).toHaveBeenCalledWith({ userId: 'assistant-1', role: 'assistant' }, ID);
  });
});
