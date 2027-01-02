import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Link from '@/components/link';
import { LegalDocument } from '@/components/privacy/document';
import { policySections } from '@/lib/privacy';
import { env } from '@/server/env';
import { getSite, getSiteText } from '@/server/site-config';

export const dynamic = 'force-dynamic';

const TITLE = 'Политика обработки персональных данных';
export const metadata: Metadata = { title: TITLE };

/** Пока оператор не указан, документа нет: регистрация закрыта (ADR 0030). */
export default async function PrivacyPage() {
  const site = await getSite();
  const operator = site['site.operator'];
  if (!operator) notFound();
  const { name } = await getSiteText('ru');
  return (
    <LegalDocument title={TITLE} sections={policySections(operator, { name, url: env().APP_URL })}>
      <Link
        href="/privacy/consent"
        className="inline-flex min-h-11 items-center self-start text-accent underline underline-offset-4"
      >
        Текст согласия при регистрации
      </Link>
    </LegalDocument>
  );
}
