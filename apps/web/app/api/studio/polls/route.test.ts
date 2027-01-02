import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StudioRoute from '@/server/studio-route';

const service = {
  create: vi.fn(),
  update: vi.fn(),
  publish: vi.fn(),
  unpublish: vi.fn(),
  close: vi.fn(),
  reopen: vi.fn(),
  remove: vi.fn(),
};
const guard = vi.fn();
vi.mock('@/server/services', () => ({ polls: () => service }));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: unknown) => guard(request, permission),
}));

const collection = await import('./route');
const item = await import('./[id]/route');
const ID = '0193d6f0-1111-7000-8000-00000000000a';
const EDITOR = { userId: 'editor-1', role: 'editor', mfaSatisfied: true };
const POLL = {
  question: 'Какую книгу читать?',
  options: ['Сира', 'Рияд ас-салихин'],
  multiple: false,
  place: null,
  closesOn: null,
};
const request = (method: string, body?: unknown, id = ID) =>
  new Request(`http://localhost:3000/api/studio/polls/${id}`, {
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
  guard.mockResolvedValue({ ok: true, user: EDITOR });
});

describe('/api/studio/polls', () => {
  it('вход — poll.create; отказ проверки — без действий', async () => {
    guard.mockResolvedValue({ ok: false, response: Response.json({}, { status: 403 }) });
    expect((await collection.POST(request('POST', { poll: POLL, publish: false }))).status).toBe(
      403,
    );
    expect((await item.PATCH(request('PATCH', POLL), ctx())).status).toBe(403);
    expect((await item.POST(request('POST', { action: 'close' }), ctx())).status).toBe(403);
    expect((await item.DELETE(request('DELETE'), ctx())).status).toBe(403);
    for (const call of guard.mock.calls) expect(call[1]).toBe('poll.create');
    for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
  });

  it('создание — от имени вошедшего; ответ — только id', async () => {
    service.create.mockResolvedValueOnce({ ok: true, id: ID });
    const res = await collection.POST(request('POST', { poll: POLL, publish: true }));
    expect(await res.json()).toEqual({ ok: true, id: ID });
    expect(service.create).toHaveBeenCalledWith({ userId: 'editor-1', role: 'editor' }, POLL, {
      publish: true,
    });
  });

  it('ошибка поля — 400 с полем и причиной для формы', async () => {
    service.create.mockResolvedValueOnce({
      ok: false,
      error: 'invalid',
      field: 'options',
      reason: 'duplicate',
    });
    const res = await collection.POST(request('POST', { poll: POLL, publish: false }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: 'invalid',
      field: 'options',
      reason: 'duplicate',
    });
  });

  it('действия идут в свой метод сервиса; отказы — свои коды', async () => {
    const seen = '2026-12-24T10:00:00.123Z';
    await item.POST(request('POST', { action: 'publish', seen }), ctx());
    await item.POST(request('POST', { action: 'unpublish' }), ctx());
    await item.POST(request('POST', { action: 'close' }), ctx());
    const reopen = { action: 'reopen', closesOn: '2027-01-10' };
    await item.POST(request('POST', { ...reopen, open: false }), ctx());
    expect((await item.POST(request('POST', reopen), ctx())).status).toBe(400);
    await item.PATCH(request('PATCH', POLL), ctx());
    await item.PATCH(request('PATCH', { ...POLL, publish: true }), ctx());
    await item.DELETE(request('DELETE'), ctx());
    const actor = { userId: 'editor-1', role: 'editor' };
    // публикуется версия, которую видел публикующий
    expect(service.publish).toHaveBeenCalledWith(actor, ID, new Date(seen));
    expect(service.unpublish).toHaveBeenCalledWith(actor, ID);
    expect(service.close).toHaveBeenCalledWith(actor, ID);
    expect(service.reopen).toHaveBeenCalledWith(actor, ID, '2027-01-10', false);
    expect(service.update).toHaveBeenNthCalledWith(1, actor, ID, POLL, { publish: false });
    expect(service.update).toHaveBeenNthCalledWith(2, actor, ID, POLL, { publish: true });
    expect(service.remove).toHaveBeenCalledWith(actor, ID);

    for (const [code, status] of [
      ['forbidden', 403],
      ['not_found', 404],
      ['has_votes', 409],
      ['closes_past', 409],
      ['published', 409],
      ['changed', 409],
    ] as const) {
      service.unpublish.mockResolvedValueOnce({ ok: false, error: code });
      const res = await item.POST(request('POST', { action: 'unpublish' }), ctx());
      expect([code, res.status]).toEqual([code, status]);
    }
  });

  it('неверный id или тело — без вызова сервиса', async () => {
    expect((await item.POST(request('POST', { action: 'close' }, 'x'), ctx('x'))).status).toBe(404);
    expect((await item.POST(request('POST', { action: 'explode' }), ctx())).status).toBe(400);
    // публикация без увиденной версии или с мусором вместо неё
    expect((await item.POST(request('POST', { action: 'publish' }), ctx())).status).toBe(400);
    expect(
      (await item.POST(request('POST', { action: 'publish', seen: 'вчера' }), ctx())).status,
    ).toBe(400);
    expect((await item.PATCH(request('PATCH', { ...POLL, publish: 'да' }), ctx())).status).toBe(
      400,
    );
    expect((await item.PATCH(request('PATCH', { ...POLL, options: 'Да' }), ctx())).status).toBe(
      400,
    );
    for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
  });
});
