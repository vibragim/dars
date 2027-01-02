import { pickText, type Locale } from '@it/shared';
import { formatSize } from '@/lib/format';
import {
  attachmentActor,
  removeDenied,
  renameDenied,
  type AttachmentKind,
  type StudioAttachment,
} from './attachments';
import type { SessionUser } from './auth/session';

/** Материал в редакторе кабинета — только то, что нужно кнопкам и подписям. */
export type EditorAttachment = {
  id: string;
  title: string;
  kind: AttachmentKind;
  /** Размер строкой с сервера: браузер форматирует числа иначе, и при гидратации текст бы не совпал. */
  size: string;
  verified: boolean;
  /** Версия, которую видел преподаватель: «Подтвердить» отправляет её обратно. */
  version: string;
  canRename: boolean;
  canRemove: boolean;
  /** Почему кнопок «Переименовать» или «Удалить» нет: подсказка под строкой. */
  hint: AttachmentHint | null;
};

export type AttachmentHint = 'teacherOnly' | 'removeNotYours' | 'removeTeacherOnly';

/**
 * Материалы для редактора кабинета. Кнопки — по тем же правилам, что у сервиса;
 * кто добавил файл, в браузер не уходит.
 */
export function editorAttachments(
  files: readonly StudioAttachment[],
  user: SessionUser,
  ctx: { locale: Locale; main: Locale },
): EditorAttachment[] {
  const actor = attachmentActor(user);
  return files.map((f) => {
    const canRename = renameDenied(actor, f) === null;
    const canRemove = removeDenied(actor, f) === null;
    return {
      id: f.id,
      title: pickText(f.title, ctx.locale, ctx.main),
      kind: f.kind,
      size: formatSize(f.sizeBytes, ctx.locale),
      verified: f.verified,
      version: f.updatedAt.toISOString(),
      canRename,
      canRemove,
      hint: !canRename
        ? 'teacherOnly'
        : canRemove
          ? null
          : // неподтверждённый чужой файл удаляет его автор; у кого нет права удалять
            // свои черновики (админ), тому — только преподаватель
            actor.canTrashOwnDraft
            ? 'removeNotYours'
            : 'removeTeacherOnly',
    };
  });
}
