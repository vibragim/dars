'use client';

import Link from '@/components/link';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { postJson } from '@/components/auth/api';
import { PRIMARY, SECONDARY } from '@/components/cabinet/styles';
import { Icon } from '@/components/icons';
import { ShareBar } from '@/components/polls/share-bar';
import { dropDraft, readDraft, tabStorage, writeDraft } from '@/lib/draft-store';
import { share, type PollJson } from '@/lib/poll-view';

type Saved = { choice: string[] };
const NONE: Saved = { choice: [] };
const draftKey = (id: string) => `poll:${id}`;

/**
 * Опрос (ADR 0019): вопрос, варианты, итоги. Видят все; голосуют вошедшие —
 * гость выбирает, входит, и выбор ждёт его здесь же (в этой вкладке браузера).
 * Итоги открытого опроса видны после своего голоса; ответ можно изменить, пока
 * опрос открыт.
 */
export function PollCard({
  poll: initial,
  signedIn,
  loginHref,
  until,
  place,
  level = 2,
  pinned = false,
}: {
  poll: PollJson;
  signedIn: boolean;
  /** Вход с возвратом на эту страницу. */
  loginHref: string;
  /** «31 декабря» — последний день голосования; null — без срока. */
  until: string | null;
  /** Урок или плейлист опроса: ссылка под вопросом. */
  place?: { href: string; label: string } | null;
  level?: 1 | 2 | 3;
  pinned?: boolean;
}) {
  const t = useTranslations('polls');
  const router = useRouter();
  const id = useId();
  const [poll, setPoll] = useState(initial);
  const [choice, setChoice] = useState<string[]>(initial.mine ?? []);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [restored, setRestored] = useState(false);
  // номер: та же ошибка ещё раз — новое сообщение, и диктор прочтёт его снова;
  // login — рядом ссылка «Войти» (вышли из аккаунта, пока выбирали)
  const [error, setError] = useState<{ text: string; seq: number; login?: boolean } | null>(null);
  const [done, setDone] = useState(false);
  const firstInput = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const changeRef = useRef<HTMLButtonElement>(null);
  const resultsRef = useRef<HTMLParagraphElement>(null);
  const focusResults = useRef(false);
  const fail = (text: string, login = false) =>
    setError((e) => ({ text, seq: (e?.seq ?? 0) + 1, ...(login ? { login } : {}) }));

  // страница обновилась (router.refresh) — берём свежий опрос
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- новые данные с сервера
    setPoll(initial);
  }, [initial]);

  // выбор гостя до входа ждёт его здесь после входа
  useEffect(() => {
    if (!initial.open || initial.mine) return;
    const saved = readDraft(tabStorage, draftKey(initial.id), NONE)?.value.choice ?? [];
    const known = new Set(initial.options.map((o) => o.id));
    if (saved.length === 0 || !saved.every((o) => known.has(o))) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- запись есть только в браузере
    setChoice(initial.multiple ? saved : saved.slice(0, 1));
    setRestored(signedIn);
  }, [initial, signedIn]);

  useEffect(() => {
    if (!focusResults.current) return;
    focusResults.current = false;
    resultsRef.current?.focus();
  }, [poll]);

  // опрос завершили, пока меняли ответ: правка кончилась, видны итоги
  const changing = editing && poll.open;
  const showForm = poll.open && (poll.mine === null || changing);
  const showResults = poll.results && !changing;
  const Heading = `h${level}` as const;
  const headingId = `${id}-q`;

  function pick(option: string, on: boolean) {
    setError(null);
    setDone(false);
    // выбор гостя уже вернули; новый щелчок важнее, и обновление страницы его не сбросит
    dropDraft(tabStorage, draftKey(poll.id));
    setChoice((c) =>
      poll.multiple ? (on ? [...c, option] : c.filter((o) => o !== option)) : [option],
    );
  }

  function keepChoice() {
    writeDraft<Saved>(tabStorage, draftKey(poll.id), { value: { choice }, base: NONE });
  }

  function startChange() {
    setChoice(poll.mine ?? []);
    setEditing(true);
    setDone(false);
    // фокус — на свой прежний выбор: его и меняют
    requestAnimationFrame(() =>
      (
        formRef.current?.querySelector<HTMLInputElement>('input:checked') ?? firstInput.current
      )?.focus(),
    );
  }

  function cancelChange() {
    setEditing(false);
    setChoice(poll.mine ?? []);
    setError(null);
    requestAnimationFrame(() => changeRef.current?.focus());
  }

  async function vote(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!signedIn) {
      keepChoice();
      router.push(loginHref);
      return;
    }
    if (choice.length === 0) {
      fail(t('errors.choose'));
      firstInput.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    const r = await postJson(`/api/polls/${poll.id}`, { optionIds: choice });
    setBusy(false);
    if (r.ok) {
      dropDraft(tabStorage, draftKey(poll.id));
      focusResults.current = true;
      setPoll(r.data.poll as PollJson);
      setEditing(false);
      setRestored(false);
      setDone(true);
      // «Назад» покажет страницу уже с голосом, а не ту, что браузер запомнил раньше
      router.refresh();
      return;
    }
    const code = r.status === 401 ? 'unauthorized' : r.error;
    // вышли из аккаунта: выбор дождётся после входа
    if (code === 'unauthorized') keepChoice();
    fail(
      t.has(`errors.${code}`) ? t(`errors.${code}`) : t('errors.generic'),
      code === 'unauthorized',
    );
    // опрос завершили, пока выбирали: показываем итоги
    if (code === 'closed') router.refresh();
  }

  const status = poll.open ? (until ? t('until', { date: until }) : t('openNoDate')) : t('closed');

  return (
    <article
      aria-labelledby={headingId}
      className="flex flex-col gap-4 rounded-2xl border border-line bg-surface p-5"
    >
      <div className="flex flex-col gap-1">
        <p className="flex items-center gap-2 text-sm font-semibold text-accent">
          <Icon name="poll" width={18} height={18} />
          {t('kind')}
          {pinned ? <span className="font-normal text-ink-2">· {t('pinned')}</span> : null}
        </p>
        <Heading
          id={headingId}
          dir="auto"
          className={`align-page font-serif font-bold whitespace-pre-line wrap-anywhere ${level === 1 ? 'text-3xl' : 'text-xl'}`}
        >
          {poll.question}
        </Heading>
        <p className="text-sm text-ink-2">
          {/* в итогах число голосовавших уже есть */}
          {status}
          {showResults ? null : <> · {t('voters', { count: poll.voters })}</>}
        </p>
        {place ? (
          <Link
            href={place.href}
            className="flex min-h-11 items-center self-start text-accent underline underline-offset-4"
          >
            <bdi>{place.label}</bdi>
          </Link>
        ) : null}
      </div>

      {showResults ? (
        <div className="flex flex-col gap-3">
          <p ref={resultsRef} tabIndex={-1} className="font-semibold outline-none">
            {t('results', { count: poll.voters })}
          </p>
          <ul className="flex flex-col gap-3">
            {poll.options.map((o) => {
              const votes = o.votes ?? 0;
              const pct = share(votes, poll.voters);
              const mine = poll.mine?.includes(o.id) ?? false;
              return (
                <li key={o.id} className="flex flex-col gap-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="flex min-w-0 flex-col">
                      <span dir="auto" className="align-page wrap-anywhere">
                        {o.text}
                      </span>
                      {mine ? (
                        <span className="flex items-center gap-1 text-sm font-semibold text-success">
                          <Icon name="check" width={16} height={16} className="shrink-0" />
                          {t('yourChoice')}
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums">
                      {pct}%<span className="sr-only">, {t('votes', { count: votes })}</span>
                    </span>
                  </div>
                  <ShareBar pct={pct} strong={mine} />
                </li>
              );
            })}
          </ul>
          {poll.multiple && poll.voters > 0 ? (
            <p className="text-sm text-ink-2">{t('multipleShare')}</p>
          ) : null}
          {poll.open && poll.mine ? (
            <button
              ref={changeRef}
              type="button"
              onClick={startChange}
              className={`${SECONDARY} self-start`}
            >
              {t('change')}
            </button>
          ) : null}
        </div>
      ) : null}

      {showForm ? (
        <form ref={formRef} onSubmit={vote} noValidate className="flex flex-col gap-3">
          <fieldset
            aria-labelledby={headingId}
            aria-describedby={poll.multiple ? `${id}-many` : undefined}
            className="flex min-w-0 flex-col gap-2"
          >
            {poll.multiple ? (
              <p id={`${id}-many`} className="text-sm text-ink-2">
                {t('many')}
              </p>
            ) : null}
            {poll.options.map((o, i) => (
              <label
                key={o.id}
                className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-line px-4 py-2 has-checked:border-accent"
              >
                <input
                  ref={i === 0 ? firstInput : undefined}
                  type={poll.multiple ? 'checkbox' : 'radio'}
                  name={`poll-${poll.id}`}
                  value={o.id}
                  checked={choice.includes(o.id)}
                  onChange={(e) => pick(o.id, e.target.checked)}
                  className="size-5 shrink-0 accent-accent"
                />
                <span dir="auto" className="min-w-0 wrap-anywhere">
                  {o.text}
                </span>
              </label>
            ))}
          </fieldset>
          {restored ? <p className="text-sm text-ink-2">{t('restored')}</p> : null}
          {!signedIn ? <p className="text-sm text-ink-2">{t('guestHint')}</p> : null}
          {signedIn && !poll.results ? (
            <p className="text-sm text-ink-2">{t('resultsAfter')}</p>
          ) : null}
          <div className="flex flex-wrap gap-3">
            {/* крупный шрифт: длинное слово переносится, а не раздвигает страницу */}
            <button
              type="submit"
              aria-disabled={busy || undefined}
              className={`${PRIMARY} max-w-full min-w-0 wrap-anywhere`}
            >
              {signedIn ? (busy ? t('sending') : t('vote')) : t('loginToVote')}
            </button>
            {changing ? (
              <button type="button" onClick={cancelChange} className={SECONDARY}>
                {t('cancel')}
              </button>
            ) : null}
          </div>
        </form>
      ) : null}

      {error ? (
        <p key={error.seq} role="alert" className="text-sm text-danger">
          {error.text}
          {error.login ? (
            <>
              {' '}
              <Link href={loginHref} className="font-semibold underline underline-offset-4">
                {t('login')}
              </Link>
            </>
          ) : null}
        </p>
      ) : null}
      <p role="status" className="sr-only">
        {done ? t('saved') : ''}
      </p>
    </article>
  );
}
