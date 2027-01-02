/**
 * Часть страницы может не загрузиться, и остальное всё равно надо показать. Но
 * сбой — это не «пусто»: он идёт в журнал, а страница узнаёт о нём по failed.
 */
export async function attempt<T>(
  what: string,
  load: () => Promise<T>,
  fallback: T,
): Promise<{ value: T; failed: boolean }> {
  try {
    return { value: await load(), failed: false };
  } catch (error) {
    console.error(`${what}: not loaded`, (error as Error).name);
    return { value: fallback, failed: true };
  }
}
