import { useTranslations } from 'next-intl';

type MediaStatus = 'uploading' | 'uploaded' | 'processing' | 'ready' | 'failed';

/** Состояние файла: текст всегда рядом с цветом, не только цвет. */
export function MediaBadge({ status }: { status: MediaStatus }) {
  const t = useTranslations('studio.media');
  const tone =
    status === 'ready'
      ? 'border-success text-success'
      : status === 'failed'
        ? 'border-danger text-danger'
        : 'border-line text-ink-2';
  return <span className={`rounded-full border px-3 py-1 text-sm ${tone}`}>{t(status)}</span>;
}

const SOURCES = {
  youtube: 'fromYoutube',
  vk: 'fromVk',
  rutube: 'fromRutube',
  telegram: 'fromTelegram',
} as const;

/** Откуда урок, если не загружен своим файлом. Для своих файлов значка нет. */
export function SourceBadge({ source }: { source: string }) {
  const t = useTranslations('studio');
  if (!Object.hasOwn(SOURCES, source)) return null;
  return (
    <span className="rounded-full border border-line px-3 py-1 text-sm text-ink-2">
      {t(SOURCES[source as keyof typeof SOURCES])}
    </span>
  );
}

/** Опрос или тест: черновик, голосование идёт, завершён, на сайте. */
export function ActivityBadge({ status }: { status: 'draft' | 'open' | 'closed' | 'published' }) {
  const t = useTranslations('cabinet.activityStatus');
  const tone =
    status === 'open' || status === 'published'
      ? 'border-success text-success'
      : 'border-line text-ink-2';
  return (
    <span className={`shrink-0 rounded-full border px-3 py-1 text-sm ${tone}`}>{t(status)}</span>
  );
}
