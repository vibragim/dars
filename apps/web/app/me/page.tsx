import type { Metadata } from 'next';
import Link from '@/components/link';
import { getTranslations } from 'next-intl/server';
import { directionOf, LOCALE_NAMES } from '@it/shared';
import { savePreferences } from '@/app/actions';
import { Row } from '@/components/cabinet/parts';
import { Icon } from '@/components/icons';
import {
  LogoutButton,
  MfaSetup,
  MfaVerify,
  RenewCodes,
  TelegramLink,
  TrustedDevices,
} from '@/components/me/actions';
import { formatLocale } from '@/i18n/messages';
import { longDate } from '@/lib/format';
import { cabinetHome } from '@/lib/cabinet-nav';
import { safeReturn } from '@/lib/return-to';
import { isAllowed } from '@/server/auth/authorize';
import { currentUser } from '@/server/auth/cookies';
import { getLocale, getTheme } from '@/server/prefs';
import { getProfile } from '@/server/profile';
import { attempt } from '@/server/attempt';
import { quizActor } from '@/server/quizzes';
import {
  oauthProviders,
  questions,
  quizzes,
  telegramLink,
  trustedDevices,
} from '@/server/services';
import { getSite } from '@/server/site-config';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('me'))('title'), robots: { index: false } };
}

/** Что делают в кабинете: у модератора там только «Вопросы», у помощника — «Добавить». */
const STUDIO_HINT: Record<string, 'studioHintQuestions' | 'studioHintAdd'> = {
  '/studio/questions': 'studioHintQuestions',
  '/studio/add': 'studioHintAdd',
};

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-4 rounded-3xl border border-line bg-surface p-5">
      <h2 className="font-serif text-xl font-bold">{title}</h2>
      {children}
    </section>
  );
}

