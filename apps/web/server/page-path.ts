import 'server-only';
import { headers } from 'next/headers';
import { loginHref } from '@/lib/return-to';

/** Адрес входа, с которого человек вернётся на эту же страницу. */
export async function loginHere(): Promise<string> {
  return loginHref((await headers()).get('x-page-path'));
}
