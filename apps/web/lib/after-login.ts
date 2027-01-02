import { can, isRole } from '@it/shared';
import { cabinetHome } from './cabinet-nav';

/**
 * Куда вести после входа, если человек не шёл на определённую страницу:
 * команду — сразу в её кабинет (модератора — во «Вопросы»), слушателя — на Главную.
 */
export const homeAfterLogin = (role: unknown): string =>
  (isRole(role) ? cabinetHome((permission) => can(role, permission)) : null) ?? '/';
