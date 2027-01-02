import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { pickText } from '@it/shared';
import { SoonRow } from '@/components/cabinet/lesson-part';
import { NoAccess, Row, Screen } from '@/components/cabinet/parts';
import { AddLessons } from '@/components/studio/add-lessons';
import { StudioNav } from '@/components/studio/studio-nav';
import { ADD_GROUPS, addKinds } from '@/lib/add-kinds';
import { isAllowed } from '@/server/auth/authorize';
import { ADD_PERMISSIONS } from '@/lib/cabinet-nav';
import { storage, studio } from '@/server/services';
import { getTextContext } from '@/server/site-config';
import { teamUser } from '@/server/team-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.add'))('title'), robots: { index: false } };
}

/** «Что добавить?» — одно место для всего, что лектор заносит на сайт. */
export default async function AddPage({
  searchParams,
}: {
  searchParams: Promise<{ collection?: string | string[] }>;
}) {
  // помощник тоже: он готовит опросы и тесты
  const user = await teamUser(ADD_PERMISSIONS);
  const t = await getTranslations('cabinet.add');
  if (!user) return <NoAccess title={t('title')} />;
  // аудио и видео добавляются прямо здесь, остальное — на своих страницах
  const lessons = isAllowed(user, 'content.edit');
  const kinds = addKinds((p) => isAllowed(user, p)).filter((k) => !k.here);
  const [{ collection }, ctx, playlists] = await Promise.all([
    searchParams,
    getTextContext(),
    lessons ? studio().playlists() : Promise.resolve([]),
  ]);
  return (
    <Screen title={t('title')} intro={t('intro')}>
      {/* у помощника нет «Материалов»: к своим опросам, тестам и новостям — отсюда */}
      {isAllowed(user, 'content.edit') ? null : (
        <StudioNav current={null} allowed={(p) => isAllowed(user, p)} />
      )}
      {lessons ? (
        <section
          id="lessons"
          aria-labelledby="add-lessons"
          className="flex scroll-mt-20 flex-col gap-4 rounded-3xl border border-line p-4 lg:p-5"
        >
          <h2 id="add-lessons" className="font-serif text-xl font-bold">
            {t('lessons')}
          </h2>
          <AddLessons
            playlists={playlists.map((p) => ({
              id: p.id,
              kind: p.kind,
              title: pickText(p.title, ctx.locale, ctx.main),
            }))}
            initialPlaylist={playlists.find((p) => p.id === collection)?.id ?? null}
            canPublish={isAllowed(user, 'content.publish')}
            canFiles={storage() !== null}
            canLinks={isAllowed(user, 'import.manage')}
            locale={ctx.locale}
            main={ctx.main}
          />
        </section>
      ) : null}
      {ADD_GROUPS.map((group) => {
        const rows = kinds.filter((k) => k.group === group);
        return rows.length === 0 ? null : (
          <section key={group} aria-labelledby={`add-${group}`} className="flex flex-col gap-3">
            <h2 id={`add-${group}`} className="font-serif text-xl font-bold">
              {t(`groups.${group}`)}
            </h2>
            <ul className="flex flex-col gap-3">
              {rows.map(({ key, href, icon }) => {
                const text = { icon, title: t(`${key}.title`), hint: t(`${key}.hint`) };
                return (
                  <li key={key}>{href ? <Row href={href} {...text} /> : <SoonRow {...text} />}</li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </Screen>
  );
}
