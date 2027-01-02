import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dropAllKeys, dropKey, newKey, requestKey } from './request-key';

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('ключ формы', () => {
  const map = new Map<string, string>();
  const store = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
  beforeEach(() => map.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('каждый новый ключ — другой UUID v4', () => {
    const keys = new Set(Array.from({ length: 50 }, newKey));
    expect(keys.size).toBe(50);
    for (const key of keys) expect(key).toMatch(V4);
  });

  it('у одной формы ключ тот же, пока его не забыли; у другой — свой', () => {
    const key = requestKey('poll:new', store);
    expect(requestKey('poll:new', store)).toBe(key);
    expect(requestKey('quiz:new', store)).not.toBe(key);
    dropKey('poll:new', store);
    expect(requestKey('poll:new', store)).not.toBe(key);
  });

  it('испорченная запись заменяется новым ключом', () => {
    store.setItem('it:key:poll:new', 'oops');
    expect(requestKey('poll:new', store)).toMatch(V4);
  });

  it('после выхода из аккаунта ключей не остаётся, черновики не тронуты', () => {
    const session = {
      'it:key:poll:new': 'a',
      'it:key:question:new': 'b',
      'it:draft:poll:new': '{}',
    };
    Object.defineProperty(session, 'removeItem', {
      value: (name: string) => Reflect.deleteProperty(session, name),
    });
    vi.stubGlobal('window', { sessionStorage: session });
    dropAllKeys();
    expect(Object.keys(session)).toEqual(['it:draft:poll:new']);
    vi.stubGlobal('window', {});
    expect(dropAllKeys).not.toThrow();
  });
});
