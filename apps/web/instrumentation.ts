/** Ошибка в .env видна при запуске сервера, а не на первой странице посетителя. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { env } = await import('./server/env');
  env();
}
