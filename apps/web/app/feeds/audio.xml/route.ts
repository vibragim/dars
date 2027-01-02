import { podcastResponse } from '@/server/podcast-feed';

/** Все свои аудиоуроки сайта — одна лента подкаста. */
export function GET(): Promise<Response> {
  return podcastResponse();
}
