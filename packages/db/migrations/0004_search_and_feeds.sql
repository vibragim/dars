-- Поиск по урокам и плейлистам: триграммы (pg_trgm) терпят опечатки и не
-- зависят от языка — названия на русском, чеченском и арабском вперемешку.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
-- Все значения локализованного текста одной строкой: {"ru": "…", "ce": "…"} → "… …".
CREATE FUNCTION localized_values(value jsonb) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(string_agg(v, ' '), '')
  FROM jsonb_each_text(CASE WHEN jsonb_typeof(value) = 'object' THEN value ELSE '{}'::jsonb END) AS e(k, v)
$$;
--> statement-breakpoint
-- Нормализация для поиска (та же функция применяется к запросу):
-- нижний регистр независимо от локали БД, ё → е, чеченская палочка, которую
-- пишут как I, l, 1 или |, рядом с кириллицей → ӏ; лишние пробелы убираются.
CREATE FUNCTION search_normalize(value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT btrim(regexp_replace(
    regexp_replace(
      replace(lower(coalesce(value, '') COLLATE "und-x-icu"), 'ё', 'е'),
      '(?<=[а-я])[ӏi1l|]|[ӏi1l|](?=[а-я])', 'ӏ', 'g'),
    '\s+', ' ', 'g'))
$$;
--> statement-breakpoint
ALTER TABLE "collections" ADD COLUMN "search_text" text GENERATED ALWAYS AS (search_normalize(localized_values(title) || ' ' || localized_values(description))) STORED;--> statement-breakpoint
ALTER TABLE "content_items" ADD COLUMN "search_text" text GENERATED ALWAYS AS (search_normalize(localized_values(title) || ' ' || localized_values(description) || ' ' || coalesce(book_chapter, ''))) STORED;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "playback_bytes" bigint;--> statement-breakpoint
CREATE INDEX "collections_search_idx" ON "collections" USING gin ("search_text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "content_items_search_idx" ON "content_items" USING gin ("search_text" gin_trgm_ops);