CREATE TABLE "collection_exclusions" (
	"collection_id" uuid NOT NULL,
	"content_item_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_exclusions_collection_id_content_item_id_pk" PRIMARY KEY("collection_id","content_item_id")
);
--> statement-breakpoint
ALTER TABLE "collection_exclusions" ADD CONSTRAINT "collection_exclusions_collection_id_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_exclusions" ADD CONSTRAINT "collection_exclusions_content_item_id_content_items_id_fk" FOREIGN KEY ("content_item_id") REFERENCES "public"."content_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Урок снова положили в плейлист (кто угодно и откуда угодно) — отметка больше не нужна.
CREATE FUNCTION collection_items_clear_exclusion() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM collection_exclusions
  WHERE collection_id = NEW.collection_id AND content_item_id = NEW.content_item_id;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER collection_items_clear_exclusion
  AFTER INSERT ON collection_items
  FOR EACH ROW EXECUTE FUNCTION collection_items_clear_exclusion();
--> statement-breakpoint
-- Что команда уже успела убрать до этого обновления — берём из журнала.
INSERT INTO collection_exclusions (collection_id, content_item_id)
SELECT DISTINCT c.id, i.id
FROM audit_log a
JOIN collections c ON c.id::text = a.entity_id::text
JOIN content_items i ON i.id::text = a.before->>'lesson'
WHERE a.action = 'collection.remove_item'
  AND NOT EXISTS (
    SELECT 1 FROM collection_items ci
    WHERE ci.collection_id = c.id AND ci.content_item_id = i.id
  );
