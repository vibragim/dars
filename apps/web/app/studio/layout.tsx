import type { ReactNode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { getMessages } from 'next-intl/server';
import { CoverCourier } from '@/components/cabinet/cover-courier';
import { SessionEnded } from '@/components/cabinet/session-ended';
import { CABINET_LOCALE } from '@/i18n/messages';
import { isAllowed } from '@/server/auth/authorize';
import { currentUser } from '@/server/auth/cookies';

/** Тексты кабинета уходят в браузер только здесь: слушателям они не нужны. */
export default async function StudioLayout({ children }: { children: ReactNode }) {
  const user = await currentUser().catch(() => null);
  return (
    <NextIntlClientProvider locale={CABINET_LOCALE} messages={await getMessages()}>
      <SessionEnded />
      {user && isAllowed(user, 'content.edit') ? <CoverCourier /> : null}
      {children}
    </NextIntlClientProvider>
  );
}
