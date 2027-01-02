import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';
import { pickText } from '@it/shared';
import { SectionTabs } from '@/components/section-tabs';
import { library } from '@/server/services';
import { getNavLabel, getTextContext } from '@/server/site-config';

/** Заголовок и разделы «Лекций»: при смене раздела остаются на месте, меняется только список. */
export default async function LecturesLayout({ children }: { children: ReactNode }) {
  const ctx = await getTextContext();
  const [t, sections, label] = await Promise.all([
    getTranslations('lectures'),
    library().sections(),
    getNavLabel('lectures', ctx.locale),
  ]);
  return (
    <div data-wide="" className="flex flex-col gap-5">
      <h1 className="font-serif text-3xl font-bold">{label ?? t('title')}</h1>
      {sections.length > 1 ? (
        <SectionTabs
          label={t('sections')}
          root="/lectures"
          sections={sections.map((s) => ({
            key: s.key,
            label: pickText(s.label, ctx.locale, ctx.main),
          }))}
        />
      ) : null}
      {children}
    </div>
  );
}
