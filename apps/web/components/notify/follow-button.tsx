'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { postJson } from '@/components/auth/api';
import { Icon } from '@/components/icons';
import Link from '@/components/link';
import type { FollowOff } from '@/server/notifications';

/** Что выключено, раз весть не дойдёт: подсказка под кнопкой. */
const SILENT: Record<Exclude<FollowOff, null>, string> = {
  channels: 'followingSilent',
  lessons: 'followingTopicOff',
  both: 'followingAllOff',
};

const offOf = (value: unknown): FollowOff =>
  value === 'channels' || value === 'lessons' || value === 'both' ? value : null;

/**
 * «Следить» на странице плейлиста (ADR 0020): о новых уроках — в вечерней
 * сводке, письмом или push, как человек настроил. Кнопка-переключатель: имя
 * не меняется, состояние — в aria-pressed и строкой под кнопкой. Если весть не
 * дойдёт (каналы или тема выключены), строка говорит, что включить.
 */
export function FollowButton({
  id,
  following: initial,
  off: offInitially,
}: {
  id: string;
  following: boolean;
  /** Почему весть о новом уроке не дойдёт; null — дойдёт. */
  off: FollowOff;
}) {
  const t = useTranslations('notify');
  const router = useRouter();
  const [following, setFollowing] = useState(initial);
  const [off, setOff] = useState(offInitially);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const r = await postJson(`/api/me/follows/${id}`, {}, following ? 'DELETE' : 'PUT');
    setBusy(false);
    if (r.ok) {
      if (!following) setOff(offOf(r.data.off));
      setFollowing(!following);
      // «Назад» покажет страницу уже с новым состоянием
      router.refresh();
      return;
    }
    const code = r.status === 401 ? 'unauthorized' : r.error;
    setError(t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic'));
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-pressed={following}
        aria-disabled={busy || undefined}
        onClick={() => void toggle()}
        className={`flex min-h-12 items-center gap-2 self-start rounded-2xl border px-5 py-2.5 font-semibold aria-disabled:opacity-70 ${
          following
            ? 'border-accent bg-accent text-on-accent'
            : 'border-line bg-surface text-ink hover:border-accent'
        }`}
      >
        <Icon name={following ? 'check' : 'bell'} />
        {t('follow')}
      </button>
      <p role="status" className="text-sm text-ink-2">
        {following
          ? off === null
            ? t('followingHint')
            : t.rich(SILENT[off], {
                link: (chunks) => (
                  <Link
                    href="/me/notifications"
                    className="text-accent underline underline-offset-4"
                  >
                    {chunks}
                  </Link>
                ),
              })
          : null}
      </p>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
