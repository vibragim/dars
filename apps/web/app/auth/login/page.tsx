import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { LoginForm } from '@/components/auth/login-form';
import { safeReturn } from '@/lib/return-to';
import { formCaptcha } from '@/server/auth/captcha';
import { currentUser } from '@/server/auth/cookies';
import { env } from '@/server/env';
import { oauthProviders } from '@/server/services';
import { signInWhy } from '@/server/sign-in-why';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('auth'))('loginTitle') };
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string | string[] }>;
}) {
  const { error, next: from } = await searchParams;
  const next = safeReturn(from);
  if (await currentUser()) redirect(next ?? '/me');
  return (
    <LoginForm
      initialError={typeof error === 'string' && /^[a-z_]{1,40}$/.test(error) ? error : null}
      next={next}
      providers={oauthProviders()}
      captcha={formCaptcha(env())}
      demoDomain={env().DEMO_LOGIN_DOMAIN ?? null}
      why={await signInWhy()}
    />
  );
}
