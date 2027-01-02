import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { pickText } from '@it/shared';
import { ImportNav } from '@/components/studio/import-nav';
import { ImportRuleForm } from '@/components/studio/import-rule-form';
import { RuleActions, RulesStatus } from '@/components/studio/rule-actions';
import { StudioNav } from '@/components/studio/studio-nav';
import { isAllowed } from '@/server/auth/authorize';
import { youtubeKey, youtubeSync } from '@/server/services';
import { getSite, getTextContext } from '@/server/site-config';
import { studioUser } from '@/server/studio-page';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('studio.sync'))('title'), robots: { index: false } };
}

export default async function ImportPage() {
  const user = await studioUser();
  const t = await getTranslations('studio');
  const ts = await getTranslations('studio.sync');
  if (!user || !isAllowed(user, 'import.manage')) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="font-serif text-3xl font-bold">{ts('title')}</h1>
        <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">{t('noAccess')}</p>
      </div>
    );
  }
  const sync = youtubeSync();
  const [ctx, site, rules, targets, hasKey] = await Promise.all([
    getTextContext(),
    getSite(),
    sync.rules(),
    sync.targets(),
    youtubeKey()
      .source()
      .then((s) => s !== null),
  ]);
  const when = new Intl.DateTimeFormat('ru', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: site['site.time_zone'],
  });
  const text = (v: Parameters<typeof pickText>[0]) => pickText(v, ctx.locale, ctx.main);
  const canPublish = isAllowed(user, 'content.publish');
  const logText = (code: string) => (ts.has(`log.${code}`) ? ts(`log.${code}`) : code);

  return (
    <div className="flex flex-col gap-6">
      <h1 className="font-serif text-3xl font-bold">{ts('title')}</h1>
      <p className="text-ink-2">{ts('intro')}</p>
      <StudioNav current="import" allowed={(p) => isAllowed(user, p)} />
      <ImportNav current="sync" />
      {hasKey ? null : (
        <div className="flex flex-col gap-2 rounded-2xl border border-line bg-surface-2 p-4 text-sm">
          <p>{ts('noKey')}</p>
          {isAllowed(user, 'settings.manage') ? (
            <Link
              href="/studio/youtube"
              className="flex min-h-11 items-center self-start font-semibold text-accent underline underline-offset-4"
            >
              {ts('addKey')}
            </Link>
          ) : null}
        </div>
      )}

      <section aria-labelledby="new-rule" className="flex flex-col gap-3">
        <h2 id="new-rule" className="font-serif text-xl font-bold">
          {ts('newRule')}
        </h2>
        <ImportRuleForm
          canPublish={canPublish}
          targets={targets.map((c) => ({ id: c.id, title: text(c.title) }))}
        />
      </section>

      <section aria-labelledby="rules" className="flex flex-col gap-3">
        <h2 id="rules" tabIndex={-1} className="font-serif text-xl font-bold outline-none">
          {ts('rules')}
        </h2>
        <RulesStatus />
        {rules.length === 0 ? (
          <p className="rounded-2xl border border-line bg-surface p-5 text-ink-2">
            {ts('noRules')}
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {rules.map((r) => {
              const title = text(r.collection.title);
              const headingId = `rule-${r.id}`;
              // плейлист помощника скрыт, пока преподаватель его не откроет (ADR 0010)
              const hidden = r.collection.status !== 'published';
              const visible = !hidden && !r.trashed && r.published > 0;
              return (
                <li
                  key={r.id}
                  className="flex flex-col gap-2 rounded-2xl border border-line bg-surface p-4"
                >
                  <h3 id={headingId} tabIndex={-1} className="font-semibold outline-none">
                    {visible ? (
                      <Link
                        href={`/p/${r.collection.slug}`}
                        className="underline-offset-4 hover:underline"
                      >
                        {title}
                      </Link>
                    ) : (
                      title
                    )}
                  </h3>
                  <p className="text-sm text-ink-2">
                    {ts('lessonsCount', { count: r.lessons })}
                    {r.drafts > 0 ? <> · {ts('draftsCount', { count: r.drafts })}</> : null} ·{' '}
                    {ts(r.publishMode === 'publish' ? 'modePublish' : 'modeDraft')} ·{' '}
                    {ts(r.numbering === 'title' ? 'modeTitle' : 'modeRelease')}
                    {r.numberTemplate ? (
                      <>
                        {' '}
                        «<bdi>{r.numberTemplate}</bdi>»
                      </>
                    ) : null}
                  </p>
                  {r.trashed ? (
                    <p className="text-sm">
                      {ts('trashed')}{' '}
                      <Link
                        href="/studio/trash"
                        className="inline-flex min-h-11 items-center text-accent underline underline-offset-4"
                      >
                        {ts('openTrash')}
                      </Link>
                    </p>
                  ) : hidden ? (
                    <p className="text-sm text-ink-2">{ts('hiddenHelper')}</p>
                  ) : r.published === 0 ? (
                    <p className="text-sm text-ink-2">{ts('notVisible')}</p>
                  ) : null}
                  {r.drafts > 0 ? (
                    <Link
                      href={`/studio/materials?status=draft&collection=${r.collection.id}`}
                      className="inline-flex min-h-11 items-center self-start text-sm text-accent underline underline-offset-4"
                    >
                      {ts('openDrafts')}
                    </Link>
                  ) : null}
                  <p className="text-sm">
                    {!r.enabled ? (
                      <span className="font-semibold text-ink-2">{ts('disabled')}</span>
                    ) : r.lastCheckedAt ? (
                      ts('lastChecked', { time: when.format(r.lastCheckedAt) })
                    ) : (
                      ts('neverChecked')
                    )}
                    {r.enabled ? (
                      <> · {ts('nextCheck', { time: when.format(r.nextCheckAt) })}</>
                    ) : null}
                  </p>
                  {r.lastError ? (
                    <p className="rounded-xl border border-danger p-3 text-sm text-danger">
                      <span className="font-semibold">{ts('level.error')}: </span>
                      {logText(r.lastError)}
                    </p>
                  ) : r.lastWarning ? (
                    <p className="rounded-xl border border-line bg-surface-2 p-3 text-sm">
                      <span className="font-semibold">{ts('level.warning')}: </span>
                      {logText(r.lastWarning)}
                    </p>
                  ) : null}
                  <a
                    href={`https://www.youtube.com/playlist?list=${encodeURIComponent(r.playlistId)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-11 items-center self-start text-sm text-accent underline underline-offset-4"
                  >
                    {ts('openYoutube')}
                    <span className="sr-only"> {ts('newTab')}</span>
                  </a>
                  <RuleActions
                    id={r.id}
                    enabled={r.enabled}
                    title={title}
                    labelledBy={headingId}
                    canShow={hidden && canPublish && !r.trashed}
                    trashed={r.trashed}
                    published={r.published}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
