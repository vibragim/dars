import Link from '@/components/link';
import { getTranslations } from 'next-intl/server';
import { ContinueLocal } from '@/components/continue-local';
import { HighlightCard } from '@/components/highlight-card';
import { formatLocale } from '@/i18n/messages';
import { TeacherPanel } from '@/components/cabinet/teacher-panel';
import { Cover, ItemList } from '@/components/library';
import { LoadFailed } from '@/components/load-failed';
import { UnlessContinued } from '@/components/unless-continued';
import { SOCIAL, SOCIAL_KEYS } from '@/lib/social';
import { formatDuration } from '@/lib/format';
import { liveWhen, postDay } from '@/lib/news-view';
import { lastDay } from '@/lib/poll-view';
import { attempt } from '@/server/attempt';
import { isAllowed } from '@/server/auth/authorize';
import { currentUser } from '@/server/auth/cookies';
import { pollActor } from '@/server/polls';
import { library, news, progress } from '@/server/services';
import { getHomeBlock, getSite, getTextContext } from '@/server/site-config';
import { pickText, type LocalizedText } from '@it/shared';

export const dynamic = 'force-dynamic';

const NOTHING = { value: [], failed: false };

export default async function HomePage() {
  const t = await getTranslations('home');
  const ctx = await getTextContext();
  const user = await currentUser();
  // блоки Главной включаются, называются и ограничиваются в конструкторе (home_blocks)
  const [continueBlock, episodesBlock] = await Promise.all([
    getHomeBlock('continue'),
    getHomeBlock('new_episodes'),
  ]);
  // «Продолжить»: где человек остановился в каждом цикле (у гостя — по истории на устройстве)
  const continued =
    user && continueBlock
      ? await attempt(
          'home: continue',
          () => progress().continueWatching(user.userId, continueBlock.itemLimit),
          [],
        )
      : NOTHING;
  const continueItems = continued.value;
  const continueMarks = new Map(
    continueItems.map((i) => [
      i.slug,
      { positionSec: i.positionSec, durationSec: i.durationSec, completed: false },
    ]),
  );
  // «Что нового»: новые уроки идущих циклов; не повторяет «Продолжить»
  const shown = new Set(continueItems.map((i) => i.slug));
  const site = await getSite();
  const social = SOCIAL_KEYS.flatMap((key) => {
    const url = site['site.social'][key];
    return url ? [{ key, url }] : [];
  });
  const days = site['episodes.new_badge_days'];
  const fresh =
    episodesBlock && days > 0
      ? await attempt(
          'home: new episodes',
          () => library().newEpisodes(episodesBlock.itemLimit + shown.size, days),
          [],
        )
      : NOTHING;
  const episodes = fresh.value
    .filter((e) => !shown.has(e.slug))
    .slice(0, episodesBlock?.itemLimit ?? 0);
  // в «Что нового» — и открытые опросы, и свежие тесты (решение владельца 23.12)
  const highlighted = episodesBlock
    ? await attempt(
        'home: highlights',
        () =>
          news().highlights(user ? pollActor(user) : null, {
            days: days > 0 ? days : 14,
            limit: 3,
          }),
        [],
      )
    : NOTHING;
  const highlights = highlighted.value;
  // выделяем один ближайший эфир: несколько ярких карточек подряд спорят друг с другом
  const nearestLive = highlights.find((h) => h.kind === 'post' && h.post.live === 'upcoming');
  // «Новое на сайте» не повторяет то, что уже показано выше
  for (const e of episodes) shown.add(e.slug);
  const newest = await attempt('home: latest', () => library().latest(6 + shown.size), []);
  const rest = newest.value.filter((i) => !shown.has(i.slug)).slice(0, 6);
  // без названия плейлиста шесть карточек «01 - Введение» не различить
  const latest = (
    await attempt(
      'home: latest lists',
      () => library().withCycles(rest),
      rest.map((i) => ({ ...i, collection: null })),
    )
  ).value;
  const empty = continueItems.length + episodes.length + latest.length + highlights.length === 0;
  const failed = continued.failed || fresh.failed || newest.failed || highlighted.failed;
  const [tl, tp, tq, tn] = await Promise.all([
    getTranslations('lectures'),
    getTranslations('polls'),
    getTranslations('quizzes'),
    getTranslations('news'),
  ]);
  // заголовок блока из конструктора — на языке посетителя; нет перевода — текст интерфейса
  const blockTitle = (title: LocalizedText | null | undefined, fallback: string) =>
    title?.[ctx.locale]?.trim() || fallback;
  const continueTitle = blockTitle(continueBlock?.title, tl('continue'));
  const whatsNew = (
    <section aria-labelledby="new-episodes" className="flex flex-col gap-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="new-episodes" className="font-serif text-xl font-bold">
          {blockTitle(episodesBlock?.title, t('newEpisodes'))}
        </h2>
        {highlights.length > 0 ? (
          <Link href="/news" className="text-accent underline underline-offset-4">
            {t('allNews')}
          </Link>
        ) : null}
      </div>
      <ul className="-mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 py-1 pb-2">
        {highlights.map((h) =>
          h.kind === 'poll' ? (
            <HighlightCard
              key={h.poll.id}
              href={`/polls/${h.poll.id}`}
              icon="poll"
              kind={tp('kind')}
              title={h.poll.question}
              hint={
                h.poll.mine
                  ? tp('youVoted')
                  : h.poll.closesAt
                    ? tp('until', {
                        date: lastDay(
                          h.poll.closesAt,
                          site['site.time_zone'],
                          formatLocale(ctx.locale),
                        ),
                      })
                    : tp('voteNow')
              }
            />
          ) : h.kind === 'quiz' ? (
            <HighlightCard
              key={h.quiz.id}
              href={`/tests/${h.quiz.id}`}
              icon="check"
              kind={tq('kind')}
              title={h.quiz.title}
              hint={
                h.quiz.mine?.due ? tq('dueNow') : tq('questions', { count: h.quiz.questionCount })
              }
            />
          ) : h.post.kind === 'live' && h.post.startsAt ? (
            <HighlightCard
              key={h.post.id}
              href={`/news/${h.post.id}`}
              icon="live"
              strong={h.post.live === 'now' || h === nearestLive}
              kind={tn(`live.${h.post.live ?? 'upcoming'}`)}
              title={h.post.title}
              hint={[
                tn(
                  'when',
                  liveWhen(h.post.startsAt, site['site.time_zone'], formatLocale(ctx.locale)),
                ),
                h.post.platform ? tn(`platforms.${h.post.platform}`) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            />
          ) : (
            <HighlightCard
              key={h.post.id}
              href={`/news/${h.post.id}`}
              icon="news"
              kind={tn('announcement')}
              title={h.post.title}
              hint={postDay(h.post.publishedAt, site['site.time_zone'], formatLocale(ctx.locale))}
            />
          ),
        )}
        {episodes.map((e) => (
          <UnlessContinued key={`${e.collection.slug}/${e.slug}`} slugs={[e.slug]}>
            <li className="w-64 shrink-0 snap-start">
              <Link
                href={`/l/${e.slug}?list=${e.collection.slug}`}
                className="group flex flex-col gap-2 rounded-2xl"
              >
                <Cover
                  src={e.cover}
                  badge={formatDuration(e.durationSec)}
                  audio={e.format === 'audio'}
                />
                <span className="line-clamp-2 font-semibold leading-snug group-hover:underline">
                  <bdi>{pickText(e.title, ctx.locale, ctx.main)}</bdi>
                </span>
                <span className="line-clamp-1 text-sm text-ink-2">
                  <bdi>{pickText(e.collection.title, ctx.locale, ctx.main)}</bdi>
                </span>
              </Link>
            </li>
          </UnlessContinued>
        ))}
      </ul>
    </section>
  );
  return (
    <section data-wide="" className="flex flex-col gap-5">
      <h1 className="sr-only">{t('title')}</h1>
      {user && isAllowed(user, 'content.edit') ? <TeacherPanel user={user} /> : null}
      {failed ? <LoadFailed /> : null}
      {!continueBlock ? null : user ? (
        continueItems.length > 0 ? (
          <section aria-labelledby="continue" className="flex flex-col gap-4">
            <h2 id="continue" className="font-serif text-xl font-bold">
              {continueTitle}
            </h2>
            <ItemList cards items={continueItems} ctx={ctx} progress={continueMarks} />
          </section>
        ) : null
      ) : (
        <ContinueLocal title={continueTitle} locale={ctx.locale} main={ctx.main} />
      )}
      {highlights.length > 0 ? (
        whatsNew
      ) : episodes.length > 0 ? (
        // без опросов и тестов блок прячется, если все новые уроки уже в «Продолжить»
        <UnlessContinued slugs={episodes.map((e) => e.slug)}>{whatsNew}</UnlessContinued>
      ) : null}
      {/* приветствия на Главной нет (просьба владельца 24.12.2026): сразу уроки.
          Пояснение — только пока показывать нечего */}
      {empty && !failed ? (
        <p className="rounded-3xl border border-line bg-surface p-6 text-ink-2">{t('intro')}</p>
      ) : null}
      {latest.length > 0 ? (
        <section aria-labelledby="latest" className="flex flex-col gap-4">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="latest" className="font-serif text-xl font-bold">
              {t('latest')}
            </h2>
            <Link
              href="/lectures"
              className="inline-flex min-h-11 items-center text-accent underline underline-offset-4"
            >
              {t('allLectures')}
            </Link>
          </div>
          <ItemList
            cards
            items={latest}
            ctx={ctx}
            progress={
              user
                ? await progress().forSlugs(
                    user.userId,
                    latest.map((i) => i.slug),
                  )
                : null
            }
          />
        </section>
      ) : null}
      {social.length > 0 ? (
        <section aria-labelledby="social" className="flex flex-col gap-3">
          <h2 id="social" className="font-serif text-xl font-bold">
            {t('social')}
          </h2>
          <ul className="flex flex-wrap gap-2">
            {social.map(({ key, url }) => (
              <li key={key}>
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex min-h-12 items-center rounded-2xl border border-line bg-surface px-5 py-2.5 font-semibold"
                >
                  {SOCIAL[key].name}
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {site['site.operator'] ? (
        <Link
          href="/privacy"
          className="inline-flex min-h-11 items-center self-start text-sm text-ink-2 underline underline-offset-4"
        >
          {t('privacy')}
        </Link>
      ) : null}
    </section>
  );
}