export default async function MePage({
  searchParams,
}: {
  searchParams: Promise<{ linked?: string; next?: string | string[] }>;
}) {
  const [t, user, locale, theme, site, { linked, next: from }] = await Promise.all([
    getTranslations('me'),
    currentUser(),
    getLocale(),
    getTheme(),
    getSite(),
    searchParams,
  ]);
  // первая вкладка кабинета, которая есть у человека: модератору — «Вопросы»
  const cabinet = cabinetHome((permission) => isAllowed(user, permission));
  // после кода приложения команда сразу попадает в свой кабинет
  const next = safeReturn(from) ?? cabinet;
  const languages = site['site.locales'].enabled;
  const configured = oauthProviders();
  const profile = user ? await getProfile(user) : null;
  const devices =
    user && profile?.isStaff && user.mfaSatisfied ? await trustedDevices().list(user.userId) : [];
  // «Мои тесты»: строка — если тесты на сайте включены; рядом — сколько пора повторить
  const tests = user
    ? await attempt(
        'me: tests',
        async () =>
          (await quizzes().moduleOn())
            ? (await quizzes().mine(quizActor(user))).filter((q) => q.mine.due).length
            : null,
        null,
      )
    : { value: null, failed: false };
  // «Мои вопросы» — если раздел вопросов на сайте включён
  const asks = user
    ? await attempt('me: questions', async () => (await questions().intake()).module, false)
    : { value: false, failed: false };
  const [tq, tn, tqs] = await Promise.all([
    getTranslations('quizzes'),
    getTranslations('notify'),
    getTranslations('questions'),
  ]);
  const date = (at: Date) => longDate(at, site['site.time_zone'], formatLocale(locale));
  // Пустую карточку не показываем: на сайте могут быть подключены не все способы.
  const hasConnections =
    configured.length > 0 ||
    Boolean(telegramLink()) ||
    profile?.telegramLinked ||
    profile?.providers.some((p) => p !== 'email');
  const smallLink = 'inline-flex min-h-11 items-center text-accent underline underline-offset-4';
  const linkCls =
    'flex min-h-12 items-center rounded-2xl border border-line bg-surface px-5 py-2.5 font-semibold';

  return (
    <div className="flex flex-col gap-5">
      <h1 className="font-serif text-3xl font-bold">{t('title')}</h1>

      {!profile ? (
        <Card title={t('guest')}>
          <Link
            href="/auth/login"
            className="inline-flex min-h-12 items-center justify-center rounded-2xl bg-accent px-5 py-2.5 text-center font-semibold text-on-accent"
          >
            {t('login')}
          </Link>
        </Card>
      ) : (
        <>
          {linked === 'vk' || linked === 'yandex' ? (
            <p role="status" className="rounded-xl border border-success p-4 text-success">
              {t('linkedOk')}
            </p>
          ) : null}
          {cabinet ? (
            <div className="flex flex-col gap-3">
              <Row
                href={cabinet}
                icon="home"
                title={t('studio')}
                hint={t(STUDIO_HINT[cabinet] ?? 'studioHint')}
              />
              {isAllowed(user, 'site.configure') ? (
                <Row
                  href="/studio/settings"
                  icon="settings"
                  title={t('siteSettings')}
                  hint={t('siteSettingsHint')}
                />
              ) : null}
            </div>
          ) : null}
          <Card title={t('signedIn')}>
            {/* крупный шрифт: подпись и значение переносятся, а не вылезают за край */}
            <dl className="flex flex-col gap-2">
              {profile.email ? (
                <div className="flex flex-wrap gap-x-4">
                  <dt className="text-ink-2">{t('emailLabel')}</dt>
                  <dd className="min-w-0 wrap-anywhere" dir="ltr">
                    {profile.email}
                  </dd>
                </div>
              ) : null}
              {profile.isStaff ? (
                <div className="flex flex-wrap gap-x-4">
                  <dt className="text-ink-2">{t('roleLabel')}</dt>
                  <dd className="min-w-0 wrap-anywhere">{t(`roles.${profile.role}`)}</dd>
                </div>
              ) : null}
            </dl>
            <LogoutButton />
          </Card>

          {profile.isStaff ? (
            <Card title={t('security')}>
              {!profile.mfaEnabled ? (
                <MfaSetup next={next} />
              ) : profile.mfaSatisfied ? (
                <>
                  <p>{t('mfaEnabled')}</p>
                  <RenewCodes />
                  <TrustedDevices
                    devices={devices.map((d) => ({
                      label: d.label,
                      used: date(d.lastUsedAt),
                    }))}
                  />
                </>
              ) : (
                <MfaVerify next={next} />
              )}
            </Card>
          ) : null}

          {!profile.isStaff || profile.mfaSatisfied ? (
            <Link
              href="/me/access"
              className="flex min-h-14 items-center justify-between gap-3 rounded-3xl border border-line bg-surface px-5 py-2 font-semibold"
            >
              <span className="flex min-w-0 flex-col wrap-anywhere">
                {t('access.title')}
                <span className="text-sm font-normal text-ink-2">{t('access.hint')}</span>
              </span>
              <Icon name="chevronEnd" className="shrink-0 text-ink-2 rtl:-scale-x-100" />
            </Link>
          ) : null}

          <Link
            href="/me/moments"
            className="flex min-h-14 items-center justify-between gap-3 rounded-3xl border border-line bg-surface px-5 py-2 font-semibold"
          >
            {t('moments')}
            <Icon name="chevronEnd" className="shrink-0 text-ink-2 rtl:-scale-x-100" />
          </Link>
          {/* помощник: остального кабинета у него нет, а статистику смотреть можно */}
          {isAllowed(user, 'analytics.view') && !isAllowed(user, 'content.edit') ? (
            <Link
              href="/studio/stats"
              className="flex min-h-14 items-center justify-between gap-3 rounded-3xl border border-line bg-surface px-5 py-2 font-semibold"
            >
              {(await getTranslations('cabinet.stats'))('title')}
              <Icon name="chevronEnd" className="shrink-0 text-ink-2 rtl:-scale-x-100" />
            </Link>
          ) : null}

          {asks.value ? (
            <Link
              href="/questions/my"
              className="flex min-h-14 items-center justify-between gap-3 rounded-3xl border border-line bg-surface px-5 py-2 font-semibold"
            >
              {tqs('my.title')}
              <Icon name="chevronEnd" className="shrink-0 text-ink-2 rtl:-scale-x-100" />
            </Link>
          ) : null}

          {tests.value !== null ? (
            <Link
              href="/me/tests"
              className="flex min-h-14 items-center justify-between gap-3 rounded-3xl border border-line bg-surface px-5 py-2 font-semibold"
            >
              <span className="flex min-w-0 flex-col wrap-anywhere">
                {tq('mine.title')}
                {tests.value > 0 ? (
                  <span className="text-sm font-normal text-accent">
                    {tq('mine.due', { count: tests.value })}
                  </span>
                ) : null}
              </span>
              <Icon name="chevronEnd" className="shrink-0 text-ink-2 rtl:-scale-x-100" />
            </Link>
          ) : null}

          <Link
            href="/me/notifications"
            className="flex min-h-14 items-center justify-between gap-3 rounded-3xl border border-line bg-surface px-5 py-2 font-semibold"
          >
            <span className="flex min-w-0 flex-col wrap-anywhere">
              {tn('title')}
              <span className="text-sm font-normal text-ink-2">{tn('rowHint')}</span>
            </span>
            <Icon name="chevronEnd" className="shrink-0 text-ink-2 rtl:-scale-x-100" />
          </Link>

          {hasConnections ? (
            <Card title={t('connections')}>
              {(['vk', 'yandex'] as const).map((provider) =>
                profile.providers.includes(provider) ? (
                  <p key={provider} className="flex min-h-12 items-center gap-2">
                    {provider === 'vk' ? 'VK ID' : 'Яндекс ID'} — {t('linked')}
                  </p>
                ) : !configured.includes(provider) ? null : (
                  <a
                    key={provider}
                    href={`/api/auth/oauth/${provider}/start?intent=link`}
                    className={linkCls}
                  >
                    {provider === 'vk' ? t('linkVk') : t('linkYandex')}
                  </a>
                ),
              )}
              {profile.telegramLinked ? (
                <p className="min-h-12">Telegram — {t('linked')}</p>
              ) : telegramLink() ? (
                <TelegramLink />
              ) : null}
            </Card>
          ) : null}
        </>
      )}

      {site['site.operator'] || (profile && !profile.isStaff) ? (
        <div className="order-last flex flex-wrap gap-x-6">
          {site['site.operator'] ? (
            <Link href="/privacy" className={smallLink}>
              {t('privacy')}
            </Link>
          ) : null}
          {profile && !profile.isStaff ? (
            <Link href="/me/delete" className={smallLink}>
              {t('delete.title')}
            </Link>
          ) : null}
        </div>
      ) : null}

      <Card title={`${t('language')} · ${t('theme')}`}>
        {/* Обычная форма: работает и без JavaScript. */}
        <form action={savePreferences} className="flex flex-col gap-4">
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 font-semibold">{t('language')}</legend>
            {languages.map((code) => (
              <label
                key={code}
                className="flex min-h-12 items-center gap-3 rounded-xl border border-line px-4"
              >
                <input
                  type="radio"
                  name="locale"
                  value={code}
                  defaultChecked={code === locale}
                  className="size-5 accent-(--accent)"
                />
                <span lang={code} dir={directionOf(code)}>
                  {LOCALE_NAMES[code]}
                </span>
              </label>
            ))}
          </fieldset>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 font-semibold">{t('theme')}</legend>
            {(['system', 'light', 'dark'] as const).map((value) => (
              <label
                key={value}
                className="flex min-h-12 items-center gap-3 rounded-xl border border-line px-4"
              >
                <input
                  type="radio"
                  name="theme"
                  value={value}
                  defaultChecked={value === theme}
                  className="size-5 accent-(--accent)"
                />
                <span>
                  {t(
                    value === 'system'
                      ? 'themeSystem'
                      : value === 'light'
                        ? 'themeLight'
                        : 'themeDark',
                  )}
                </span>
              </label>
            ))}
          </fieldset>
          <button
            type="submit"
            className="min-h-12 rounded-2xl bg-accent px-5 py-2.5 font-semibold text-on-accent"
          >
            {t('save')}
          </button>
        </form>
      </Card>
    </div>
  );
}
