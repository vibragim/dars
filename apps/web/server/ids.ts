/**
 * id из адреса или формы. Не uuid — такой записи нет: без этой проверки база
 * ответила бы ошибкой синтаксиса, и страница показала бы сбой вместо «не найдено».
 */
export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

/**
 * id в одном виде — строчными буквами; не uuid — null. База сравнивает uuid без
 * учёта регистра, а всё, что строится из id в коде (метка голосующего, ключи
 * словарей), — с учётом: без этого «A1…» и «a1…» стали бы разными опросами.
 */
export const uuidOf = (value: unknown): string | null =>
  isUuid(value) ? value.toLowerCase() : null;
