import { z } from 'zod';
import { LOCALES, PALETTE_KEYS } from '@it/shared';
import { json, readBody } from '@/server/http';
import { siteEditor } from '@/server/services';
import { failure, studioGuard } from '@/server/studio-route';

const Text = z.partialRecord(z.enum(LOCALES), z.string().max(300));
// assets здесь нет: адрес логотипа ставит только загрузка файла
const Fields = z.strictObject({
  name: Text.optional(),
  description: Text.optional(),
  greeting: Text.nullable().optional(),
  palette: z.enum(PALETTE_KEYS).optional(),
  locales: z.array(z.enum(LOCALES)).max(LOCALES.length).optional(),
  social: z
    .partialRecord(
      z.enum(['telegram', 'youtube', 'instagram', 'vk', 'rutube']),
      z.string().max(500),
    )
    .optional(),
  nav: z
    .array(z.strictObject({ key: z.string().max(50), label: Text, visible: z.boolean() }))
    .max(20)
    .optional(),
});
/** base — что было на странице при открытии: так правки двух людей не затирают друг друга.
 * force — человек видел конфликт и выбрал своё. */
const Input = Fields.extend({ base: Fields.optional(), force: z.boolean().optional() });

/** Сохранить настройки сайта (преподаватель, администратор). */
export async function POST(request: Request): Promise<Response> {
  const auth = await studioGuard(request, 'site.configure');
  if (!auth.ok) return auth.response;
  const body = await readBody(request, Input);
  if (!body.ok) return body.response;
  const { base, force, ...patch } = body.data;
  const r = await siteEditor().save(auth.user.userId, patch, base, force);
  return r.ok ? json(r) : failure(r.error);
}
