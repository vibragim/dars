import Link from '@/components/link';
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Back } from '../back';
import { Icon } from '../icons';

export { Back };
export { PRIMARY, SECONDARY } from './styles';

export function NoAccess({ title }: { title: string }) {
  const t = useTranslations('studio');
  return (
    <div className="flex flex-col gap-4">
      <h1 className="font-serif text-3xl font-bold">{title}</h1>
      <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('noAccess')}</p>
    </div>
  );
}

/** Экран кабинета: ссылка назад, заголовок, пояснение. */
export function Screen({
  title,
  intro,
  back,
  children,
}: {
  title: string;
  intro?: string;
  back?: { href: string; label: string };
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-5">
      {back ? <Back href={back.href}>{back.label}</Back> : null}
      <h1 className="font-serif text-3xl font-bold">{title}</h1>
      {intro ? <p className="text-ink-2">{intro}</p> : null}
      {children}
    </div>
  );
}

/** Строка-ссылка: значок, название, пояснение. */
export function Row({
  href,
  icon,
  title,
  hint,
}: {
  href: string;
  icon: string;
  title: string;
  hint?: string | undefined;
}) {
  return (
    <Link
      href={href}
      className="flex min-h-16 items-center gap-4 rounded-2xl border border-line bg-surface p-4 hover:border-accent"
    >
      <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-surface-2 text-accent">
        <Icon name={icon} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-semibold">{title}</span>
        {hint ? <span className="text-sm text-ink-2">{hint}</span> : null}
      </span>
      <Icon name="chevronEnd" className="shrink-0 text-ink-2 rtl:-scale-x-100" />
    </Link>
  );
}

/** То, чего пока нет: видно, что будет, но нажать нельзя. */
export function Soon({ items }: { items: string[] }) {
  const t = useTranslations('cabinet');
  return (
    <section className="flex flex-col gap-2 rounded-2xl border border-dashed border-line p-4 text-ink-2">
      <h2 className="font-semibold">{t('soon')}</h2>
      <ul className="flex list-disc flex-col gap-1 ps-5 text-sm">
        {items.map((i) => (
          <li key={i}>{i}</li>
        ))}
      </ul>
    </section>
  );
}
