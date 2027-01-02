CREATE TYPE "public"."import_origin" AS ENUM('youtube_sync', 'links', 'telegram', 'folder');--> statement-breakpoint
ALTER TABLE "import_log" ADD COLUMN "origin" "import_origin" DEFAULT 'youtube_sync' NOT NULL;--> statement-breakpoint
ALTER TABLE "content_items" ADD CONSTRAINT "content_items_embed_url" CHECK ("content_items"."embed_url" IS NULL OR "content_items"."embed_url" ~ '^https://(vk\.com|vk\.ru|vkvideo\.ru)/video_ext\.php\?[A-Za-z0-9=&_.-]{1,255}$' OR "content_items"."embed_url" ~ '^https://rutube\.ru/play/embed/[0-9a-f]{32}/?(\?p=[A-Za-z0-9_-]{1,100})?$');--> statement-breakpoint
-- Опубликованный урок меняет только преподаватель: новое название, описание или
-- плеер — это новая публикация. Правка должна в том же запросе заново подтвердить
-- урок (verified_at) от имени действующего преподавателя (verified_by).
-- Место урока, длительность и прочее служебное меняют импорт и обработка файла.
CREATE FUNCTION content_items_published_edit() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'published' AND NEW.status = 'published'
     AND (NEW.title IS DISTINCT FROM OLD.title
          OR NEW.description IS DISTINCT FROM OLD.description
          OR NEW.embed_url IS DISTINCT FROM OLD.embed_url)
     AND (NEW.verified_at IS NOT DISTINCT FROM OLD.verified_at
          OR NOT is_active_teacher(NEW.verified_by)) THEN
    RAISE EXCEPTION 'content_items: only a teacher can change published content'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER content_items_published_edit
  BEFORE UPDATE OF title, description, embed_url ON content_items
  FOR EACH ROW EXECUTE FUNCTION content_items_published_edit();
