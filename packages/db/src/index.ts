export * from './client';
export * as schema from './schema';
export * from './site-settings';
export { DEFAULT_NAV } from './seed/defaults';
// Миграции — отдельный вход `@it/db/migrate`: он читает файлы с диска и не
// должен попадать в сборку Next.js.
export { slugify } from './seed/text';
