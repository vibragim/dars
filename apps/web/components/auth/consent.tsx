'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';

/**
 * Согласие на обработку данных: отдельная отметка, по умолчанию снята, ссылка
 * ведёт на отдельный документ (152-ФЗ, ст. 9; ADR 0030). Ссылки открываются в
 * новой вкладке: заполненная форма не пропадёт.
 */
export function ConsentField({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const t = useTranslations('auth.consent');
  const link = 'text-accent underline underline-offset-4';
  return (
    <div className="flex flex-col gap-1">
      <label className="flex min-h-12 items-start gap-3">
        <input
          type="checkbox"
          name="consent"
          required
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="mt-0.5 size-6 shrink-0 accent-(--accent)"
        />
        <span>
          {t.rich('label', {
            a: (text) => (
              <Link href="/privacy/consent" target="_blank" className={link}>
                {text}
              </Link>
            ),
          })}
        </span>
      </label>
      <Link
        href="/privacy"
        target="_blank"
        className={`inline-flex min-h-11 items-center self-start text-sm ${link}`}
      >
        {t('policy')}
      </Link>
    </div>
  );
}
