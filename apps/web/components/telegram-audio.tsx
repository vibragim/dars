import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { Icon } from './icons';

/**
 * Аудио урока в Telegram: кнопка-ссылка на пост (ADR 0016). Без виджета
 * Telegram: внешние скрипты на сайте запрещены, а ссылка открывает пост
 * в приложении или в браузере.
 */
export async function TelegramAudio({ href, children }: { href: string; children?: ReactNode }) {
  const t = await getTranslations('lectures');
  return (
    <div className="flex flex-col items-start gap-4 rounded-2xl border border-line bg-surface p-5">
      <p>{t('audioInTelegram')}</p>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="flex min-h-12 max-w-full items-center gap-2 self-start rounded-2xl bg-accent px-5 py-2.5 font-semibold text-on-accent"
      >
        <Icon name="headphones" />
        {t('listenInTelegram')}
        <Icon name="external" width={16} height={16} />
        <span className="sr-only"> {t('newTab')}</span>
      </a>
      {children}
    </div>
  );
}
