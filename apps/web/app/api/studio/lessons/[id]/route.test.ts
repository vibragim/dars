import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as StudioRoute from '@/server/studio-route';
import type { LessonPatch } from '@/server/studio';

const update = vi.fn(
  async (
    actor: { userId: string; canPublish: boolean },
    _id: string,
    patch: LessonPatch,
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    if (patch.audioLink === 'плохая') return { ok: false, error: 'bad_audio_link' };
    if (patch.audioLink === 'https://t.me/lectures_channel/8') {
      return { ok: false, error: 'audio_not_allowed' };
    }
    if (patch.audioLink === null && actor.userId === 'teacher-2') {
      return { ok: false, error: 'nothing_to_play' };
    }
    if (!actor.canPublish && patch.audioLink === 'https://t.me/lectures_channel/9') {
      return { ok: false, error: 'publish_needs_teacher' };
    }
    return { ok: true };
  },
);
const guard = vi.fn();
vi.mock('@/server/services', () => ({ studio: () => ({ update }), trash: () => ({}) }));
vi.mock('@/server/studio-route', async (original) => ({
  ...(await original<typeof StudioRoute>()),
  studioGuard: (request: Request, permission: string) => guard(request, permission),
}));

const { PATCH } = await import('./route');
const ID = '0193d6f0-1111-7000-8000-000000000001';
const call = (body: unknown) =>
  PATCH(
    new Request(`http://localhost:3000/api/studio/lessons/${ID}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: ID }) },
  );
const asRole = (role: 'teacher' | 'editor' | 'admin', mfaSatisfied = true) =>
  guard.mockResolvedValue({ ok: true, user: { userId: `${role}-1`, role, mfaSatisfied } });

beforeEach(() => {
  update.mockClear();
  guard.mockReset();
  asRole('editor');
});

describe('PATCH /api/studio/lessons/[id]: аудио в Telegram', () => {
  it('право content.edit; без него — отказ без изменений', async () => {
    guard.mockResolvedValueOnce({ ok: false, response: Response.json({}, { status: 403 }) });
    expect((await call({ audioLink: 'https://t.me/lectures_channel/1' })).status).toBe(403);
    expect(guard).toHaveBeenCalledWith(expect.any(Request), 'content.edit');
    expect(update).not.toHaveBeenCalled();
  });

  it('ссылка и её снятие уходят в сервис; публиковать может только преподаватель', async () => {
    expect((await call({ audioLink: 'https://t.me/lectures_channel/1' })).status).toBe(200);
    expect(update).toHaveBeenLastCalledWith({ userId: 'editor-1', canPublish: false }, ID, {
      audioLink: 'https://t.me/lectures_channel/1',
    });
    expect((await call({ audioLink: null })).status).toBe(200);
    expect(update).toHaveBeenLastCalledWith({ userId: 'editor-1', canPublish: false }, ID, {
      audioLink: null,
    });
    asRole('teacher');
    await call({ audioLink: null });
    expect(update).toHaveBeenLastCalledWith({ userId: 'teacher-1', canPublish: true }, ID, {
      audioLink: null,
    });
    // у admin нет права публиковать (матрица прав)
    asRole('admin');
    await call({ audioLink: null });
    expect(update).toHaveBeenLastCalledWith({ userId: 'admin-1', canPublish: false }, ID, {
      audioLink: null,
    });
    // преподаватель без кода из приложения (TOTP) — пока без права публиковать
    asRole('teacher', false);
    await call({ audioLink: null });
    expect(update).toHaveBeenLastCalledWith({ userId: 'teacher-1', canPublish: false }, ID, {
      audioLink: null,
    });
  });

  it('ошибки сервиса — понятный код и статус', async () => {
    const bad = await call({ audioLink: 'плохая' });
    expect([bad.status, ((await bad.json()) as { error: string }).error]).toEqual([
      422,
      'bad_audio_link',
    ]);
    const live = await call({ audioLink: 'https://t.me/lectures_channel/9' });
    expect([live.status, ((await live.json()) as { error: string }).error]).toEqual([
      403,
      'publish_needs_teacher',
    ]);
    // у Shorts аудио не бывает
    const short = await call({ audioLink: 'https://t.me/lectures_channel/8' });
    expect([short.status, ((await short.json()) as { error: string }).error]).toEqual([
      409,
      'audio_not_allowed',
    ]);
    // у опубликованного урока ссылка — единственное, что в нём есть
    guard.mockResolvedValueOnce({
      ok: true,
      user: { userId: 'teacher-2', role: 'teacher', mfaSatisfied: true },
    });
    const empty = await call({ audioLink: null });
    expect([empty.status, ((await empty.json()) as { error: string }).error]).toEqual([
      409,
      'nothing_to_play',
    ]);
  });

  it('неверное тело — 400 без вызова сервиса', async () => {
    for (const body of [{}, { audioLink: 5 }, { audioLink: 'x'.repeat(2001) }]) {
      expect((await call(body)).status, JSON.stringify(body).slice(0, 40)).toBe(400);
    }
    expect(update).not.toHaveBeenCalled();
  });
});
