import Link from '@/components/link';
import { useTranslations } from 'next-intl';
import type { Permission } from '@it/shared';

const LINKS = [
  { key: 'lessons', href: '/studio/materials', permission: 'content.edit' },
  { key: 'playlists', href: '/studio/playlists', permission: 'content.edit' },
  { key: 'polls', href: '/studio/polls', permission: 'poll.create' },
  { key: 'tests', href: '/studio/tests', permission: 'quiz.create' },
  { key: 'news', href: '/studio/news', permission: 'announcement.publish' },
  { key: 'import', href: '/studio/import', permission: 'import.manage' },
] as const satisfies ReadonlyArray<{ key: string; href: string; permission: Permission }>;

export type StudioSection = (typeof LINKS)[number]['key'];

/** Разделы материалов: только те, куда у этого человека есть право. */
export function StudioNav({
  current,
  allowed,
}: {
  /** null — страница не из этих разделов («Добавить» у помощника). */
  current: StudioSection | null;
  allowed: (permission: Permission) => boolean;
}) {
  const t = useTranslations('studio.nav');
  const links = LINKS.filter((l) => l.key === current || allowed(l.permission));
  if (links.length < (current ? 2 : 1)) return null;
  return (
    <nav aria-label={t('label')} className="flex flex-wrap gap-2">
      {links.map((l) => (
        <Link
          key={l.key}
          href={l.href}
          aria-current={l.key === current ? 'page' : undefined}
          className={`flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold ${
            l.key === current
              ? 'border-accent bg-accent text-on-accent'
              : 'border-line bg-surface text-ink'
          }`}
        >
          {t(l.key)}
        </Link>
      ))}
    </nav>
  );
}
