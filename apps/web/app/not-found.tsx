import type { Metadata } from 'next';
import Link from '@/components/link';
import { getTranslations } from 'next-intl/server';
import { PRIMARY, SECONDARY } from '@/components/cabinet/styles';
import { Icon } from '@/components/icons';

/** Во вкладке — «Страница не найдена», а не название сайта. */
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('app'))('notFound') };
}

export default async function NotFound() {
  const t = await getTranslations('app');
  return (
    <section className="flex flex-col gap-4">
      <h1 className="font-serif text-3xl font-bold">{t('notFound')}</h1>
      <p className="text-ink-2">{t('notFoundHint')}</p>
      <div className="flex flex-wrap gap-3">
        <Link href="/search" className={PRIMARY}>
          <Icon name="search" className="me-2" />
          {t('search')}
        </Link>
        <Link href="/" className={SECONDARY}>
          {t('toHome')}
        </Link>
      </div>
    </section>
  );
}
