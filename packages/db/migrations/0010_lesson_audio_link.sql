ALTER TABLE "content_items" ADD COLUMN "audio_link" text;--> statement-breakpoint
ALTER TABLE "content_items" ADD CONSTRAINT "content_items_audio_link" CHECK ("content_items"."audio_link" IS NULL OR "content_items"."audio_link" ~ '^https://t\.me/[a-z][a-z0-9_]{2,30}[a-z0-9]/[1-9][0-9]{0,9}$');--> statement-breakpoint
ALTER TABLE "content_items" ADD CONSTRAINT "content_items_audio_link_type" CHECK ("content_items"."audio_link" IS NULL OR "content_items"."type" IN ('lesson', 'live_recording'));--> statement-breakpoint
-- Ссылка на аудио в Telegram — тоже содержание урока: у опубликованного урока
-- её ставит, меняет и убирает только преподаватель, заново подтверждая урок
-- (правило 0006, теперь и для audio_link).
CREATE OR REPLACE FUNCTION content_items_published_edit() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'published' AND NEW.status = 'published'
     AND (NEW.title IS DISTINCT FROM OLD.title
          OR NEW.description IS DISTINCT FROM OLD.description
          OR NEW.embed_url IS DISTINCT FROM OLD.embed_url
          OR NEW.audio_link IS DISTINCT FROM OLD.audio_link)
     AND (NEW.verified_at IS NOT DISTINCT FROM OLD.verified_at
          OR NOT is_active_teacher(NEW.verified_by)) THEN
    RAISE EXCEPTION 'content_items: only a teacher can change published content'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER content_items_published_edit ON content_items;
--> statement-breakpoint
CREATE TRIGGER content_items_published_edit
  BEFORE UPDATE OF title, description, embed_url, audio_link ON content_items
  FOR EACH ROW EXECUTE FUNCTION content_items_published_edit();
