/**
 * Полоса доли голосов. Это <progress>, а не ширина в style: политика
 * безопасности сайта (CSP) не пускает встроенные стили, и полоса пропала бы.
 * В арабском <progress> сам заполняется справа налево.
 */
export function ShareBar({ pct, strong = false }: { pct: number; strong?: boolean }) {
  return (
    <progress
      value={pct}
      max={100}
      aria-hidden="true"
      className={`block h-2 w-full appearance-none overflow-hidden rounded-full border-0 bg-surface-2 [&::-webkit-progress-bar]:bg-surface-2 ${
        strong
          ? '[&::-moz-progress-bar]:bg-accent [&::-webkit-progress-value]:bg-accent'
          : '[&::-moz-progress-bar]:bg-ink-2 [&::-webkit-progress-value]:bg-ink-2'
      }`}
    />
  );
}
