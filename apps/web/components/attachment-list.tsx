import { getTranslations } from 'next-intl/server';
import { pickText, type Locale } from '@it/shared';
import { Icon } from '@/components/icons';
import { ReadLink } from '@/components/reader/lesson-shell';
import { formatSize } from '@/lib/format';
import type { ReadableFile } from '@/lib/pdf-reader';
import type { PublicAttachment } from '@/server/library';

type Ctx = { locale: Locale; main: Locale };

/** Какие материалы можно читать прямо в уроке: PDF. Word браузер не показывает. */
export const readableFiles = (items: readonly PublicAttachment[], ctx: Ctx): ReadableFile[] =>
  items
    .filter((a) => a.kind === 'pdf')
    .map((a) => ({
      id: a.id,
      title: pickText(a.title, ctx.locale, ctx.main),
      href: `/media/file/${a.id}`,
      sizeBytes: a.sizeBytes,
    }));

/**
 * Материалы урока или плейлиста (PDF, Word). В уроке (reading) PDF открывается
 * рядом с плеером (ADR 0028), на странице плейлиста — в новой вкладке: в
 * установленном приложении (PWA) у окна нет кнопки «Назад», и PDF в том же
 * окне запер бы слушателя. Word — только «Скачать».
 */
export async function AttachmentList({
  items,
  ctx,
  reading = false,
  heading,
}: {
  items: readonly PublicAttachment[];
  ctx: Ctx;
  reading?: boolean;
  /** Свой заголовок и его id, когда списков на странице два. */
  heading?: { id: string; text: string };
}) {
  if (items.length === 0) return null;
  const t = await getTranslations('lectures.materials');
  const link =
    'inline-flex min-h-11 items-center gap-2 rounded-xl border border-line px-3 font-semibold text-accent';
  const headingId = heading?.id ?? 'materials-title';
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="font-serif text-xl font-bold">
        {heading?.text ?? t('title')}
      </h2>
      <ul className="flex flex-col gap-2">
        {items.map((a) => {
          const title = pickText(a.title, ctx.locale, ctx.main);
          const href = `/media/file/${a.id}`;
          return (
            <li
              key={a.id}
              className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4"
            >
              {/* кнопки — под названием: длинное название в одной строке с ними
                  сжимается на телефоне до слова в строке */}
              <div className="flex items-start gap-3">
                <Icon name="file" aria-hidden="true" className="mt-0.5 shrink-0 text-ink-2" />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold break-words">
                    <bdi>{title}</bdi>
                  </p>
                  <p className="text-sm text-ink-2">
                    {t(a.kind)} ·{' '}
                    <bdi className="tabular-nums">{formatSize(a.sizeBytes, ctx.locale)}</bdi>
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {a.kind !== 'pdf' ? null : reading ? (
                  <ReadLink
                    id={a.id}
                    href={href}
                    className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-accent px-4 font-semibold text-on-accent"
                  >
                    <Icon name="book" width={18} height={18} aria-hidden="true" />
                    {t('read')}
                    <span className="sr-only"> «{title}»</span>
                  </ReadLink>
                ) : (
                  <a href={href} target="_blank" rel="noopener" className={link}>
                    {t('open')}
                    <span className="sr-only">
                      {' '}
                      «{title}» {t('newTab')}
                    </span>
                  </a>
                )}
                <a href={`${href}?download=1`} download className={link}>
                  <Icon name="download" width={18} height={18} aria-hidden="true" />
                  {t('download')}
                  <span className="sr-only"> «{title}»</span>
                </a>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
