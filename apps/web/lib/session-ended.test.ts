import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noteStudioResponse, onStudioSession } from './session-ended';

describe('сеанс кончился, пока кабинет открыт', () => {
  beforeEach(() => vi.stubGlobal('window', new EventTarget()));
  afterEach(() => vi.unstubAllGlobals());

  it('401 кабинета — вход предложить, следующий удачный ответ — убрать; остальное не в счёт', () => {
    const seen: boolean[] = [];
    const stop = onStudioSession((ended) => seen.push(ended));
    noteStudioResponse('/api/polls/1', 401); // не кабинет
    noteStudioResponse('/api/studio/site', 409); // отказ по делу, сеанс есть
    noteStudioResponse('/api/studio/site', 401);
    noteStudioResponse('/api/studio/site', 200);
    stop();
    noteStudioResponse('/api/studio/site', 401);
    expect(seen).toEqual([true, false]);
  });

  it('без окна браузера не падает', () => {
    vi.stubGlobal('window', undefined);
    expect(() => noteStudioResponse('/api/studio/site', 401)).not.toThrow();
  });
});
