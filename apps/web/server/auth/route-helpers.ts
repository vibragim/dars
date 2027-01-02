import 'server-only';
import { after } from 'next/server';
import { deviceLabel } from '@/lib/device-label';
import { env } from '../env';
import { clientIp, error, isSameOrigin } from '../http';
import { emailAuth } from '../services';
import { markKnownDevice } from './cookies';
import type { ClientInfo } from './email-auth';

/** Общая проверка для POST /api/auth/*: только с нашего сайта. */
export function rejectCrossSite(request: Request): Response | null {
  return isSameOrigin(request, env().APP_URL) ? null : error(403, 'forbidden_origin');
}

export const clientInfo = (request: Request): Required<ClientInfo> => ({
  ip: clientIp(request),
  device: deviceLabel(request.headers.get('user-agent')),
});

/**
 * Запомнить устройство. notify — написать владельцу, если он здесь ещё не входил:
 * так он узнает о чужом входе. Письмо уходит после ответа и вход не задерживает.
 * На сайте показа входы общие, писать там некому.
 */
export async function rememberDevice(
  request: Request,
  userId: string,
  { notify }: { notify: boolean },
): Promise<void> {
  const tag = await emailAuth().deviceTag(userId);
  if (!tag) return;
  const known = await markKnownDevice(tag);
  if (known || !notify || env().DEMO_LOGIN_DOMAIN) return;
  const { device } = clientInfo(request);
  after(() => emailAuth().notifyNewDevice(userId, device));
}
