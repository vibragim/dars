import { describe, expect, it } from 'vitest';
import { lessonHref, lessonQueryString, parseLessonQuery, queryFrom } from './lesson-filter';

const ID = '0193d6f0-1111-7000-8000-000000000001';

describe('список «Материалов» в адресе', () => {
  it('туда и обратно: урок помнит свой список', () => {
    const query = parseLessonQuery({ status: 'draft', collection: ID, q: ' намаз ', page: '3' });
    const list = lessonQueryString(query);
    const href = lessonHref(ID, list);
    const from = new URL(href, 'http://localhost').searchParams.get('from');
    expect(queryFrom(from)).toEqual(query);
    expect(lessonHref(ID, lessonQueryString({ page: 1 }))).toBe(`/studio/l/${ID}`);
  });
  it('чужое и испорченное отбрасывается', () => {
    expect(queryFrom('status=evil&collection=1&page=-5&next=https://evil.example')).toEqual({
      page: 1,
    });
    expect(queryFrom(['a'])).toEqual({ page: 1 });
    expect(queryFrom(undefined)).toEqual({ page: 1 });
  });
});
