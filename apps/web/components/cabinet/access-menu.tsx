'use client';

import { useTranslations } from 'next-intl';
import { Icon } from '@/components/icons';
import type { Access } from '@/lib/lesson-form';
import { Popover, POPOVER_ITEM } from './popover';

export const ACCESS = ['published', 'draft', 'archived'] as const satisfies readonly Access[];
const DOT: Record<Access, string> = {
  published: 'bg-success',
  draft: 'bg-accent',
  archived: 'bg-field',
};

/**
 * Доступ к уроку прямо в списке. Меню, а не <select>: у того стрелка на
 * клавиатуре сразу меняет значение, и урок показали бы случайно.
 */
export function AccessMenu({
  title,
  value,
  busy,
  canShow,
  onChange,
}: {
  title: string;
  value: Access;
  busy: boolean;
  /** Показать можно только урок, у которого готов файл. */
  canShow: boolean;
  onChange: (next: Access) => void;
}) {
  const t = useTranslations('cabinet.access');
  return (
    <Popover
      label={t('of', { title, state: t(`${value}.label`) })}
      className={`flex min-h-11 w-full items-center gap-2 rounded-xl border border-line bg-surface px-3 text-sm font-semibold [text-align:inherit] hover:border-accent ${busy ? 'opacity-70' : ''}`}
      trigger={
        <>
          <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${DOT[value]}`} />
          <span className="flex-1">{t(`${value}.label`)}</span>
          <Icon name="down" width={16} height={16} className="shrink-0 text-ink-2" />
        </>
      }
    >
      {(close) =>
        ACCESS.map((a) => {
          const off = a === 'published' && !canShow && value !== a;
          return (
            <button
              key={a}
              type="button"
              aria-current={a === value || undefined}
              aria-disabled={off || undefined}
              onClick={() => {
                if (off) return;
                close();
                if (a !== value && !busy) onChange(a);
              }}
              className={`${POPOVER_ITEM} aria-disabled:opacity-60 aria-[current]:bg-surface-2`}
            >
              <span className="font-semibold">{t(`${a}.label`)}</span>
              <span className="text-sm text-ink-2">{t(off ? 'notReady' : `${a}.hint`)}</span>
            </button>
          );
        })
      }
    </Popover>
  );
}
