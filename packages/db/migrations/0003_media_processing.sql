ALTER TYPE "public"."media_status" ADD VALUE 'uploading' BEFORE 'uploaded';--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "original_name" varchar(255);--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "upload_id" text;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "playback_key" text;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "attempts" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "locked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "processing_error" varchar(500);--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE INDEX "media_assets_queue_idx" ON "media_assets" USING btree ("status","created_at") WHERE "media_assets"."status" IN ('uploaded', 'processing');--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_ready_playable" CHECK ("media_assets"."status" <> 'ready' OR "media_assets"."kind" NOT IN ('audio', 'video') OR "media_assets"."playback_key" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_attempts_range" CHECK ("media_assets"."attempts" BETWEEN 0 AND 10);--> statement-breakpoint
-- Опубликовать урок со своим файлом можно только после обработки файла:
-- иначе слушатель откроет урок, который нельзя прослушать.
CREATE FUNCTION content_items_media_ready() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'published' AND NEW.media_asset_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM media_assets m WHERE m.id = NEW.media_asset_id AND m.status = 'ready') THEN
    RAISE EXCEPTION 'content_items: media asset must be processed before publishing'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER content_items_media_ready
  BEFORE INSERT OR UPDATE OF status, media_asset_id ON content_items
  FOR EACH ROW EXECUTE FUNCTION content_items_media_ready();
