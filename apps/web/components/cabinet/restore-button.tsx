'use client';

import { useTranslations } from 'next-intl';
import { postJson } from '@/components/auth/api';
import { SECONDARY } from './styles';
import { useActionError } from './use-action-error';
import { useSave } from './use-save';

export function RestoreButton({ id, label }: { id: string; label: string }) {
  const t = useTranslations('cabinet');
  const errorText = useActionError();
  const { busy, result, run } = useSave();
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-disabled={busy || undefined}
        onClick={() => void run(() => postJson('/api/studio/site/restore', { id }))}
        className={`${SECONDARY} self-start`}
      >
        {busy ? t('saving') : t('history.restore')}
        <span className="sr-only"> {label}</span>
      </button>
      <span role="status" className="text-sm text-ink-2">
        {!result
          ? null
          : 'error' in result
            ? errorText(result.error, t('errors.generic'))
            : t('history.restored')}
      </span>
    </div>
  );
}
