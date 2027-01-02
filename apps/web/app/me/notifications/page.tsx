import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { pickText } from '@it/shared';
import { Back } from '@/components/back';
import { NotifySettings } from '@/components/notify/notify-settings';
import { currentUser } from '@/server/auth/cookies';
import { env } from '@/server/env';
import { notifyActor } from '@/server/notifications';
import { loginHere } from '@/server/page-path';
import { notifications } from '@/server/services';
import { getTextContext } from '@/server/site-config';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('notify'))('title'), robots: { index: false } };
}

/**
 * Свои уведомления (ADR 0020): письма, push в этом браузере, темы и плейлисты,
 * за которыми человек следит. Сюда ведут ссылки «Настроить или выключить» в
 * каждом письме и подсказка у кнопки «Следить».
 */
export default async function NotificationsPage() {
  const user = await currentUser();
  if (!user) redirect(await loginHere());
  const [t, tm, ctx, state] = await Promise.all([
    getTranslations('notify'),
    getTranslations('me'),
    getTextContext(),
    notifications().state(notifyActor(user)),
  ]);
  // все вошедшие роли настраивают свои уведомления; иначе — в профиль
  if (!state) redirect('/me');
  return (
    <div className="flex flex-col gap-5">
      <div className="-mb-3">
        <Back href="/me">{tm('title')}</Back>
      </div>
      <div className="flex flex-col gap-2">
        <h1 className="font-serif text-3xl font-bold">{t('title')}</h1>
        <p className="text-ink-2">{t('intro')}</p>
      </div>
      <NotifySettings
        initial={{
          email: state.email,
          news: state.news,
          lessons: state.lessons,
          reviews: state.reviews,
        }}
        emailAddress={state.emailAddress}
        devices={state.devices}
        follows={state.follows.map((f) => ({
          id: f.id,
          slug: f.slug,
          title: pickText(f.title, ctx.locale, ctx.main),
        }))}
        publicKey={env().PUSH_VAPID_PUBLIC_KEY ?? null}
      />
    </div>
  );
}
