import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { pickText } from '@it/shared';
import { NoAccess, Screen } from '@/components/cabinet/parts';
import { RestoreButton } from '@/components/cabinet/trash-buttons';
import { trash } from '@/server/services';
import { getTextContext } from '@/server/site-config';
import { studioUser } from '@/server/studio-page';
import { trashActor } from '@/server/trash-actor';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('cabinet.trash'))('title'), robots: { index: false } };
}

/** Корзина: удалённое лежит 30 дней, его можно вернуть. */
export default async function TrashPage() {
  const user = await studioUser();
  const t = await getTranslations('cabinet.trash');
  const ts = await getTranslations('studio');
  const actor = trashActor(user);
  if (!actor) return <NoAccess title={t('title')} />;
  const [ctx, rows] = await Promise.all([getTextContext(), trash().list(actor)]);
  return (
    <Screen
      title={t('title')}
      intro={t(actor.scope === 'all' ? 'intro' : 'introOwn')}
      back={{ href: '/studio/materials', label: ts('materialsTitle') }}
    >
      {rows.length === 0 ? (
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('empty')}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((r) => {
            const title = pickText(r.title, ctx.locale, ctx.main);
            return (
              <li
                key={r.id}
                className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4"
              >
                <div className="flex flex-col gap-1">
                  <h2 className="font-semibold">
                    <bdi>{title}</bdi>
                  </h2>
                  <p className="text-sm text-ink-2">
                    {t(`${r.kind}.kind`)} · {t('left', { count: r.daysLeft })}
                  </p>
                </div>
                <RestoreButton kind={r.kind} id={r.id} title={title} />
              </li>
            );
          })}
        </ul>
      )}
    </Screen>
  );
}
