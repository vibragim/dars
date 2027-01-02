import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Icon } from '../icons';

const BOX = 'rounded-2xl border bg-surface';

/**
 * Одна часть урока в конструкторе: название, видео, аудио, файлы. Свёрнутая
 * строка говорит, что уже есть, а внутри — форма этой части. Обычный <details>:
 * введённое не теряется, когда часть сворачивают.
 */
export function LessonPart({
  icon,
  title,
  state,
  filled,
  open = false,
  children,
}: {
  icon: string;
  title: string;
  /** Что сейчас: «YouTube», «2 файла», «Добавить». */
  state: string;
  filled: boolean;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details open={open} className={`group ${BOX} border-line`}>
      <summary className="flex min-h-16 cursor-pointer list-none items-center gap-4 rounded-2xl p-4 [&::-webkit-details-marker]:hidden">
        <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-surface-2 text-accent">
          <Icon name={icon} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <h3 className="font-semibold">{title}</h3>
          <span
            className={`flex items-center gap-1 text-sm wrap-anywhere ${filled ? 'text-success' : 'text-ink-2'}`}
          >
            {filled ? <Icon name="check" width={16} height={16} className="shrink-0" /> : null}
            {state}
          </span>
        </span>
        <Icon name="down" className="shrink-0 text-ink-2 group-open:rotate-180" />
      </summary>
      <div className="flex flex-col gap-4 border-t border-line p-4">{children}</div>
    </details>
  );
}

/** Строка того, чего пока нет: видно, что появится, но нажать нельзя. */
export function SoonRow({ icon, title, hint }: { icon: string; title: string; hint?: string }) {
  const t = useTranslations('cabinet');
  return (
    <div
      className={`flex min-h-16 items-center gap-4 p-4 text-ink-2 ${BOX} border-dashed border-line`}
    >
      <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-surface-2">
        <Icon name={icon} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="font-semibold">{title}</span>
        {hint ? <span className="text-sm">{hint}</span> : null}
      </span>
      <span className="shrink-0 rounded-full bg-surface-2 px-3 py-1 text-sm">{t('soonShort')}</span>
    </div>
  );
}
