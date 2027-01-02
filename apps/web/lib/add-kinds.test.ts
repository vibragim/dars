import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { can, type Role } from '@it/shared';
import { describe, expect, it } from 'vitest';
import ru from '../messages/ru.json';
import { ADD_GROUPS, ADD_KINDS, addKinds } from './add-kinds';

const keys = (role: Role) => addKinds((p) => can(role, p)).map((k) => k.key);

describe('что можно добавить', () => {
  it('у каждого вида есть тексты, группа и настоящая страница', () => {
    const texts: Record<string, unknown> = ru.cabinet.add;
    for (const kind of ADD_KINDS) {
      expect(texts[kind.key], kind.key).toMatchObject({
        title: expect.any(String),
        hint: expect.any(String),
      });
      expect(ADD_GROUPS).toContain(kind.group);
      if (kind.href)
        expect(existsSync(join(import.meta.dirname, '../app', kind.href, 'page.tsx'))).toBe(true);
    }
    expect(Object.keys(ru.cabinet.add.groups)).toEqual([...ADD_GROUPS]);
  });
  it('каждому — только то, на что у него есть право', () => {
    expect(keys('teacher')).toEqual(ADD_KINDS.map((k) => k.key));
    expect(keys('admin')).toEqual(['video', 'audio', 'youtube', 'playlist', 'files']);
    expect(keys('editor')).not.toContain('questions');
    expect(keys('listener')).toEqual([]);
    expect(keys('guest')).toEqual([]);
  });
});
