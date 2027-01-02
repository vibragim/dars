import 'server-only';
import { isAllowed } from './auth/authorize';
import type { SessionUser } from './auth/session';
import type { TrashActor } from './trash';

/** Кто что удаляет: преподаватель — всё, редактор — свои черновики, остальные — ничего. */
export function trashActor(user: SessionUser | null): TrashActor | null {
  if (!user) return null;
  if (isAllowed(user, 'content.trash')) return { userId: user.userId, scope: 'all' };
  if (isAllowed(user, 'content.trash_own_draft')) {
    return { userId: user.userId, scope: 'own_drafts' };
  }
  return null;
}
