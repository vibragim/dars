import { pickText } from '@it/shared';
import { z } from 'zod';
import { isAllowed } from '@/server/auth/authorize';
import { json, readBody } from '@/server/http';
import { studio, trash } from '@/server/services';
import { getTextContext } from '@/server/site-config';
import { failure, studioGuard } from '@/server/studio-route';
import { trashActor } from '@/server/trash-actor';

const Input = z
  .object({
    title: z.string().max(300).optional(),
    description: z.string().max(5000).optional(),
    /** Ссылка на ролик VK Видео или Rutube; null — убрать плеер. */
    player: z.string().max(2000).nullable().optional(),
    /** Ссылка на пост Telegram с аудио урока; null — убрать (ADR 0016). */
    audioLink: z.string().max(2000).nullable().optional(),
    /** Что было в форме при открытии — чтобы не затереть чужую правку. */
    base: z
      .object({
        title: z.string().max(5000).optional(),
        description: z.string().max(50_000).optional(),
      })
      .optional(),
    /** Версия урока на экране: в ответе придёт следующая (ADR 0025). */
    seen: z.string().max(64).optional(),
  })
  .refine(
    (v) =>
      v.title !== undefined ||
      v.description !== undefined ||
      v.player !== undefined ||
      v.audioLink !== undefined,
  );

/**
 * Правка урока. Черновик — команда (content.edit); опубликованный — только
 * преподаватель (проверяет сервис, дублирует триггер БД).
 */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await studioGuard(request, 'content.edit');
  if (!auth.ok) return auth.response;
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const actor = { userId: auth.user.userId, canPublish: isAllowed(auth.user, 'content.publish') };
  const r = await studio().update(actor, id.data, body.data);
  if (r.ok) return json(r);
  if (r.error === 'bad_player') return failure(r.error, { reason: r.reason });
  if (r.error === 'changed_elsewhere') return failure(r.error, { current: r.current });
  if (r.error === 'player_in_use') {
    // название урока, который занял ролик, — на языке кабинета, для текста ошибки
    const ctx = await getTextContext();
    return failure(r.error, {
      lesson: { id: r.lesson.id, title: pickText(r.lesson.title, ctx.locale, ctx.main) },
    });
  }
  return failure(r.error);
}

/** В корзину: преподаватель — любой урок, редактор — свой черновик. */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await studioGuard(request, 'content.edit');
  if (!auth.ok) return auth.response;
  const actor = trashActor(auth.user);
  if (!actor) return failure('forbidden');
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) return failure('not_found');
  const r = await trash().trashLesson(actor, id.data);
  return r.ok ? json(r) : failure(r.error);
}
