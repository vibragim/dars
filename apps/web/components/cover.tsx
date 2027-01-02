'use client';

import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons';

/** Обложка 16:9 (или 9:16 для Shorts). Пока картинки нет, виден тёплый фон-заглушка. */
export function Cover({
  src,
  vertical = false,
  badge,
  audio = false,
  number,
  className = '',
}: {
  src: string | null;
  vertical?: boolean;
  badge?: string | null;
  /** Аудиоурок: без картинки — наушники, а не «видео». */
  audio?: boolean;
  /** Номер в серии: без картинки уроки отличаются хотя бы им. */
  number?: string | undefined;
  className?: string;
}) {
  // Обложка могла не загрузиться (например, источник недоступен) — тогда заглушка.
  const [failed, setFailed] = useState(false);
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => {
    // Ошибка могла случиться до гидратации, когда onError ещё не был подключён.
    const el = img.current;

    if (el && el.complete && el.naturalWidth === 0) setFailed(true);
  }, [src]);
  return (
    <div
      className={`relative overflow-hidden rounded-2xl bg-surface-2 ${vertical ? 'aspect-[9/16]' : 'aspect-video'} ${className}`}
    >
      {src && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element -- своя прокси-картинка, оптимизатор не нужен
        <img
          ref={img}
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          width={vertical ? 360 : 480}
          height={vertical ? 640 : 270}
          onError={() => setFailed(true)}
          className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
        />
      ) : (
        <div
          // значок выше плашки с длительностью: на маленькой обложке они перекрывались
          className={`grid size-full place-items-center text-accent ${badge ? 'pb-6' : ''}`}
        >
          {number ? (
            <span aria-hidden="true" className="font-serif text-3xl font-bold">
              {number}
            </span>
          ) : (
            <Icon name={audio ? 'headphones' : 'play'} width={26} height={26} />
          )}
        </div>
      )}
      {/* белая обложка без края сливалась с фоном страницы */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-[inherit] border border-ink/10"
      />
      {badge ? (
        <span
          className="absolute end-2 bottom-2 rounded-md bg-ink/80 px-1.5 py-0.5 text-sm font-semibold text-bg tabular-nums"
          dir="ltr"
        >
          {badge}
        </span>
      ) : null}
    </div>
  );
}
