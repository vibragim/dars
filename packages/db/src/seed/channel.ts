import { readFile } from 'node:fs/promises';
import { telegramPost } from '@it/shared';
import { z } from 'zod';

/** Материалы канала, собранные заранее: profiles/<имя>/channel.json. */
const ChannelSchema = z
  .object({
    source: z.string().url(),
    collected: z.string(),
    playlists: z.array(
      z.object({
        id: z.string().min(1),
        title: z.string().min(1),
        count: z.number().int().nonnegative(),
        videos: z.array(
          z.object({
            id: z.string().regex(/^[A-Za-z0-9_-]{11}$/),
            title: z.string().min(1),
            duration: z.string().optional(),
            short: z.boolean().optional(),
          }),
        ),
      }),
    ),
    // [videoId, title, duration, age]
    videos: z.array(z.tuple([z.string(), z.string(), z.string(), z.string()]).rest(z.string())),
    // [videoId, title, views]
    shorts: z.array(z.tuple([z.string(), z.string()]).rest(z.string())),
    // Аудиосерии канала Telegram (ADR 0016): посты с аудио по номерам серий.
    telegram_audio: z
      .object({
        index_post: z.string().url(),
        series: z.array(
          z.object({
            title: z.string().min(1),
            /** Первый пост серии: по нему узнаём серию и имя канала. */
            start: z.string().refine((link) => telegramPost(link) !== null, 'not a Telegram post'),
            /** Плейлист YouTube с той же серией, если есть. */
            playlist: z.string().min(1).optional(),
            posts: z
              .array(
                z.object({
                  post: z.number().int().positive().max(2_147_483_647),
                  /** Номер в серии. */
                  n: z.number().int().positive(),
                  title: z.string().min(1).max(300),
                  date: z.iso.datetime({ offset: true }),
                  /** Ролик YouTube с той же лекцией: аудио станет его вкладкой «Аудио». */
                  video: z
                    .string()
                    .regex(/^[A-Za-z0-9_-]{11}$/)
                    .optional(),
                }),
              )
              .default([]),
          }),
        ),
      })
      // Сид переносит серию один раз и ищет урок по посту и ролику: повтор в данных
      // дал бы два урока одной лекции или одно аудио у двух лекций.
      .superRefine((audio, ctx) => {
        const issue = (path: (string | number)[], message: string) =>
          ctx.addIssue({ code: 'custom', path: ['series', ...path], message });
        const starts = new Set<string>();
        const posts = new Set<number>();
        const videos = new Set<string>();
        // номера постов и серий сид сверяет внутри одного канала
        const channel = telegramPost(audio.series[0]?.start ?? '')?.channel;
        for (const [i, series] of audio.series.entries()) {
          const start = telegramPost(series.start);
          if (start && start.channel !== channel) {
            issue([i, 'start'], 'серия из другого канала: сид переносит аудио одного канала');
          }
          if (start && starts.has(start.url)) issue([i, 'start'], 'повтор серии');
          if (start) starts.add(start.url);
          const first = series.posts[0];
          if (start && first && first.post !== start.post) {
            issue([i, 'start'], 'начало серии — не её первый пост');
          }
          const numbers = new Set<number>();
          for (const [j, post] of series.posts.entries()) {
            if (posts.has(post.post)) issue([i, 'posts', j, 'post'], 'повтор поста');
            posts.add(post.post);
            if (numbers.has(post.n)) issue([i, 'posts', j, 'n'], 'повтор номера в серии');
            numbers.add(post.n);
            if (post.video && videos.has(post.video)) {
              issue([i, 'posts', j, 'video'], 'повтор ролика: у видео одно аудио');
            }
            if (post.video) videos.add(post.video);
          }
        }
      }),
  })
  // Пара аудио — урок сайта: ролик из плейлиста или из «Видео», не Shorts, как их
  // разложит сид. Опечатка в id иначе молча потеряла бы аудио, а серия считалась
  // бы перенесённой.
  .superRefine((channel, ctx) => {
    const { lessonIds } = videoKinds(channel);
    for (const [i, series] of channel.telegram_audio.series.entries()) {
      for (const [j, post] of series.posts.entries()) {
        if (post.video && !lessonIds.has(post.video)) {
          ctx.addIssue({
            code: 'custom',
            path: ['telegram_audio', 'series', i, 'posts', j, 'video'],
            message: 'ролик пары не найден среди уроков канала (плейлисты и «Видео», не Shorts)',
          });
        }
      }
    }
  });

export type ChannelData = z.infer<typeof ChannelSchema>;

/**
 * Какие ролики канала сид делает уроками, а какие — Shorts. Короткий ролик —
 * с пометкой в плейлисте или из раздела Shorts; он может лежать и в плейлисте,
 * но остаётся коротким. «Видео» — уроки вне плейлистов. Одно правило для сида
 * и для проверки пар аудио (ADR 0016).
 */
export function videoKinds(channel: Pick<ChannelData, 'playlists' | 'videos' | 'shorts'>): {
  shortIds: ReadonlySet<string>;
  lessonIds: ReadonlySet<string>;
} {
  const shortIds = new Set<string>([
    ...channel.shorts.map(([id]) => id),
    ...channel.playlists.flatMap((p) => p.videos.filter((v) => v.short).map((v) => v.id)),
  ]);
  const inPlaylists = new Set(channel.playlists.flatMap((p) => p.videos.map((v) => v.id)));
  const lessonIds = new Set<string>([
    ...[...inPlaylists].filter((id) => !shortIds.has(id)),
    ...channel.videos.map(([id]) => id).filter((id) => !inPlaylists.has(id)),
  ]);
  return { shortIds, lessonIds };
}

/** Проверка данных канала: схема и правила аудиосерий. */
export function parseChannel(data: unknown): ChannelData {
  return ChannelSchema.parse(data);
}

export async function loadChannel(path: string): Promise<ChannelData> {
  return parseChannel(JSON.parse(await readFile(path, 'utf8')));
}
