import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StudioRoute from '@/server/studio-route';

const MISSING = '00000000-0000-4000-8000-000000000000';
const add = vi.fn(async (...args: [actor: object, owner: object, input: { assetId: string }]) =>
  args[2].assetId === MISSING
    ? ({ ok: false, error: 'media_not_found' } as const)
    : ({ ok: true, id: 'att-1', title: 'Конспект' } as const),
);
const guard = vi.fn();
vi.mock('@/server/services', () => ({ attachments: () => ({ add }) }));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: string) => guard(request, permission),
}));

const { POST } = await import('./route');
const ASSET = '0193d6f0-1111-7000-8000-000000000001';
const LESSON = '0193d6f0-2222-7000-8000-000000000002';
const call = (body: unknown) =>
  POST(
    new Request('http://localhost:3000/api/studio/attachments', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
const as = (role: string) =>
  guard.mockResolvedValue({ ok: true, user: { userId: `${role}-1`, role, mfaSatisfied: true } });

beforeEach(() => {
  add.mockClear();
  guard.mockReset();
  as('editor');
});

describe('POST /api/studio/attachments', () => {
  it('право content.edit; отказ проверки — без изменений', async () => {
    guard.mockResolvedValueOnce({ ok: false, response: Response.json({}, { status: 403 }) });
    expect((await call({ assetId: ASSET, lessonId: LESSON })).status).toBe(403);
    expect(guard).toHaveBeenCalledWith(expect.any(Request), 'content.edit');
    expect(add).not.toHaveBeenCalled();
  });

  // права из матрицы: content.publish — teacher; content.trash_own_draft — teacher и editor
  it.each([
    ['teacher', true, true],
    ['editor', false, true],
    ['admin', false, false],
  ])('%s: файл подтверждён сразу — %s', async (role, canPublish, canTrashOwnDraft) => {
    as(role);
    const res = await call({ assetId: ASSET, lessonId: LESSON, title: 'Конспект' });
    expect(res.status).toBe(201);
    // в ответе — название, под которым файл сохранён
    expect(await res.json()).toEqual({ ok: true, id: 'att-1', title: 'Конспект' });
    expect(add).toHaveBeenCalledWith(
      { userId: `${role}-1`, canPublish, canTrashOwnDraft },
      { lessonId: LESSON },
      { assetId: ASSET, title: 'Конспект' },
    );
  });

  it('к плейлисту', async () => {
    await call({ assetId: ASSET, collectionId: LESSON });
    expect(add).toHaveBeenCalledWith(
      expect.anything(),
      { collectionId: LESSON },
      {
        assetId: ASSET,
      },
    );
  });

  it.each([
    ['без владельца', { assetId: ASSET }],
    ['два владельца', { assetId: ASSET, lessonId: LESSON, collectionId: LESSON }],
    ['неверный файл', { assetId: 'abc', lessonId: LESSON }],
    ['неверный урок', { assetId: ASSET, lessonId: '1; DROP' }],
    ['длинное название', { assetId: ASSET, lessonId: LESSON, title: 'я'.repeat(1001) }],
  ])('%s — 400', async (_what, body) => {
    expect((await call(body)).status).toBe(400);
    expect(add).not.toHaveBeenCalled();
  });

  it('ошибка сервиса — понятный код', async () => {
    const res = await call({ assetId: MISSING, lessonId: LESSON });
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([
      404,
      'media_not_found',
    ]);
  });
});
