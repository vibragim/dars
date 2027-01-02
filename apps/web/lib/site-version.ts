import { longDate } from './format';

/** Где лежат выпуски; сервер берёт их оттуда же (deploy/site.sh). */
const RELEASES = 'https://github.com/vibragim/dars/releases';

/** «202701020040-b483c02» → «2 января 2027»; номер непонятного вида — null. */
export function versionDate(version: string | null, locale: string): string | null {
  const m = /^(\d{4})(\d\d)(\d\d)\d{4}-/.exec(version ?? '');
  if (!m) return null;
  const at = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
  return Number.isNaN(at.getTime()) ? null : longDate(at, 'UTC', locale);
}

/** Страница «что нового» этой версии. */
export const releaseUrl = (version: string): string =>
  `${RELEASES}/tag/v${encodeURIComponent(version)}`;
