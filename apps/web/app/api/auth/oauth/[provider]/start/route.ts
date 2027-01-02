import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { safeReturn } from '@/lib/return-to';
import { env } from '@/server/env';
import {
  OAUTH_COOKIE,
  OAUTH_NEXT_COOKIE,
  OAUTH_PROVIDERS,
  OAUTH_STATE_TTL_MS,
  type OAuthProvider,
} from '@/server/auth/oauth';
import { oauth } from '@/server/services';

/** GET /api/auth/oauth/vk/start?intent=login|link → редирект к провайдеру. */
export async function GET(request: Request, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  if (!(OAUTH_PROVIDERS as readonly string[]).includes(provider)) {
    return NextResponse.json({ ok: false, error: 'unknown_provider' }, { status: 404 });
  }
  const service = oauth();
  if (!service.isConfigured(provider as OAuthProvider)) {
    return NextResponse.redirect(
      new URL('/auth/login?error=provider_not_configured', env().APP_URL),
    );
  }
  const intent = new URL(request.url).searchParams.get('intent') === 'link' ? 'link' : 'login';
  const query = new URL(request.url).searchParams;
  const next = safeReturn(query.get('next'));
  const consent = query.get('consent') === '1';
  const { url, sealedState } = service.start(provider as OAuthProvider, intent, consent);
  (await cookies()).set(OAUTH_COOKIE, sealedState, {
    httpOnly: true,
    secure: env().NODE_ENV === 'production',
    sameSite: 'lax', // cookie должна прийти при возврате с сайта провайдера (top-level GET)
    path: '/api/auth/oauth',
    maxAge: OAUTH_STATE_TTL_MS / 1000,
  });
  if (next) {
    (await cookies()).set(OAUTH_NEXT_COOKIE, next, {
      httpOnly: true,
      secure: env().NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/auth/oauth',
      maxAge: OAUTH_STATE_TTL_MS / 1000,
    });
  } else (await cookies()).delete({ name: OAUTH_NEXT_COOKIE, path: '/api/auth/oauth' });
  return NextResponse.redirect(url);
}
