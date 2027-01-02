import { pgCode } from './pg-error';

/**
 * Сбой базы без текста запроса и его параметров. drizzle кладёт их в текст
 * ошибки, а Next печатает ошибку в журнал сервера: там оказались бы, например,
 * метка голосующего рядом с его запросом. Остаются сервис, метод и код
 * PostgreSQL. Исходная ошибка не сохраняется даже в cause.
 */
export class ServiceFailure extends Error {
  override readonly name = 'ServiceFailure';
  constructor(
    readonly service: string,
    readonly operation: string,
    readonly code: string | undefined,
  ) {
    super(`${service}.${operation} failed${code ? ` (${code})` : ''}`);
  }
}

type AsyncMethods = Record<string, (...args: never[]) => Promise<unknown>>;

/** Любая ошибка метода — ServiceFailure: исходная (с параметрами) дальше не идёт. */
export function withCleanErrors<T extends AsyncMethods>(service: string, methods: T): T {
  const wrapped: Record<string, unknown> = {};
  for (const [name, method] of Object.entries(methods)) {
    wrapped[name] = async (...args: never[]) => {
      try {
        return await method(...args);
      } catch (error) {
        throw new ServiceFailure(service, name, pgCode(error));
      }
    };
  }
  return wrapped as T;
}
