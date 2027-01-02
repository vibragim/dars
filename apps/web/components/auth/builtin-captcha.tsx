'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { solveChallenge } from '@/lib/captcha-work';

/** Встроенная проверка «не робот»: решается сама, человеку ничего нажимать не нужно. */
export function BuiltinCaptcha({
  onToken,
  passed = 'done',
}: {
  onToken: (token: string) => void;
  /** Что сказать после проверки: «нажмите «Войти» ещё раз» или просто «пройдена». */
  passed?: 'done' | 'passed';
}) {
  const t = useTranslations('auth');
  const [state, setState] = useState<'work' | 'done' | 'failed'>('work');
  const [round, setRound] = useState(0);
  const callback = useRef(onToken);
  useEffect(() => {
    callback.current = onToken;
  }, [onToken]);
  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      try {
        const response = await fetch('/api/auth/captcha', {
          cache: 'no-store',
          signal: stop.signal,
        });
        if (!response.ok) throw new Error('no challenge');
        const { challenge, bits } = (await response.json()) as { challenge: string; bits: number };
        const token = await solveChallenge(challenge, bits, stop.signal);
        if (!token || stop.signal.aborted) return;
        callback.current(token);
        setState('done');
      } catch {
        if (!stop.signal.aborted) setState('failed');
      }
    })();
    return () => stop.abort();
  }, [round]);
  return (
    <div role="status" className="flex flex-col items-start gap-2 text-ink-2">
      <p>{t(`builtinCaptcha.${state === 'done' ? passed : state}`)}</p>
      {state === 'failed' ? (
        <button
          type="button"
          onClick={() => {
            setState('work');
            setRound((n) => n + 1);
          }}
          className="min-h-11 text-accent underline underline-offset-4"
        >
          {t('builtinCaptcha.retry')}
        </button>
      ) : null}
    </div>
  );
}
