ALTER TYPE "public"."media_kind" ADD VALUE 'document';--> statement-breakpoint
CREATE TABLE "attachments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"content_item_id" uuid,
	"collection_id" uuid,
	"media_asset_id" uuid NOT NULL,
	"title" jsonb NOT NULL,
	"position" integer NOT NULL,
	"verified_by" uuid,
	"verified_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attachments_one_owner" CHECK (("attachments"."content_item_id" IS NULL) <> ("attachments"."collection_id" IS NULL)),
	CONSTRAINT "attachments_verified_pair" CHECK (("attachments"."verified_by" IS NULL) = ("attachments"."verified_at" IS NULL)),
	CONSTRAINT "attachments_title_text" CHECK (jsonb_typeof("attachments"."title") = 'object' AND (coalesce("attachments"."title" ->> 'ru', '') ~ '[^[:space:]]' OR coalesce("attachments"."title" ->> 'ce', '') ~ '[^[:space:]]' OR coalesce("attachments"."title" ->> 'ar', '') ~ '[^[:space:]]')),
	CONSTRAINT "attachments_position" CHECK ("attachments"."position" >= 1)
);
--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_content_item_id_content_items_id_fk" FOREIGN KEY ("content_item_id") REFERENCES "public"."content_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_collection_id_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_media_asset_id_media_assets_id_fk" FOREIGN KEY ("media_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_verified_by_users_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attachments_media_uq" ON "attachments" USING btree ("media_asset_id");--> statement-breakpoint
CREATE INDEX "attachments_item_idx" ON "attachments" USING btree ("content_item_id","position") WHERE "attachments"."content_item_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "attachments_collection_idx" ON "attachments" USING btree ("collection_id","position") WHERE "attachments"."collection_id" IS NOT NULL;--> statement-breakpoint
-- Материал на странице слушателя — это публикация (ADR 0013):
-- 1) подтверждает материал только действующий преподаватель;
-- 2) подтверждённый материал меняет только преподаватель, и правка в том же
--    запросе подтверждает его заново (как у опубликованного урока, 0006);
-- 3) файл — проверенный по содержимому PDF или Word (.docx).
-- Удаление проверяет сервис: кто удаляет, триггер не знает.
CREATE FUNCTION attachments_integrity() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.verified_by IS NOT NULL
     AND (TG_OP = 'INSERT'
          OR OLD.verified_by IS DISTINCT FROM NEW.verified_by
          OR OLD.verified_at IS DISTINCT FROM NEW.verified_at)
     AND NOT is_active_teacher(NEW.verified_by) THEN
    RAISE EXCEPTION 'only a teacher can verify attachments'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.verified_at IS NOT NULL
     AND (NEW.title IS DISTINCT FROM OLD.title
          OR NEW.media_asset_id IS DISTINCT FROM OLD.media_asset_id
          OR NEW.content_item_id IS DISTINCT FROM OLD.content_item_id
          OR NEW.collection_id IS DISTINCT FROM OLD.collection_id)
     AND (NEW.verified_at IS NULL
          OR NEW.verified_at IS NOT DISTINCT FROM OLD.verified_at
          OR NOT is_active_teacher(NEW.verified_by)) THEN
    RAISE EXCEPTION 'attachments: only a teacher can change a verified attachment'
      USING ERRCODE = 'check_violation';
  END IF;
  IF (TG_OP = 'INSERT' OR NEW.media_asset_id IS DISTINCT FROM OLD.media_asset_id)
     AND NOT EXISTS (
       SELECT 1 FROM media_assets m
       WHERE m.id = NEW.media_asset_id AND m.kind IN ('pdf', 'document') AND m.status = 'ready'
     ) THEN
    RAISE EXCEPTION 'attachments: the file must be a checked PDF or Word document'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER attachments_integrity
  BEFORE INSERT OR UPDATE ON attachments
  FOR EACH ROW EXECUTE FUNCTION attachments_integrity();
