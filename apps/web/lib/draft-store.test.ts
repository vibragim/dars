import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dropDraft, readDraft, tabStorage, writeDraft } from './draft-store';

const map = new Map<string, string>();
const store = {
  getItem: (k: string) => map.get(k) ?? null,
  setItem: (k: string, v: string) => void map.set(k, v),
  removeItem: (k: string) => void map.delete(k),
};
const saved = { title: 'Урок', description: '' };

describe('черновик формы', () => {
  beforeEach(() => map.clear());

  it('возвращает несохранённый текст вместе с тем, с чего начинали', () => {
    writeDraft(store, 'l1', { value: { ...saved, description: 'Набрал' }, base: saved });
    expect(readDraft(store, 'l1', saved)).toEqual({
      value: { title: 'Урок', description: 'Набрал' },
      base: saved,
    });
    expect(readDraft(store, 'l2', saved)).toBeNull();
  });

  it('пока человека не было, урок изменили: base остаётся прежним и конфликт виден', () => {
    writeDraft(store, 'l1', { value: { ...saved, title: 'Моё' }, base: saved });
    expect(readDraft(store, 'l1', { title: 'Чужое', description: '' })?.base.title).toBe('Урок');
  });

  it('не хранит то, что совпало с сохранённым', () => {
    writeDraft(store, 'l1', { value: { ...saved, title: 'Моё' }, base: saved });
    expect(readDraft(store, 'l1', { ...saved, title: 'Моё' })).toBeNull();
    writeDraft(store, 'l1', { value: saved, base: saved });
    expect(map.size).toBe(0);
  });

  it('испорченную запись и закрытое хранилище переживает', () => {
    map.set('it:draft:l1', '{oops');
    expect(readDraft(store, 'l1', saved)).toBeNull();
    map.set('it:draft:l1', JSON.stringify({ value: { title: 5 }, base: saved }));
    expect(readDraft(store, 'l1', saved)).toBeNull();
    const closed = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    expect(readDraft(closed, 'l1', saved)).toBeNull();
    expect(() => writeDraft(closed, 'l1', { value: saved, base: saved })).not.toThrow();
    expect(() => dropDraft(closed, 'l1')).not.toThrow();
  });
});

describe('хранилище вкладки', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('браузер запретил хранилище (само обращение к нему бросает) — форма работает без черновика', () => {
    vi.stubGlobal('window', {
      get sessionStorage(): Storage {
        throw new Error('SecurityError');
      },
    });
    expect(readDraft(tabStorage, 'l1', saved)).toBeNull();
    expect(() =>
      writeDraft(tabStorage, 'l1', { value: { ...saved, title: 'Моё' }, base: saved }),
    ).not.toThrow();
    expect(() => dropDraft(tabStorage, 'l1')).not.toThrow();
  });

  it('на сервере окна нет — тоже без ошибок', () => {
    vi.stubGlobal('window', undefined);
    expect(tabStorage.getItem('it:draft:l1')).toBeNull();
    expect(() => tabStorage.setItem('it:draft:l1', '{}')).not.toThrow();
  });

  it('обычный браузер — пишет и читает из sessionStorage', () => {
    vi.stubGlobal('window', { sessionStorage: store });
    writeDraft(tabStorage, 'l1', { value: { ...saved, title: 'Моё' }, base: saved });
    expect(readDraft(tabStorage, 'l1', saved)?.value.title).toBe('Моё');
    dropDraft(tabStorage, 'l1');
    expect(map.size).toBe(0);
  });
});
