import Link from '@/components/link';
import { getTranslations } from 'next-intl/server';
import { addKinds } from '@/lib/add-kinds';
import { attempt } from '@/server/attempt';
import { isAllowed } from '@/server/auth/authorize';
import type { SessionUser } from '@/server/auth/session';
import { studio } from '@/server/services';
import { Icon } from '../icons';
import { PRIMARY, SECONDARY } from './styles';

/**
 * Панель преподавателя наверху Главной: добавить материал, что ждёт внимания,
 * вход в кабинет. Слушатель и гость её не видят (страница её не отдаёт).
 */
export async function TeacherPanel({ user }: { user: SessionUser }) {
  const [t, ta, counts] = await Promise.all([
    getTranslations('cabinet.panel'),
    getTranslations('cabinet.add'),
    attempt('home: panel', () => studio().counts(), null),
  ]);
  const tiles = [
    ...addKinds((p) => isAllowed(user, p)).flatMap(({ key, href, icon, group }) =>
      href && group !== 'more' ? [{ href, icon, title: ta(`${key}.title`) }] : [],
    ),
    { href: '/studio/add', icon: 'plus', title: t('more') },
  ];
  const waiting = counts.value ? counts.value.draft + counts.value.failed : 0;
  return (
    <section
      aria-labelledby="teacher-panel"
      className="flex flex-col gap-4 rounded-3xl border border-accent bg-surface p-5"
    >
      <div>
        <h2 id="teacher-panel" className="font-serif text-xl font-bold">
          {t('title')}
        </h2>
        <p className="text-sm text-ink-2">{t('private')}</p>
      </div>
      <ul className="grid grid-cols-[repeat(auto-fit,minmax(8rem,1fr))] gap-3">
        {tiles.map((tile) => (
          <li key={tile.href} className="flex">
            <Link
              href={tile.href}
              className="flex min-h-24 min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-2xl border border-line p-3 text-center font-semibold wrap-anywhere hover:border-accent"
            >
              <span className="text-accent">
                <Icon name={tile.icon} />
              </span>
              {tile.title}
            </Link>
          </li>
        ))}
      </ul>
      {waiting > 0 ? (
        <Link href="/studio" className={SECONDARY}>
          {t(isAllowed(user, 'content.publish') ? 'waiting' : 'waitingTeacher', { count: waiting })}
        </Link>
      ) : null}
      <Link href="/studio" className={PRIMARY}>
        {t('open')}
      </Link>
    </section>
  );
}
