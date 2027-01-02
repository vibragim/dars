/** Сообщить сайту «урок начали» или «дослушали» — без имени и без отметок на устройстве. */
export function countListen(slug: string, event: 'start' | 'finish'): void {
  void fetch('/api/stats', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ slug, event }),
    credentials: 'same-origin',
    keepalive: true, // дослушали и закрыли вкладку — запрос всё равно уйдёт
  }).catch(() => undefined); // счётчик не важнее урока
}
