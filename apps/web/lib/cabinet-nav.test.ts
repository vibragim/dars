import { describe, expect, it } from 'vitest';
import { can, ROLES } from '@it/shared';
import { activeTab, CABINET_TABS, cabinetHome, LECTURE_PAGES, tabAllowed } from './cabinet-nav';

describe('активная вкладка', () => {
  it.each([
    ['/studio', 'today'],
    ['/studio/materials', 'materials'],
    ['/studio/l/1', 'materials'],
    ['/studio/playlists', 'materials'],
    ['/studio/playlists/new', 'add'],
    ['/studio/trash', 'materials'],
    ['/studio/new', 'add'],
    ['/studio/import', 'materials'],
    ['/studio/import/links', 'add'],
    ['/studio/settings/color', 'settings'],
    ['/studio/youtube', 'settings'],
    ['/studio/questions', 'questions'],
    ['/studio/questions/topics', 'questions'],
    ['/studio/polls', 'materials'],
    ['/studio/polls/0193d6f0-1111-7000-8000-00000000000a', 'materials'],
    ['/studio/polls/new', 'add'],
    ['/studio/tests', 'materials'],
    ['/studio/tests/new', 'add'],
    ['/studio/news', 'materials'],
    ['/studio/news/0193d6f0-1111-7000-8000-00000000000a', 'materials'],
    ['/studio/news/0193d6f0-1111-7000-8000-00000000000a/edit', 'materials'],
    ['/studio/news/new', 'add'],
  ])('%s → %s', (path, key) => expect(activeTab(CABINET_TABS, path)).toBe(key));

  it('у помощника «Материалов» нет: опросы, тесты и новости подсвечивают «Добавить»', () => {
    const own = CABINET_TABS.filter((tab) => tabAllowed(tab, (p) => can('assistant', p)));
    expect(own.map((tab) => tab.key)).toEqual(['add']);
    expect(activeTab(own, '/studio/polls')).toBe('add');
    expect(activeTab(own, '/studio/tests/0193d6f0-1111-7000-8000-00000000000a')).toBe('add');
    expect(activeTab(own, '/studio/news')).toBe('add');
    expect(activeTab(own, '/studio/news/new')).toBe('add');
  });

  it('у слушателя: главная только на «/», вложенные страницы — по разделу', () => {
    const items = [
      { key: 'home', href: '/' },
      { key: 'lectures', href: '/lectures' },
    ];
    expect(activeTab(items, '/')).toBe('home');
    expect(activeTab(items, '/lectures/videos')).toBe('lectures');
    expect(activeTab(items, '/lectures2')).toBeNull();
    expect(activeTab(items, '/me')).toBeNull();
  });

  it('ответ /q/12 подсвечивает «Вопросы», но не /questionsX и не /qa', () => {
    const items = [
      { key: 'home', href: '/' },
      { key: 'questions', href: '/questions', match: ['/q'] },
    ];
    expect(activeTab(items, '/q/12')).toBe('questions');
    expect(activeTab(items, '/questions/my')).toBe('questions');
    expect(activeTab(items, '/qa')).toBeNull();
    expect(activeTab(items, '/questionsX')).toBeNull();
  });

  it('плейлист и урок открыты из «Лекций»: вкладка остаётся выделенной', () => {
    const items = [
      { key: 'home', href: '/' },
      { key: 'lectures', href: '/lectures', match: LECTURE_PAGES },
    ];
    expect(activeTab(items, '/p/dasho-kekhat')).toBe('lectures');
    expect(activeTab(items, '/l/01-dasho')).toBe('lectures');
    expect(activeTab(items, '/')).toBe('home');
  });
});

describe('куда ведёт «Кабинет»', () => {
  it('модератору — во «Вопросы», помощнику — в «Добавить», команде — на «Сегодня»', () => {
    const home = Object.fromEntries(
      ROLES.map((role) => [role, cabinetHome((permission) => can(role, permission))]),
    );
    expect(home).toEqual({
      teacher: '/studio',
      admin: '/studio',
      editor: '/studio',
      // помощник готовит опросы и тесты (poll.create, quiz.create), материалов у него нет
      assistant: '/studio/add',
      moderator: '/studio/questions',
      listener: null,
      guest: null,
    });
  });
});
