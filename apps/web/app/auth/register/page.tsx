import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { AuthCard } from '@/components/auth/ui';
import { RegisterForm } from '@/components/auth/register-form';
import { safeReturn } from '@/lib/return-to';
import { formCaptcha } from '@/server/auth/captcha';
import { currentUser, readSignup } from '@/server/auth/cookies';
import { env } from '@/server/env';
import { oauthProviders, operator } from '@/server/services';
import { signInWhy } from '@/server/sign-in-why';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('auth'))('registerTitle') };
}

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[]; error?: string | string[] }>;
}) {
  const { next: from, error } = await searchParams;
  const next = safeReturn(from);
  if (await currentUser()) redirect(next ?? '/me');
  // пока не указано, кто отвечает за данные слушателей, брать их нельзя (ADR 0030)
  if (!(await operator().get())) {
    const t = await getTranslations('auth');
    return (
      <AuthCard title={t('registerTitle')}>
        <p>{t('errors.registration_closed')}</p>
      </AuthCard>
    );
  }
  // страницу могли выгрузить, пока человек читал почту: возвращаем его к вводу кода
  const started = error ? null : await readSignup();
  return (
    <RegisterForm
      started={started ? { email: started.email, next: started.next } : null}
      captcha={formCaptcha(env())}
      next={next}
      providers={oauthProviders()}
      why={await signInWhy()}
      initialError={error === 'consent_required' ? error : null}
    />
  );
}
