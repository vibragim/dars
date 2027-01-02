import { useTranslations } from 'next-intl';

export type PlaylistChoice = { id: string; title: string; kind: 'playlist' | 'audio_series' };

/** Плейлисты и аудиосерии раздельно: названия у них бывают одинаковые. */
export function PlaylistOptions({ playlists }: { playlists: PlaylistChoice[] }) {
  const t = useTranslations('cabinet.lessonForm');
  return (['playlist', 'audio_series'] as const).map((kind) => {
    const own = playlists.filter((p) => p.kind === kind);
    return own.length === 0 ? null : (
      <optgroup key={kind} label={t(`kinds.${kind}`)}>
        {own.map((p) => (
          <option key={p.id} value={p.id}>
            {p.title}
          </option>
        ))}
      </optgroup>
    );
  });
}
