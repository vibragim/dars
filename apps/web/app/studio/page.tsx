import type { Metadata } from 'next';
import Link from '@/components/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { can } from '@it/shared';
import { PublishReady } from '@/components/cabinet/lesson-list';
import { NoAccess, PRIMARY, Row, SECONDARY } from '@/components/cabinet/parts';
import { Icon } from '@/components/icons';
import { cabinetHome } from '@/lib/cabinet-nav';
import { lessonsVersion } from '@/server/lesson-version';
import { isAllowed } from '@/server/auth/authorize';
import { currentUser } from '@/server/auth/cookies';
import { attempt } from '@/server/attempt';
import { newsActor } from '@/server/news-posts';
import { pollActor } from '@/server/polls';
import { questionActor } from '@/server/questions';
import { quizActor } from '@/server/quizzes';
import { cabinetProblems } from '@/server/service-status';
import {
  db,
  newsPosts,
  operator,
  polls,
  questions,
  quizzes,
  siteEditor,
  siteUpdates,
  studio,
  youtubeKey,
  youtubeSync,
} from '@/server/services';
import { getSiteText, getTextContext } from '@/server/site-config';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('studio'))('title'), robots: { index: false } };
}

/** «Сегодня»: первые шаги на новом сайте и то, что ждёт команду. */
export default async function TodayPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // раньше здесь был список уроков: старые ссылки с фильтром ведут туда же
  const query = await searchParams;
  const old = new URLSearchParams();
  for (const name of ['status', 'collection', 'outside']) {
    const value = query[name];
    if (typeof value === 'string') old.set(name, value);
  }
  if (old.size > 0) redirect(`/studio/materials?${old}`);

  const user = await studioUser();
  const t = await getTranslations('cabinet.today');
  if (!user) {
    // у модератора в кабинете только «Вопросы», у помощника — «Добавить»: туда и
    // ведём, а не в «нет доступа»
    const me = await currentUser();
    const home = me && cabinetHome((permission) => can(me.role, permission));
    if (home && home !== '/studio') redirect(home);
    return <NoAccess title={t('title')} />;
  }

  const canPublish = isAllowed(user, 'content.publish');
  const { locale } = await getTextContext();
  const [
    { name },
    configured,
    counts,
    rules,
    playlists,
    trouble,
    ready,
    key,
    asked,
    tq,
    pollDrafts,
    quizDrafts,
    newsDrafts,
    unnotified,
  ] = await Promise.all([
    getSiteText(locale),
    siteEditor().configured(),
    studio().counts(),
    youtubeSync().rules(),
    canPublish ? studio().playlists() : [],
    attempt('today: services', () => cabinetProblems(db()), []),
    canPublish ? studio().readyDrafts() : [],
    youtubeKey().source(),
    attempt('today: questions', () => questions().waitingCount(questionActor(user)), 0),
    getTranslations('cabinet.questions'),
    // черновики опросов и тестов ждут того, кто публикует (у остальных — 0)
    attempt('today: polls', () => polls().draftCount(pollActor(user)), 0),
    attempt('today: quizzes', () => quizzes().draftCount(quizActor(user)), 0),
    attempt('today: news', () => newsPosts().draftCount(newsActor(user)), 0),
    // опубликовал помощник или редактор, а сообщить подписчикам может только преподаватель
    attempt('today: news notice', () => newsPosts().unnotifiedCount(newsActor(user)), 0),
  ]);
  // плейлисты помощников, в которых уже есть уроки, но слушатель их не видит
  const closed = playlists.filter((c) => c.status !== 'published' && c.lessons > 0).length;
  const canConfigure = isAllowed(user, 'site.configure');
  const responsible = canConfigure ? await operator().get() : null;
  const canImport = isAllowed(user, 'import.manage');
  const update = isAllowed(user, 'settings.manage') ? await siteUpdates().get() : null;
  const newVersion = update !== null && update.server !== 'off' && update.available;
  const steps = [
    ...(canConfigure
      ? [
          { key: 'name', href: '/studio/settings/name', done: configured.name },
          { key: 'color', href: '/studio/settings/color', done: configured.palette },
        ]
      : []),
    // без ключа канал не подключить, а ключ вводит не каждый помощник
    ...(canImport && (isAllowed(user, 'settings.manage') || key)
      ? [{ key: 'youtube', href: '/studio/youtube', done: rules.length > 0 }]
      : []),
    { key: 'lesson', href: '/studio/add', done: counts.all > 0 },
    // без этого слушатели не могут зарегистрироваться (ADR 0030)
    ...(canConfigure
      ? [{ key: 'operator', href: '/studio/settings/privacy', done: responsible !== null }]
      : []),
  ] as const;
  const doneCount = steps.filter((s) => s.done).length;
  const broken = canImport ? rules.filter((r) => r.enabled && r.lastError).length : 0;
  const waiting =
    counts.draft +
      counts.failed +
      broken +
      closed +
      asked.value +
      pollDrafts.value +
      quizDrafts.value +
      newsDrafts.value +
      unnotified.value >
      0 || newVersion;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-serif text-3xl font-bold">{t('title')}</h1>
          <p className="text-ink-2">
            <bdi>{name}</bdi>
          </p>
        </div>
        <Link href="/" className={SECONDARY}>
          {t('openSite')}
        </Link>
      </div>

      {trouble.value.length > 0 ? (
        <section
          aria-labelledby="trouble"
          className="flex flex-col gap-2 rounded-2xl border border-danger bg-surface p-4"
        >
          <h2 id="trouble" className="font-semibold text-danger">
            {t('trouble.title')}
          </h2>
          <ul className="flex list-disc flex-col gap-1 ps-5">
            {trouble.value.map((key) => (
              <li key={key}>{t(`trouble.${key}`)}</li>
            ))}
          </ul>
          <p className="text-sm text-ink-2">{t('trouble.hint')}</p>
        </section>
      ) : null}

      {doneCount < steps.length ? (
        <section
          aria-labelledby="start"
          className="flex flex-col gap-4 rounded-3xl border border-line bg-surface p-5"
        >
          <div>
            <h2 id="start" className="font-serif text-xl font-bold">
              {t(doneCount === 0 ? 'start' : 'continue')}
            </h2>
            <p className="text-sm text-ink-2">
              {t('progress', { done: doneCount, total: steps.length })}
            </p>
          </div>
          <ol className="flex flex-col gap-2">
            {steps.map((s, i) => (
              <li key={s.key}>
                <Link
                  href={s.href}
                  className="flex min-h-16 items-center gap-4 rounded-2xl border border-line p-3 hover:border-accent"
                >
                  <span
                    className={`grid size-10 shrink-0 place-items-center rounded-full font-bold ${
                      s.done ? 'bg-accent text-on-accent' : 'bg-surface-2 text-accent'
                    }`}
                  >
                    {s.done ? <Icon name="check" /> : <span aria-hidden="true">{i + 1}</span>}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="font-semibold">
                      {t(`steps.${s.key}.title`)}
                      {s.done ? <span className="sr-only"> ({t('stepDone')})</span> : null}
                    </span>
                    <span className="text-sm text-ink-2">
                      {s.done ? t('stepDone') : t(`steps.${s.key}.hint`)}
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      <section aria-labelledby="waiting" className="flex flex-col gap-3">
        <h2 id="waiting" className="font-serif text-xl font-bold">
          {t('waiting')}
        </h2>
        {waiting ? (
          <ul className="flex flex-col gap-3">
            {asked.value > 0 ? (
              <li>
                <Row
                  href="/studio/questions"
                  icon="question"
                  title={tq('waiting', { count: asked.value })}
                  hint={tq('waitingHint')}
                />
              </li>
            ) : null}
            {newVersion ? (
              <li>
                <Row
                  href="/studio/settings/updates"
                  icon="download"
                  title={t('update')}
                  hint={t(update.auto ? 'updateAuto' : 'updateManual')}
                />
              </li>
            ) : null}
            {counts.draft > 0 ? (
              <li>
                <Row
                  href="/studio/materials?status=draft"
                  icon="eye"
                  title={t('drafts', { count: counts.draft })}
                  hint={t(canPublish ? 'draftsHint' : 'draftsHintHelper')}
                />
              </li>
            ) : null}
            {pollDrafts.value > 0 ? (
              <li>
                <Row
                  href="/studio/polls"
                  icon="poll"
                  title={t('pollDrafts', { count: pollDrafts.value })}
                  hint={t('activityDraftsHint')}
                />
              </li>
            ) : null}
            {quizDrafts.value > 0 ? (
              <li>
                <Row
                  href="/studio/tests"
                  icon="check"
                  title={t('quizDrafts', { count: quizDrafts.value })}
                  hint={t('activityDraftsHint')}
                />
              </li>
            ) : null}
            {newsDrafts.value > 0 ? (
              <li>
                <Row
                  href="/studio/news"
                  icon="news"
                  title={t('newsDrafts', { count: newsDrafts.value })}
                  hint={t('activityDraftsHint')}
                />
              </li>
            ) : null}
            {unnotified.value > 0 ? (
              <li>
                <Row
                  href="/studio/news"
                  icon="bell"
                  title={t('newsUnnotified', { count: unnotified.value })}
                  hint={t('newsUnnotifiedHint')}
                />
              </li>
            ) : null}
            {closed > 0 ? (
              <li>
                <Row
                  href="/studio/playlists"
                  icon="library"
                  title={t('closed', { count: closed })}
                  hint={t('closedHint')}
                />
              </li>
            ) : null}
            {counts.failed > 0 ? (
              <li>
                <Row
                  href="/studio/materials?failed=1"
                  icon="headphones"
                  title={t('failed', { count: counts.failed })}
                  hint={t('failedHint')}
                />
              </li>
            ) : null}
            {broken > 0 ? (
              <li>
                <Row
                  href="/studio/import"
                  icon="play"
                  title={t('broken', { count: broken })}
                  hint={t('brokenHint')}
                />
              </li>
            ) : null}
          </ul>
        ) : (
          <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('nothing')}</p>
        )}
        {canPublish ? <PublishReady count={ready.length} seen={lessonsVersion(ready)} /> : null}
      </section>

      <Row href="/studio/stats" icon="headphones" title={t('stats')} hint={t('statsHint')} />

      <Link href="/studio/add" className={PRIMARY}>
        {t('add')}
      </Link>
    </div>
  );
}
