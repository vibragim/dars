import { useTranslations } from 'next-intl';
import Link from '@/components/link';

const PAGE_LINK =
  'flex min-h-12 items-center rounded-2xl border border-line bg-surface px-5 py-2.5 font-semibold';

/**
 * «Назад / Дальше» для списков кабинета, где известно только, есть ли ещё.
 * Не «Новее / Раньше»: опросы и тесты идут по состоянию (черновики, идущие,
 * завершённые), а не по дате.
 */
export function TeamPager({
  page,
  more,
  href,
}: {
  page: number;
  more: boolean;
  href: (page: number) => string;
}) {
  const t = useTranslations('studio');
  if (page <= 1 && !more) return null;
  return (
    <nav aria-label={t('pages')} className="flex justify-between gap-3">
      {page > 1 ? (
        <Link href={href(page - 1)} rel="prev" className={PAGE_LINK}>
          {t('previous')}
        </Link>
      ) : (
        <span />
      )}
      {more ? (
        <Link href={href(page + 1)} rel="next" className={PAGE_LINK}>
          {t('next')}
        </Link>
      ) : null}
    </nav>
  );
}
