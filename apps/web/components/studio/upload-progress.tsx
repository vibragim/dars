'use client';

/**
 * Фокус сейчас внутри полосы загрузки (на «Остановить»). Когда загрузка кончится,
 * полоса пропадёт вместе с фокусом — форма переводит его на свою кнопку отправки.
 */
export function focusInProgress(): boolean {
  const active = document.activeElement;
  return active instanceof Element && active.closest('[data-upload-progress]') !== null;
}

/**
 * Ход загрузки файла: полоса, процент и кнопка «Остановить». У полосы постоянное
 * название, а процент экранный диктор берёт из её значения. Вслух процент —
 * каждые 10 %, а не каждый: иначе диктор не успевает сказать ничего другого.
 */
export function UploadProgress({
  percent,
  label,
  text,
  pause,
  onPause,
}: {
  percent: number;
  /** Постоянное название полосы, например «Загрузка файла». */
  label: string;
  /** «Загружено {percent} %» на языке страницы. */
  text: (percent: number) => string;
  pause: string;
  onPause: () => void;
}) {
  const spoken = Math.floor(percent / 10) * 10;
  return (
    <div data-upload-progress className="flex flex-col gap-2">
      <progress
        value={percent}
        max={100}
        aria-label={label}
        className="h-2 w-full appearance-none overflow-hidden rounded-full bg-surface-2 [&::-moz-progress-bar]:bg-accent [&::-webkit-progress-bar]:bg-surface-2 [&::-webkit-progress-value]:bg-accent"
      />
      <p aria-hidden="true" className="text-sm text-ink-2 tabular-nums">
        {text(percent)}
      </p>
      <p aria-live="polite" aria-atomic="true" className="sr-only">
        {text(spoken)}
      </p>
      <button
        type="button"
        onClick={onPause}
        className="min-h-11 self-start rounded-2xl border border-line bg-surface px-4 font-semibold"
      >
        {pause}
      </button>
    </div>
  );
}
