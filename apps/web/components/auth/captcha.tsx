'use client';

import { useEffect, useRef } from 'react';
import { CAPTCHA_ORIGIN } from '@/lib/csp';

type SmartCaptcha = {
  render: (
    el: HTMLElement,
    opts: { sitekey: string; hl: string; callback: (token: string) => void },
  ) => number;
  destroy: (id: number) => void;
  reset: (id: number) => void;
};

declare global {
  interface Window {
    smartCaptcha?: SmartCaptcha;
  }
}

let loading: Promise<void> | null = null;
function load(): Promise<void> {
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `${CAPTCHA_ORIGIN}/captcha.js?render=onload`;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      loading = null;
      reject(new Error('captcha load failed'));
    };
    document.head.append(script);
  });
  return loading;
}

/**
 * Yandex SmartCaptcha; показывается только после нескольких неудачных попыток входа.
 * resetKey меняется после каждой неудачи — виджет сбрасывается и выдаёт новый токен.
 */
export function Captcha({
  siteKey,
  locale,
  onToken,
  resetKey,
}: {
  siteKey: string;
  locale: string;
  onToken: (token: string) => void;
  resetKey: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const callback = useRef(onToken);
  const widget = useRef<number | undefined>(undefined);
  useEffect(() => {
    callback.current = onToken;
  }, [onToken]);
  useEffect(() => {
    let id: number | undefined;
    let cancelled = false;
    load()
      .then(() => {
        if (cancelled || !ref.current || !window.smartCaptcha) return;
        id = widget.current = window.smartCaptcha.render(ref.current, {
          sitekey: siteKey,
          hl: locale === 'ar' ? 'en' : 'ru',
          callback: (token) => callback.current(token),
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (id !== undefined) window.smartCaptcha?.destroy(id);
      widget.current = undefined;
    };
  }, [siteKey, locale]);
  useEffect(() => {
    if (resetKey > 0 && widget.current !== undefined) window.smartCaptcha?.reset(widget.current);
  }, [resetKey]);
  return <div ref={ref} className="min-h-[100px]" />;
}
