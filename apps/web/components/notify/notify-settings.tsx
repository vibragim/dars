'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { postJson } from '@/components/auth/api';
import { PRIMARY, SECONDARY } from '@/components/cabinet/styles';
import Link from '@/components/link';
import {
  currentSubscription,
  keyBytes,
  pushSupported,
  sameServerKey,
  siteWorker,
  subscriptionBody,
  type PushState,
} from './push-control';

type Topic = 'news' | 'lessons' | 'reviews';
type Settings = { email: boolean } & Record<Topic, boolean>;
const TOPICS: readonly Topic[] = ['news', 'lessons', 'reviews'];
/** Где показать итог: под теми переключателями, которые только что нажали. */
type Section = 'where' | 'topics' | 'follows';
/** quiet — только для диктора: то же самое уже видно на экране. */
type Note = { section: Section; text: string; error: boolean; quiet: boolean; seq: number };

/** iPhone и iPad (iPadOS называет себя Mac, но у него сенсорный экран). */
const appleMobile = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1);

/**
 * Свои уведомления (ADR 0020): куда (письма, push в этом браузере) и о чём
 * (новости и эфиры, новые уроки в плейлистах, за которыми следишь, напоминания
 * о повторении теста). Каждый переключатель сохраняется сразу; не сохранилось —
 * возвращается как был, и рядом сказано почему.
 */
