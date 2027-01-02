import Link from '@/components/link';
import { useTranslations } from 'next-intl';

const LINKS = [
  { key: 'sync', href: '/studio/import' },
  { key: 'journal', href: '/studio/import/journal' },
] as const;

/** Вкладки внутри раздела «Импорт». Видео по ссылкам — в «Добавить». */
export function ImportNav({ current }: { current: (typeof LINKS)[number]['key'] }) {
  const t = useTranslations('studio.importNav');
  return (
    <nav aria-label={t('label')} className="flex flex-wrap gap-x-5 gap-y-1 border-b border-line">
      {LINKS.map((l) => (
        <Link
          key={l.key}
          href={l.href}
          aria-current={l.key === current ? 'page' : undefined}
          className={`-mb-px flex min-h-11 items-center border-b-2 font-semibold ${
            l.key === current ? 'border-accent text-ink' : 'border-transparent text-ink-2'
          }`}
        >
          {t(l.key)}
        </Link>
      ))}
    </nav>
  );
}
