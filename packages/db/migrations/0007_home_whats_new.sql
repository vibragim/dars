ALTER TABLE "collections" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "collections" ADD CONSTRAINT "collections_finished_cycle" CHECK ("collections"."finished_at" IS NULL OR "collections"."kind" IN ('playlist', 'audio_series'));--> statement-breakpoint
-- Главная (решение владельца 23.12.2026): «Продолжить» и «Что нового». Эфиры,
-- опросы и объявления будут внутри «Что нового» (этап 4), отдельных блоков
-- для них нет. Ряд «Новые серии» переименовываем, только если его название
-- не меняли в конструкторе.
DELETE FROM "home_blocks" WHERE "type" IN ('live_now', 'poll', 'announcement');
--> statement-breakpoint
UPDATE "home_blocks" SET "title" = '{"ru": "Что нового"}'::jsonb
  WHERE "type" = 'new_episodes' AND "title" = '{"ru": "Новые серии"}'::jsonb;
--> statement-breakpoint
-- «Продолжить» теперь по карточке на цикл: до 6 карточек вместо одной, если число не меняли.
UPDATE "home_blocks" SET "item_limit" = 6 WHERE "type" = 'continue' AND "item_limit" = 1;
