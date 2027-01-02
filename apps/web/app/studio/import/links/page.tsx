import { redirect } from 'next/navigation';
import { z } from 'zod';

/** Аудио и видео теперь добавляют в одном месте; старые ссылки и закладки ведут туда. */
export default async function LinksImportPage({
  searchParams,
}: {
  searchParams: Promise<{ collection?: string | string[] }>;
}) {
  const id = z.uuid().safeParse((await searchParams).collection);
  redirect(`/studio/add${id.success ? `?collection=${id.data}` : ''}`);
}
