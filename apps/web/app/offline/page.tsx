import { getTranslations } from 'next-intl/server';
import { PRIMARY } from '@/components/cabinet/styles';

/** Показывается service worker'ом, когда нет сети, без скриптов (public/sw.js). */
export default async function OfflinePage() {
  const t = await getTranslations('app');
  return (
    <section className="flex flex-col gap-4">
      <h1 className="font-serif text-3xl font-bold">{t('offlineTitle')}</h1>
      <p className="text-ink-2">{t('offlineText')}</p>
      {/* пустой адрес — та страница, которую человек открывал */}
      <a href="" className={`${PRIMARY} self-start`}>
        {t('retry')}
      </a>
    </section>
  );
}
