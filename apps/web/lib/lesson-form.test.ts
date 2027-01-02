import { describe, expect, it } from 'vitest';
import { accessOf, adoptFresh, playlistChanges, sameForm, type LessonForm } from './lesson-form';

const form = (over: Partial<LessonForm> = {}): LessonForm => ({
  title: 'Урок',
  description: '',
  playlists: ['a'],
  access: 'draft',
  ...over,
});

describe('форма урока', () => {
  it('нетронутое обновляется, изменённое остаётся со своей основой', () => {
    const r = adoptFresh(
      form({ title: 'Моё название' }),
      form(),
      form({ title: 'Чужое', description: 'Новое описание', access: 'published' }),
    );
    expect(r.value).toEqual(
      form({ title: 'Моё название', description: 'Новое описание', access: 'published' }),
    );
    // основа названия прежняя: сервер увидит, что его изменил и другой человек
    expect(r.base.title).toBe('Урок');
    expect(r.base.description).toBe('Новое описание');
  });
  it('плейлисты: только разница', () => {
    expect(playlistChanges(['a', 'b'], ['b', 'c'])).toEqual({ add: ['c'], remove: ['a'] });
  });
  it('сравнение и состояния', () => {
    expect(sameForm(form(), form())).toBe(true);
    expect(sameForm(form(), form({ playlists: [] }))).toBe(false);
    expect(['published', 'archived', 'review', 'scheduled', 'draft'].map(accessOf)).toEqual([
      'published',
      'archived',
      'draft',
      'draft',
      'draft',
    ]);
  });
});
