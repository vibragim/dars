'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { postJson } from '@/components/auth/api';
import { Notice } from '@/components/auth/ui';
import { releaseUrl, versionDate } from '@/lib/site-version';
import type { SiteUpdateView } from '@/server/site-updates';
import { PRIMARY, SECONDARY } from './styles';

const URL = '/api/studio/updates';
const POLL_MS = 5000;
/** Что делает сервер: шаги deploy/site.sh и deploy/up.sh. */
const STEPS = ['send', 'build', 'backup', 'start', 'https'] as const;
const PROBLEMS = ['check', 'download', 'disk', 'update_kept', 'update_broken'] as const;

export function UpdatePanel({ initial }: { initial: SiteUpdateView }) {
  const t = useTranslations('cabinet.updates');
  const tc = useTranslations('cabinet');
  const locale = useLocale();
  const [view, setView] = useState(initial);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Просили обновить на этой странице: по окончании скажем, чем кончилось. */
  const [asked, setAsked] = useState(false);
  /** Сайт не ответил: во время обновления он перезапускается, и это не сбой. */
  const [restarting, setRestarting] = useState(false);
  const working = view.requested || view.running;

  useEffect(() => {
    if (!working) return;
    let stopped = false;
    const timer = setInterval(async () => {
      try {
        const response = await fetch(URL, { cache: 'no-store' });
        const data = (await response.json()) as { update?: SiteUpdateView };
        if (stopped) return;
        setRestarting(response.status >= 500);
        if (data.update) setView(data.update);
      } catch {
        if (!stopped) setRestarting(true);
      }
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [working]);

  async function start() {
    if (sending) return;
    setSending(true);
    setError(null);
    const r = await postJson(URL, { action: 'start' });
    setSending(false);
    // already — обновление уже идёт: просто показываем его ход
    if (r.ok || r.error === 'already') {
      setAsked(true);
      setView((v) => ({ ...v, requested: true, problem: null }));
    } else setError(r.error === 'unavailable' ? t('silent') : tc('errors.generic'));
  }

  async function setAuto(auto: boolean) {
    if (sending) return;
    setSending(true);
    setError(null);
    setView((v) => ({ ...v, auto }));
    const r = await postJson(URL, { action: 'auto', auto });
    setSending(false);
    if (!r.ok) {
      setView((v) => ({ ...v, auto: !auto }));
      setError(tc('errors.generic'));
    }
  }

  if (view.server === 'off') {
    return <p className="rounded-2xl border border-line bg-surface p-5">{t('off')}</p>;
  }
  const date = versionDate(view.current, locale);
  const latest = versionDate(view.latest, locale);
  const updated = asked && !working && !view.problem && view.current !== initial.current;
  const at = STEPS.indexOf((view.step === 'unpack' ? 'send' : view.step) as (typeof STEPS)[number]);
  const problem = PROBLEMS.find((p) => p === view.problem) ?? 'other';
  const heading = working
    ? t('working')
    : view.available
      ? latest
        ? t('availableDate', { date: latest })
        : t('available')
      : view.checkedAt
        ? t('latest')
        : t('notChecked');

  return (
    <div className="flex flex-col gap-5">
      {view.server === 'silent' ? <Notice kind="error">{t('silent')}</Notice> : null}
      <section
        aria-labelledby="version"
        className="flex flex-col gap-4 rounded-3xl border border-line bg-surface p-5"
      >
        <div role="status">
          <h2 id="version" className="font-serif text-xl font-bold">
            {heading}
          </h2>
          <p className="text-ink-2">{date ? t('current', { date }) : t('currentOld')}</p>
        </div>
        {view.problem && !working ? <Notice kind="error">{t(`problems.${problem}`)}</Notice> : null}
        {updated ? (
          <>
            <Notice kind="success">{t('done')}</Notice>
            <button
              type="button"
              className={`${PRIMARY} self-start`}
              onClick={() => window.location.reload()}
            >
              {t('reload')}
            </button>
          </>
        ) : null}
        {working ? (
          <>
            <ol className="flex flex-col gap-2">
              {STEPS.map((step, i) => (
                <li
                  key={step}
                  aria-current={i === at ? 'step' : undefined}
                  className={i === at ? 'font-semibold text-accent' : 'text-ink-2'}
                >
                  {i < at ? '✓ ' : `${i + 1}. `}
                  {t(`steps.${step}`)}
                </li>
              ))}
            </ol>
            <p role="status" className="text-sm text-ink-2">
              {restarting ? t('restarting') : view.running ? t('workingHint') : t('waiting')}
            </p>
          </>
        ) : updated ? null : (
          <>
            {view.available && view.auto && !view.problem ? <p>{t('soon')}</p> : null}
            <button
              type="button"
              onClick={() => void start()}
              aria-disabled={sending || undefined}
              className={`${view.available ? PRIMARY : SECONDARY} self-start`}
            >
              {view.available ? t('start') : t('check')}
            </button>
          </>
        )}
        {error ? <Notice kind="error">{error}</Notice> : null}
        {view.available && view.latest ? (
          <a
            href={releaseUrl(view.latest)}
            target="_blank"
            rel="noreferrer"
            className="flex min-h-11 items-center self-start text-accent underline underline-offset-4"
          >
            {t('whatsNew')}
          </a>
        ) : null}
      </section>

      <label className="flex min-h-12 items-start gap-3 rounded-3xl border border-line bg-surface p-5">
        <input
          type="checkbox"
          checked={view.auto}
          onChange={(e) => void setAuto(e.target.checked)}
          aria-describedby="auto-hint"
          className="mt-0.5 size-5 shrink-0 accent-accent"
        />
        <span className="flex min-w-0 flex-col gap-1">
          <span className="font-semibold">{t('auto')}</span>
          <span id="auto-hint" className="text-sm text-ink-2">
            {t('autoHint')}
          </span>
        </span>
      </label>
      <p className="text-sm text-ink-2">{t('safety')}</p>
    </div>
  );
}
