'use client';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { postJson } from '@/components/auth/api';
import { Field, Notice } from '@/components/auth/ui';
import { ConfirmButton } from './confirm-button';
import { PRIMARY, SECONDARY } from './parts';

type Playlist = { id: string; title: string; count: number; connected: boolean };
type Step = 'key' | 'channel' | 'pick' | 'done';
const STEP_NO: Record<Step, number> = { key: 1, channel: 2, pick: 3, done: 3 };
const LINK =
  'inline-flex min-h-11 items-center self-start text-accent underline underline-offset-4';

const API_PAGE = 'https://console.cloud.google.com/apis/library/youtube.googleapis.com';
const KEYS_PAGE = 'https://console.cloud.google.com/apis/credentials';

/** Подключение YouTube: ключ → канал → плейлисты. На каждом шаге одно действие. */
export function YoutubeWizard({
  source,
  canSetKey,
  canPublish,
  channel: savedChannel,
}: {
  source: 'cabinet' | 'env' | null;
  canSetKey: boolean;
  canPublish: boolean;
  channel: string;
}) {
  const t = useTranslations('cabinet.youtube');
  const router = useRouter();
  const [step, setStep] = useState<Step>(source ? 'channel' : 'key');
  const [key, setKey] = useState('');
  const [channel, setChannel] = useState(savedChannel);
  const [found, setFound] = useState<{ title: string; playlists: Playlist[] } | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [done, setDone] = useState<{ connected: number; failed: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(step);
  // новый шаг: фокус на его заголовок, чтобы диктор прочитал, что делать дальше
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    heading.current?.focus();
  }, [step]);

  async function call(url: string, body: unknown, method = 'POST') {
    if (busy) return null;
    setBusy(true);
    setError(null);
    const r = await postJson(url, body, method);
    setBusy(false);
    if (r.ok) return r.data;
    setError(t.has(`errors.${r.error}`) ? t(`errors.${r.error}`) : t('errors.generic'));
    return null;
  }
  const go = (next: Step) => {
    setError(null);
    setStep(next);
  };

  async function saveKey(e: FormEvent) {
    e.preventDefault();
    if (!(await call('/api/studio/youtube/key', { key }))) return;
    setKey('');
    go('channel');
    router.refresh();
  }
  async function findPlaylists(e: FormEvent) {
    e.preventDefault();
    const data = await call('/api/studio/youtube/playlists', { channel });
    if (!data) return;
    const playlists = data.playlists as Playlist[];
    setFound({ title: String(data.title), playlists });
    setPicked(new Set(playlists.filter((p) => !p.connected).map((p) => p.id)));
    go('pick');
  }
  async function connect(e: FormEvent) {
    e.preventDefault();
    const playlists = found?.playlists.filter((p) => picked.has(p.id)) ?? [];
    if (playlists.length === 0) {
      setError(t('pickSome'));
      return;
    }
    const data = await call('/api/studio/youtube/connect', {
      playlists: playlists.map(({ id, title }) => ({ id, title: title.slice(0, 300) })),
    });
    if (!data) return;
    setDone({ connected: Number(data.connected), failed: data.failed as string[] });
    go('done');
    router.refresh();
  }

  const title = (
    <div className="flex flex-col gap-1">
      {step === 'done' ? null : (
        <p className="text-sm text-ink-2">{t('stepOf', { step: STEP_NO[step] })}</p>
      )}
      <h2 ref={heading} tabIndex={-1} className="font-serif text-xl font-bold outline-none">
        {t(step === 'done' && !done?.connected ? 'done.titleNone' : `${step}.title`)}
      </h2>
    </div>
  );
  const problem = error ? <Notice kind="error">{error}</Notice> : null;
  const external = (href: string, label: string) => (
    <a href={href} target="_blank" rel="noopener noreferrer" className={LINK}>
      {label}
      <span className="sr-only"> {t('newTab')}</span>
    </a>
  );

  if (step === 'key') {
    if (!canSetKey) {
      return <p className="rounded-2xl border border-line bg-surface p-5">{t('key.askTeacher')}</p>;
    }
    return (
      <form onSubmit={(e) => void saveKey(e)} noValidate className="flex flex-col gap-5">
        {title}
        <p>{t('key.why')}</p>
        <ol className="flex list-decimal flex-col gap-3 ps-6">
          <li>
            <p>{t('key.s1')}</p>
            {external(API_PAGE, t('key.openApi'))}
          </li>
          <li>
            <p>{t('key.s2')}</p>
            {external(KEYS_PAGE, t('key.openKeys'))}
          </li>
          <li>{t('key.s3')}</li>
          <li>{t('key.s4')}</li>
        </ol>
        <Field
          label={t('key.field')}
          hint={t('key.hint')}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={200}
          dir="ltr"
          placeholder="AIza…"
        />
        {problem}
        <button type="submit" aria-disabled={busy || undefined} className={PRIMARY}>
          {busy ? t('checking') : t('key.check')}
        </button>
        {source ? (
          <button type="button" onClick={() => go('channel')} className={SECONDARY}>
            {t('back')}
          </button>
        ) : (
          <Link href="/studio/import" className={LINK}>
            {t('key.without')}
          </Link>
        )}
      </form>
    );
  }
  if (step === 'channel') {
    return (
      <div className="flex flex-col gap-6">
        <form onSubmit={(e) => void findPlaylists(e)} noValidate className="flex flex-col gap-5">
          {title}
          <Field
            label={t('channel.field')}
            hint={t('channel.hint')}
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
            inputMode="url"
            autoCapitalize="none"
            maxLength={500}
            dir="ltr"
            placeholder="youtube.com/@channel"
          />
          {problem}
          <button type="submit" aria-disabled={busy || undefined} className={PRIMARY}>
            {busy ? t('searching') : t('channel.find')}
          </button>
        </form>
        <section className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-4">
          <h2 className="font-semibold">{t('key.status')}</h2>
          <p className="text-sm text-ink-2">
            {t(source === 'env' ? 'key.statusEnv' : 'key.statusSaved')}
          </p>
          {canSetKey ? (
            <div className="flex flex-wrap gap-x-5">
              <button type="button" onClick={() => go('key')} className={LINK}>
                {t('key.change')}
              </button>
            </div>
          ) : null}
          {canSetKey && source !== 'env' ? (
            <ConfirmButton
              danger
              label={t('key.remove')}
              question={t('key.removeQuestion')}
              yes={t('key.removeYes')}
              run={() => postJson('/api/studio/youtube/key', {}, 'DELETE')}
              onDone={() => {
                go('key');
                router.refresh();
              }}
              errorText={(code) => (t.has(`errors.${code}`) ? t(`errors.${code}`) : null)}
            />
          ) : null}
        </section>
      </div>
    );
  }
  if (step === 'pick' && found?.playlists.length === 0) {
    return (
      <div className="flex flex-col gap-5">
        {title}
        <p>
          <bdi>{t('pick.empty', { title: found.title })}</bdi>
        </p>
        <Link href="/studio/add" className={PRIMARY}>
          {t('pick.byLinks')}
        </Link>
        <button type="button" onClick={() => go('channel')} className={SECONDARY}>
          {t('back')}
        </button>
      </div>
    );
  }
  if (step === 'pick' && found) {
    const free = found.playlists.filter((p) => !p.connected);
    const all = free.length > 0 && free.every((p) => picked.has(p.id));
    return (
      <form onSubmit={(e) => void connect(e)} className="flex flex-col gap-5">
        {title}
        <p className="text-ink-2">
          <bdi>{t('pick.found', { title: found.title, count: found.playlists.length })}</bdi>
        </p>
        {free.length > 1 ? (
          <button
            type="button"
            onClick={() => setPicked(all ? new Set() : new Set(free.map((p) => p.id)))}
            className={LINK}
          >
            {t(all ? 'pick.none' : 'pick.all')}
          </button>
        ) : null}
        <ul aria-label={t('pick.title')} className="flex flex-col gap-2">
          {found.playlists.map((p) => (
            <li key={p.id}>
              <label className="flex min-h-14 cursor-pointer items-center gap-4 rounded-2xl border border-line bg-surface p-4">
                <input
                  type="checkbox"
                  checked={p.connected || picked.has(p.id)}
                  disabled={p.connected}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(p.id);
                    else next.delete(p.id);
                    setPicked(next);
                  }}
                  className="size-5 shrink-0 accent-accent"
                />
                <span className="flex min-w-0 flex-col">
                  <span className="font-semibold">
                    <bdi>{p.title}</bdi>
                  </span>
                  <span className="text-sm text-ink-2">
                    {p.connected ? t('pick.connected') : t('pick.count', { count: p.count })}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <p className="text-sm text-ink-2">
          {t(canPublish ? 'pick.afterTeacher' : 'pick.afterHelper')}
        </p>
        {problem}
        {free.length > 0 ? (
          <button type="submit" aria-disabled={busy || undefined} className={PRIMARY}>
            {busy ? t('connecting') : t('pick.connect', { count: picked.size })}
          </button>
        ) : null}
        <button type="button" onClick={() => go('channel')} className={SECONDARY}>
          {t('back')}
        </button>
      </form>
    );
  }
  return (
    <div className="flex flex-col gap-5">
      {title}
      {done?.connected ? <p>{t('done.text', { count: done.connected })}</p> : null}
      {done && done.failed.length > 0 ? (
        <Notice kind="error">{t('done.failed', { titles: done.failed.join(', ') })}</Notice>
      ) : null}
      <Link href="/studio" className={PRIMARY}>
        {t('done.home')}
      </Link>
      <Link href="/studio/import" className={SECONDARY}>
        {t('done.rules')}
      </Link>
    </div>
  );
}
