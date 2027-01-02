import 'server-only';
import type { Permission } from '@it/shared';
import { requireAnyPermission, requirePermission } from './auth/guard';
import { rejectCrossSite } from './auth/route-helpers';
import type { SessionUser } from './auth/session';
import { error } from './http';
import { mediaUploads } from './services';

/** Общие проверки обработчиков кабинета: свой сайт, вход, право (или любое из прав). */
export async function studioGuard(
  request: Request,
  permission: Permission | readonly Permission[] = 'content.edit',
): Promise<{ ok: true; user: SessionUser } | { ok: false; response: Response }> {
  if (request.method !== 'GET') {
    const denied = rejectCrossSite(request);
    if (denied) return { ok: false, response: denied };
  }
  const auth =
    typeof permission === 'string'
      ? await requirePermission(permission)
      : await requireAnyPermission(permission);
  if (!auth.ok) return auth;
  if (!auth.user) return { ok: false, response: error(401, 'unauthorized') };
  return { ok: true, user: auth.user };
}

export function uploadsOrUnavailable() {
  const uploads = mediaUploads();
  return uploads
    ? ({ ok: true, uploads } as const)
    : ({ ok: false, response: error(503, 'storage_not_configured') } as const);
}

/** Код ошибки сервиса → HTTP-статус; extra — подробности для формы (например, какой урок занял ролик). */
export function failure(code: string, extra: Record<string, unknown> = {}): Response {
  const status: Record<string, number> = {
    not_found: 404,
    media_not_found: 404,
    collection_not_found: 404,
    too_large: 413,
    too_many_uploads: 429,
    bad_size: 400,
    bad_part: 400,
    unsupported: 415,
    old_word: 415,
    not_document: 415,
    word_macros: 415,
    word_objects: 415,
    word_external: 415,
    word_link: 415,
    word_chunk: 415,
    forbidden: 403,
    changed: 409,
    empty: 400,
    title_required: 400,
    missing_parts: 409,
    not_uploading: 409,
    media_in_use: 409,
    media_not_ready: 409,
    bad_playlist: 400,
    bad_template: 400,
    publish_needs_teacher: 403,
    rule_exists: 409,
    collection_trashed: 409,
    quota: 503,
    bad_key: 503,
    unavailable: 502,
    invalid_response: 502,
    too_many: 400,
    bad_player: 422,
    player_in_use: 409,
    video_in_use: 409,
    player_not_allowed: 409,
    bad_audio_link: 422,
    audio_not_allowed: 409,
    nothing_to_play: 409,
    bad_key_format: 400,
    key_required: 409,
    bad_channel: 400,
    channel_not_found: 404,
    bad_logo: 415,
    bad_cover: 415,
    count_changed: 409,
    lesson_published: 409,
    nothing_to_retry: 409,
    storage_not_configured: 503,
    tabs_changed: 409,
    changed_elsewhere: 409,
    // вопросы и ответы (ADR 0018)
    bad_answer: 400,
    bad_question_text: 400,
    bad_topic: 400,
    bad_title: 400,
    bad_date: 400,
    answer_not_found: 404,
    private_answer: 409,
    // опросы и тесты (ADR 0019)
    invalid: 400,
    published: 409,
    closes_past: 409,
    has_votes: 409,
    has_attempts: 409,
    structure_locked: 409,
    already_saved: 409,
    key_taken: 409,
    topic_exists: 409,
    // объявления и эфиры (ADR 0020)
    module_off: 409,
    past: 409,
    already: 409,
    draft: 409,
    kind: 409,
  };
  return error(status[code] ?? 400, code, extra);
}
