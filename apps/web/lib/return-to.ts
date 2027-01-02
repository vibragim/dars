/**
 * Куда вернуть человека после входа. Принимаем только адрес своего сайта:
 * иначе ссылка «войдите» с чужим адресом увела бы на поддельную страницу.
 */
const ORIGIN = 'https://site.invalid';

export function safeReturn(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 500) return null;
  // «//host», «/\host» и управляющие знаки браузер понимает как другой сайт
  if (!/^\/(?![/\\])/.test(value) || /[\\\u0000-\u001f\u007f]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value, ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== ORIGIN) return null;
  // вход, обработчики и файлы — не страницы, на которые возвращаются
  if (/^\/(auth|api|media)(\/|$)/.test(url.pathname)) return null;
  // «/.//host» после разбора становится «//host»: проверяем и то, что получилось
  if (url.pathname.startsWith('//')) return null;
  return url.pathname + url.search + url.hash;
}

const withReturn = (page: string) => (from: string | null | undefined) => {
  const next = safeReturn(from);
  return next && next !== '/' ? `${page}?next=${encodeURIComponent(next)}` : page;
};

export const loginHref = withReturn('/auth/login');
export const registerHref = withReturn('/auth/register');
export const forgotHref = withReturn('/auth/forgot');
