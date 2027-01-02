/**
 * Сайт показа (DEMO_LOGIN_DOMAIN) пускает по короткому логину: admin → admin@demo.
 * На обычном сайте домена нет, и вход остаётся только по почте.
 */
export function loginEmail(value: string, demoDomain: string | null): string {
  const login = value.trim();
  return demoDomain && login && !login.includes('@') ? `${login}@${demoDomain}` : login;
}
