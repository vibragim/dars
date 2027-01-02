'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useState } from 'react';
import { Icon } from '@/components/icons';

export type ToastState = { text: string; bad?: boolean; undo?: () => void; seq: number };
const SHOWN_MS = 10_000;

export function useToast() {
  const [toast, setToast] = useState<ToastState | null>(null);
  const show = useCallback(
    (text: string, over: { bad?: boolean; undo?: () => void } = {}) =>
      setToast((t) => ({ text, ...over, seq: (t?.seq ?? 0) + 1 })),
    [],
  );
  const hide = useCallback(() => setToast(null), []);
  return { toast, show, hide };
}

/**
 * Что только что сделали, и «Отменить». Гаснет само через 10 секунд, но не
 * пока на нём фокус или мышь; ошибка остаётся, пока её не закроют.
 */
export function Toast({
  toast,
  raised = false,
  onHide,
}: {
  toast: ToastState | null;
  /** Внизу уже стоит панель выбранных уроков: сообщение — над ней. */
  raised?: boolean;
  onHide: () => void;
}) {
  const t = useTranslations('cabinet');
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!toast || toast.bad || held) return;
    const id = window.setTimeout(onHide, SHOWN_MS);
    return () => window.clearTimeout(id);
  }, [toast, held, onHide]);
  return (
    <div
      className={`pointer-events-none fixed inset-x-3 z-40 flex justify-center ${raised ? 'bottom-72 lg:bottom-32' : 'bottom-24 lg:bottom-6'}`}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      {/* область есть всегда: появившуюся вместе с текстом диктор может пропустить */}
      <div role="status" className="contents">
        {toast ? (
          <div
            key={toast.seq}
            className={`pointer-events-auto flex max-w-xl items-center gap-1 rounded-2xl py-1 ps-4 pe-1 shadow-lg ${
              toast.bad ? 'border border-danger bg-surface text-danger' : 'bg-ink text-bg'
            }`}
          >
            <span className="py-2 wrap-anywhere">{toast.text}</span>
            {toast.undo ? (
              <button
                type="button"
                onClick={() => {
                  setHeld(false);
                  toast.undo?.();
                }}
                className="min-h-11 shrink-0 rounded-xl px-3 font-semibold underline underline-offset-4"
              >
                {t('undo')}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setHeld(false);
                onHide();
              }}
              aria-label={t('close')}
              className="grid size-11 shrink-0 place-items-center rounded-xl"
            >
              <Icon name="close" width={18} height={18} />
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