export function NotifySettings({
  initial,
  emailAddress,
  devices,
  follows: initialFollows,
  publicKey,
}: {
  initial: Settings;
  /** Подтверждённая почта, куда уйдут письма; null — писем включить нельзя. */
  emailAddress: string | null;
  /** Сколько браузеров человека получают push (вместе с этим). */
  devices: number;
  follows: Array<{ id: string; slug: string; title: string }>;
  /** Ключ сервера для push; null — push на сайте не настроен. */
  publicKey: string | null;
}) {
  const t = useTranslations('notify');
  // после каждого сохранения — refresh: «Назад» покажет страницу уже с новым состоянием
  const router = useRouter();
  const id = useId();
  const [settings, setSettings] = useState(initial);
  const [follows, setFollows] = useState(initialFollows);
  // без ключа сервера push на сайте нет: проверять нечего
  const [push, setPush] = useState<PushState>(publicKey ? 'checking' : 'off');
  const [others, setOthers] = useState(devices);
  const [pushBusy, setPushBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const pending = useRef(new Set<string>());
  const seq = useRef(0);
  // куда перевести фокус, когда кнопка, на которой он был, исчезла
  const deniedRef = useRef<HTMLParagraphElement>(null);
  const followsRef = useRef<HTMLHeadingElement>(null);
  const focusAfter = useRef<'denied' | { follow: string | null } | null>(null);

  useEffect(() => {
    const target = focusAfter.current;
    if (target === null) return;
    focusAfter.current = null;
    if (target === 'denied') return deniedRef.current?.focus();
    const next = target.follow
      ? document.querySelector<HTMLElement>(`[data-unfollow="${target.follow}"]`)
      : null;
    (next ?? followsRef.current)?.focus();
  }, [push, follows]);

  /** Дойдёт ли уведомление хоть куда-то: письма на почту или push хотя бы в одном браузере. */
  const reaches = (s: Settings, p: PushState, o: number) =>
    (s.email && emailAddress !== null) || p === 'on' || (p !== 'checking' && o > 0);

  function say(section: Section, text: string, { error = false, quiet = false } = {}) {
    seq.current += 1;
    const next = { section, text, error, quiet, seq: seq.current };
    // то же «Сохранено» ещё раз: строку сначала очищаем, иначе диктор промолчит
    setNote(null);
    requestAnimationFrame(() => setNote((n) => (n && n.seq > next.seq ? n : next)));
  }
  const failText = (r: { error: string; status: number }) => {
    const code = r.status === 401 ? 'unauthorized' : r.error;
    return t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic');
  };

  // есть ли push в этом браузере: подписка браузера и что сайт помнит её за этим человеком
  useEffect(() => {
    if (!publicKey) return;
    let gone = false;
    const set = (state: PushState, here = false) => {
      if (gone) return;
      setPush(state);
      // остальные устройства — без этого браузера
      if (here) setOthers((n) => Math.max(0, n - 1));
    };
    (async () => {
      if (!pushSupported()) return set('unsupported');
      if (Notification.permission === 'denied') return set('denied');
      const sub = await currentSubscription();
      if (!sub || !sameServerKey(sub, keyBytes(publicKey))) return set('off');
      const r = await postJson('/api/me/push', { action: 'check', endpoint: sub.endpoint });
      if (r.ok && r.data.subscribed === true) set('on', true);
      else set('off');
    })().catch(() => set('off'));
    return () => {
      gone = true;
    };
  }, [publicKey]);

  async function change(key: keyof Settings, value: boolean) {
    if (pending.current.has(key)) return;
    pending.current.add(key);
    const before = settings[key];
    setSettings((s) => ({ ...s, [key]: value }));
    const r = await postJson('/api/me/notifications', { [key]: value }, 'PATCH');
    pending.current.delete(key);
    const section = key === 'email' ? 'where' : 'topics';
    if (r.ok) {
      router.refresh();
      // выключили последнее, куда приходят уведомления, — сказать сразу, а не только вверху
      const still = reaches({ ...settings, [key]: value }, push, others);
      return say(section, t(still ? 'saved' : 'savedNowhere'));
    }
    setSettings((s) => ({ ...s, [key]: before }));
    say(section, failText(r), { error: true });
  }

  async function enablePush() {
    if (pushBusy || !publicKey) return;
    setPushBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission === 'denied') {
        // кнопки больше нет: фокус — на строку «запрещено в настройках», диктор её прочтёт
        focusAfter.current = 'denied';
        setPush('denied');
        return;
      }
      if (permission !== 'granted') {
        setPush('off');
        return say('where', t('push.notAllowed'), { error: true });
      }
      const registration = await siteWorker();
      if (!registration) return say('where', t('push.failed'), { error: true });
      const key = keyBytes(publicKey);
      let sub = await registration.pushManager.getSubscription();
      // ключ сервера сменили: старая подписка больше не примет сообщения
      if (sub && !sameServerKey(sub, key)) {
        await sub.unsubscribe();
        sub = null;
      }
      sub ??= await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key,
      });
      const r = await postJson('/api/me/push', { action: 'subscribe', ...subscriptionBody(sub) });
      if (!r.ok) {
        // служба push этого браузера нам незнакома: подписку не держим зря
        if (r.error === 'bad_endpoint') await sub.unsubscribe().catch(() => {});
        return say('where', r.error === 'bad_endpoint' ? t('push.unknownService') : failText(r), {
          error: true,
        });
      }
      setPush('on');
      router.refresh();
      // «Включён на этом устройстве» уже видно в блоке: диктору — коротко то же
      say('where', t('push.enabled'), { quiet: true });
    } catch {
      say('where', t('push.failed'), { error: true });
    } finally {
      setPushBusy(false);
    }
  }

  async function disablePush() {
    if (pushBusy) return;
    setPushBusy(true);
    try {
      const sub = await currentSubscription();
      if (sub) {
        // сначала сайту: пока подписка жива, её адрес ещё известен
        const r = await postJson('/api/me/push', { action: 'unsubscribe', endpoint: sub.endpoint });
        if (!r.ok) return say('where', failText(r), { error: true });
        await sub.unsubscribe().catch(() => {});
      }
      setPush('off');
      router.refresh();
      say('where', t(reaches(settings, 'off', others) ? 'push.disabled' : 'push.disabledNowhere'));
    } catch {
      say('where', t('errors.generic'), { error: true });
    } finally {
      setPushBusy(false);
    }
  }

  /** Выключить push на других своих устройствах (этот браузер остаётся как есть). */
  async function disableOthers() {
    if (pushBusy) return;
    setPushBusy(true);
    try {
      const sub = push === 'on' ? await currentSubscription() : null;
      const r = await postJson('/api/me/push', {
        action: 'unsubscribe_others',
        ...(sub ? { endpoint: sub.endpoint } : {}),
      });
      if (!r.ok) return say('where', failText(r), { error: true });
      setOthers(0);
      router.refresh();
      say('where', t(reaches(settings, push, 0) ? 'push.othersOff' : 'push.othersOffNowhere'));
    } catch {
      say('where', t('errors.generic'), { error: true });
    } finally {
      setPushBusy(false);
    }
  }

  async function unfollow(playlist: { id: string; title: string }) {
    if (pending.current.has(playlist.id)) return;
    pending.current.add(playlist.id);
    const r = await postJson(`/api/me/follows/${playlist.id}`, {}, 'DELETE');
    pending.current.delete(playlist.id);
    if (!r.ok) return say('follows', failText(r), { error: true });
    // кнопка исчезнет вместе со строкой: фокус — на соседнюю строку или на заголовок
    const at = follows.findIndex((f) => f.id === playlist.id);
    const near = follows[at + 1] ?? follows[at - 1];
    focusAfter.current = { follow: near?.id ?? null };
    setFollows((list) => list.filter((f) => f.id !== playlist.id));
    router.refresh();
    say('follows', t('unfollowed', { title: playlist.title }));
  }

  const reachable = reaches(settings, push, others);

  return (
    <div className="flex flex-col gap-6">
      {push !== 'checking' && !reachable ? (
        <p className="rounded-2xl border border-line bg-surface-2 p-4">{t('nowhere')}</p>
      ) : null}

      <section
        aria-labelledby={`${id}-where`}
        className="flex flex-col gap-4 rounded-3xl border border-line bg-surface p-5"
      >
        <h2 id={`${id}-where`} className="font-serif text-xl font-bold">
          {t('where')}
        </h2>
        <label className="flex min-h-12 items-start gap-3">
          <input
            type="checkbox"
            checked={settings.email && emailAddress !== null}
            disabled={emailAddress === null}
            onChange={(e) => void change('email', e.target.checked)}
            aria-describedby={`${id}-email`}
            className="mt-0.5 size-5 shrink-0 accent-accent"
          />
          <span className="flex min-w-0 flex-col gap-1">
            {/* писем включить нельзя — подпись бледнее, как у выключенного */}
            <span className={`font-semibold ${emailAddress === null ? 'text-ink-2' : ''}`}>
              {t('email')}
            </span>
            <span id={`${id}-email`} className="text-sm text-ink-2 wrap-anywhere">
              {emailAddress
                ? t.rich('emailTo', { address: () => <bdi dir="ltr">{emailAddress}</bdi> })
                : t('emailNone')}
            </span>
          </span>
        </label>

        {publicKey ? (
          <div className="flex flex-col gap-3 border-t border-line pt-4">
            <div className="flex flex-col gap-1">
              <h3 className="font-semibold">{t('push.title')}</h3>
              <p className="text-sm text-ink-2">{t('push.hint')}</p>
            </div>
            {push === 'checking' ? (
              <p className="text-sm text-ink-2">{t('push.checking')}</p>
            ) : push === 'unsupported' ? (
              <p className="text-sm">
                {t(appleMobile() ? 'push.unsupportedIos' : 'push.unsupported')}
              </p>
            ) : push === 'denied' ? (
              <p ref={deniedRef} tabIndex={-1} className="text-sm outline-none">
                {t('push.denied')}
              </p>
            ) : (
              <>
                {push === 'on' ? (
                  <p className="font-semibold text-success">{t('push.on')}</p>
                ) : null}
                {/* одна и та же кнопка для «включить» и «выключить»: фокус остаётся на ней */}
                <button
                  type="button"
                  onClick={() => void (push === 'on' ? disablePush() : enablePush())}
                  aria-disabled={pushBusy || undefined}
                  className={`${push === 'on' ? SECONDARY : PRIMARY} self-start`}
                >
                  {push === 'on'
                    ? t('push.disable')
                    : pushBusy
                      ? t('push.enabling')
                      : t('push.enable')}
                </button>
              </>
            )}
            {push !== 'checking' && others > 0 ? (
              // забыли выйти на чужом компьютере — выключить там, не заходя туда
              <div className="flex flex-col gap-2">
                <p className="text-sm text-ink-2">{t('push.others', { count: others })}</p>
                <button
                  type="button"
                  onClick={() => void disableOthers()}
                  aria-disabled={pushBusy || undefined}
                  className="flex min-h-11 items-center self-start text-sm font-semibold text-accent underline underline-offset-4"
                >
                  {t('push.disableOthers')}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
        <SectionNote here="where" note={note} />
      </section>

      {/* заголовок — настоящий (по нему переходят), он же — имя группы переключателей */}
      <div className="flex flex-col gap-4 rounded-3xl border border-line bg-surface p-5">
        <h2 id={`${id}-topics`} className="font-serif text-xl font-bold">
          {t('topics')}
        </h2>
        <fieldset aria-labelledby={`${id}-topics`} className="flex min-w-0 flex-col gap-4">
          {TOPICS.map((topic) => (
            <label key={topic} className="flex min-h-12 items-start gap-3">
              <input
                type="checkbox"
                checked={settings[topic]}
                onChange={(e) => void change(topic, e.target.checked)}
                aria-describedby={`${id}-${topic}`}
                className="mt-0.5 size-5 shrink-0 accent-accent"
              />
              <span className="flex min-w-0 flex-col gap-1">
                <span className="font-semibold">{t(`${topic}.title`)}</span>
                <span id={`${id}-${topic}`} className="text-sm text-ink-2">
                  {t(`${topic}.hint`)}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="text-sm text-ink-2">{t('answers')}</p>
        <SectionNote here="topics" note={note} />
      </div>

      <section
        aria-labelledby={`${id}-follows`}
        className="flex flex-col gap-4 rounded-3xl border border-line bg-surface p-5"
      >
        <h2
          id={`${id}-follows`}
          ref={followsRef}
          tabIndex={-1}
          className="font-serif text-xl font-bold outline-none"
        >
          {t('follows')}
        </h2>
        {follows.length === 0 ? (
          <p className="text-ink-2">{t('followsEmpty')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {follows.map((f) => (
              <li
                key={f.id}
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line pb-2 last:border-0"
              >
                <Link
                  href={`/p/${f.slug}`}
                  className="flex min-h-11 min-w-0 items-center underline-offset-4 hover:underline"
                >
                  <bdi className="wrap-anywhere">{f.title}</bdi>
                </Link>
                <button
                  type="button"
                  data-unfollow={f.id}
                  onClick={() => void unfollow(f)}
                  className="flex min-h-11 items-center text-sm font-semibold text-accent underline underline-offset-4"
                >
                  {t('unfollow')}
                  <span className="sr-only">: {f.title}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <SectionNote here="follows" note={note} />
      </section>
    </div>
  );
}

/**
 * Итог под нажатым: «Сохранено» — вежливо (status), ошибка — сразу (alert).
 * Строка статуса стоит всегда: живую область, которой не было, диктор может
 * не прочесть.
 */
function SectionNote({ here, note }: { here: Section; note: Note | null }) {
  const mine = note?.section === here ? note : null;
  return (
    <>
      <p role="status" className={mine?.quiet ? 'sr-only' : 'text-sm font-semibold text-success'}>
        {mine && !mine.error ? mine.text : ''}
      </p>
      {mine?.error ? (
        <p key={mine.seq} role="alert" className="text-sm text-danger">
          {mine.text}
        </p>
      ) : null}
    </>
  );
}
