'use client';

import { useEffect } from 'react';
import { syncOwner } from '@/lib/progress-store';

/**
 * Следит, кто сейчас на устройстве: при входе переносит гостевые позиции в
 * аккаунт и на сервер, при выходе убирает с устройства позиции вышедшего.
 */
export function ProgressSync({ userId }: { userId: string | null }) {
  useEffect(() => {
    void syncOwner(userId);
  }, [userId]);
  return null;
}
