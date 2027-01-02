import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { homeAfterLogin } from '@/lib/after-login';
import { deviceLabel } from '@/lib/device-label';
import { safeReturn } from '@/lib/return-to';
import { currentUser, readSessionToken, setSessionCookie } from '@/server/auth/cookies';
import {
  OAUTH_COOKIE,
  OAUTH_NEXT_COOKIE,
  OAUTH_PROVIDERS,
  OAuthError,
  type OAuthProvider,
} from '@/server/auth/oauth';
import { deleteSession, validateSession } from '@/server/auth/session';
import { hmac } from '@/server/crypto';
import { env } from '@/server/env';
import { clientIp } from '@/server/http';
import { networkOf } from '@/server/network';
import { getLocale } from '@/server/prefs';
import { db, oauth } from '@/server/services';

export async function GET(request: Request, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  const appUrl = env().APP_URL;
  const fail = (code: string) =>
    NextResponse.redirect(new URL(`/auth/login?error=${encodeURIComponent(code)}`, appUrl));
  if (!(OAUTH_PROVIDERS as readonly string[]).includes(provider)) return fail('unknown_provider');

  const jar = await cookies();
  const sealedState = jar.get(OAUTH_COOKIE)?.value;
  const next = safeReturn(jar.get(OAUTH_NEXT_COOKIE)?.value);
  jar.delete({ name: OAUTH_COOKIE, path: '/api/auth/oauth' });
  jar.delete({ name: OAUTH_NEXT_COOKIE, path: '/api/auth/oauth' });
  const query = new URL(request.url).searchParams;
  const user = await currentUser();

  try {
    const result = await oauth().finish({
      provider: provider as OAuthProvider,
      sealedState,
      query: {
        code: query.get('code'),
        state: query.get('state'),
        device_id: query.get('device_id'),
        error: query.get('error'),
      },
      locale: await getLocale(),
      currentUserId: user?.userId ?? null,
      device: deviceLabel(request.headers.get('user-agent')),
      ipHash: hmac(env().AUTH_SECRET, `ip:${networkOf(clientIp(request))}`),
    });
    if (result.kind === 'linked')
      return NextResponse.redirect(new URL('/me?linked=' + provider, appUrl));
    const previous = await readSessionToken();
    if (previous) await deleteSession(db(), previous);
    await setSessionCookie(result.token);
    if (next) return NextResponse.redirect(new URL(next, appUrl));
    // команде без кода приложения — туда, где его вводят, как и после входа по паролю
    const signedIn = await validateSession(db(), result.token, new Date());
    const home = homeAfterLogin(signedIn?.role);
    const to = home !== '/' && !signedIn?.mfaSatisfied ? '/me' : home;
    return NextResponse.redirect(new URL(to, appUrl));
  } catch (error) {
    // такого аккаунта ещё нет: создают его на странице регистрации, где берут согласие
    if (error instanceof OAuthError && error.code === 'consent_required') {
      const to = new URL('/auth/register?error=consent_required', appUrl);
      if (next) to.searchParams.set('next', next);
      return NextResponse.redirect(to);
    }
    if (error instanceof OAuthError) return fail(error.code);
    console.error('oauth callback failed', { provider, name: (error as Error)?.name });
    return fail('oauth_failed');
  }
}
