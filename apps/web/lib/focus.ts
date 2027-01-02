/** Фокус пропал вместе с элементом (его убрали со страницы) или его нет. */
export function focusLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || !active.isConnected;
}
