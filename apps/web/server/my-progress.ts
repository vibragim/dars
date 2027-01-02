import 'server-only';
import { currentUser } from './auth/cookies';
import type { Progress } from './progress';
import { progress } from './services';

/** Позиции вошедшего для списка уроков; null у гостя (отметки берутся с устройства). */
export async function myProgress(slugs: string[]): Promise<Map<string, Progress> | null> {
  const user = await currentUser();
  return user ? progress().forSlugs(user.userId, slugs) : null;
}

/** Сколько уроков каждого плейлиста просмотрел вошедший; null у гостя. */
export async function myDone(
  lists: ReadonlyArray<{ slug: string }>,
): Promise<Map<string, number> | null> {
  const user = await currentUser();
  return user
    ? progress().doneByCollection(
        user.userId,
        lists.map((c) => c.slug),
      )
    : null;
}
