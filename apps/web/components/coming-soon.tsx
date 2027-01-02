import { getTranslations } from 'next-intl/server';

export async function ComingSoon({ title }: { title: string }) {
  const t = await getTranslations('app');
  return (
    <section className="flex flex-col gap-4">
      <h1 className="font-serif text-3xl font-bold">{title}</h1>
      <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('comingSoon')}</p>
    </section>
  );
}
