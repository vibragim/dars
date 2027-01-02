import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StudioRoute from '@/server/studio-route';

const LOCKED = '00000000-0000-4000-8000-000000000000';
const OTHERS = '00000000-0000-4000-8000-000000000001';
const result = (...args: unknown[]) =>
  args.includes(LOCKED)
    ? ({ ok: false, error: 'publish_needs_teacher' } as const)
    : args.includes(OTHERS)
      ? ({ ok: false, error: 'forbidden' } as const)
      : ({ ok: true } as const);
const rename = vi.fn(async (...args: unknown[]) => result(...args));
const move = vi.fn(async (...args: unknown[]) => result(...args));
const remove = vi.fn(async (...args: unknown[]) => result(...args));
const guard = vi.fn();
vi.mock('@/server/services', () => ({ attachments: () => ({ rename, move, remove }) }));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: string) => guard(request, permission),
}));

const { PATCH, DELETE } = await import('./route');
const ID = '0193d6f0-1111-7000-8000-000000000001';
const request = (method: string, body?: unknown) =>
  new Request(`http://localhost:3000/api/studio/attachments/${ID}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const patch = (id: string, body: unknown) =>
  PATCH(request('PATCH', body), { params: Promise.resolve({ id }) });
const del = (id: string) => DELETE(request('DELETE'), { params: Promise.resolve({ id }) });

beforeEach(() => {
  for (const f of [rename, move, remove]) f.mockClear();
  guard.mockReset();
  guard.mockResolvedValue({
    ok: true,
    user: { userId: 'editor-1', role: 'editor', mfaSatisfied: true },
  });
});

describe('PATCH /api/studio/attachments/[id]', () => {
  it('право content.edit; переименование и порядок от имени вошедшего', async () => {
    expect((await patch(ID, { title: 'Конспект' })).status).toBe(200);
    expect(guard).toHaveBeenCalledWith(expect.any(Request), 'content.edit');
    expect(rename).toHaveBeenCalledWith(
      { userId: 'editor-1', canPublish: false, canTrashOwnDraft: true },
      ID,
      'Конспект',
    );
    expect((await patch(ID, { move: 'down' })).status).toBe(200);
    expect(move).toHaveBeenCalledWith(ID, 'down');
  });

  it('подтверждённый файл редактор не переименует — 403', async () => {
    const res = await patch(LOCKED, { title: 'X' });
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([
      403,
      'publish_needs_teacher',
    ]);
  });

  it.each([
    ['пустое тело', {}],
    ['и название, и порядок', { title: 'X', move: 'up' }],
    ['неизвестное направление', { move: 'left' }],
  ])('%s — 400', async (_what, body) => {
    expect((await patch(ID, body)).status).toBe(400);
    expect(rename).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
  });

  it('неверный id — 404; отказ проверки — без изменений', async () => {
    expect((await patch('abc', { title: 'X' })).status).toBe(404);
    guard.mockResolvedValueOnce({ ok: false, response: Response.json({}, { status: 401 }) });
    expect((await patch(ID, { title: 'X' })).status).toBe(401);
    expect(rename).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/studio/attachments/[id]', () => {
  it('удаляет от имени вошедшего; подтверждённый файл — только преподаватель', async () => {
    expect((await del(ID)).status).toBe(200);
    expect(guard).toHaveBeenCalledWith(expect.any(Request), 'content.edit');
    // права из матрицы: редактор может удалить свой черновик, но не опубликовать
    expect(remove).toHaveBeenCalledWith(
      { userId: 'editor-1', canPublish: false, canTrashOwnDraft: true },
      ID,
    );
    guard.mockResolvedValue({
      ok: true,
      user: { userId: 'teacher-1', role: 'teacher', mfaSatisfied: true },
    });
    await del(ID);
    expect(remove).toHaveBeenLastCalledWith(
      { userId: 'teacher-1', canPublish: true, canTrashOwnDraft: true },
      ID,
    );
    expect((await del(LOCKED)).status).toBe(403);
    expect((await del('abc')).status).toBe(404);
  });

  it('админ: без права удалить даже свой черновик; чужой черновик — 403', async () => {
    guard.mockResolvedValue({
      ok: true,
      user: { userId: 'admin-1', role: 'admin', mfaSatisfied: true },
    });
    await del(ID);
    expect(remove).toHaveBeenLastCalledWith(
      { userId: 'admin-1', canPublish: false, canTrashOwnDraft: false },
      ID,
    );
    const res = await del(OTHERS);
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([
      403,
      'forbidden',
    ]);
  });
});
