CREATE TYPE "public"."import_log_level" AS ENUM('info', 'warning', 'error');--> statement-breakpoint
CREATE TYPE "public"."import_numbering" AS ENUM('release', 'title');--> statement-breakpoint
CREATE TYPE "public"."import_publish_mode" AS ENUM('publish', 'draft');--> statement-breakpoint
CREATE TYPE "public"."import_source" AS ENUM('youtube_playlist');--> statement-breakpoint
CREATE TABLE "import_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"rule_id" uuid,
	"level" "import_log_level" NOT NULL,
	"code" varchar(64) NOT NULL,
	"external_id" text,
	"content_item_id" uuid,
	"detail" varchar(300),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "import_rules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"source" "import_source" NOT NULL,
	"external_id" text NOT NULL,
	"target_collection_id" uuid NOT NULL,
	"numbering" "import_numbering" DEFAULT 'release' NOT NULL,
	"number_template" varchar(60),
	"publish_mode" "import_publish_mode" DEFAULT 'publish' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" uuid NOT NULL,
	"next_check_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_checked_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"failures" smallint DEFAULT 0 NOT NULL,
	"last_error" varchar(64),
	"last_warning" varchar(64),
	"locked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_rules_external_id" CHECK ("import_rules"."external_id" ~ '^[A-Za-z0-9_-]{2,64}$'),
	CONSTRAINT "import_rules_failures" CHECK ("import_rules"."failures" BETWEEN 0 AND 10000),
	CONSTRAINT "import_rules_number_template" CHECK ("import_rules"."number_template" IS NULL OR (char_length("import_rules"."number_template") BETWEEN 2 AND 60 AND "import_rules"."number_template" ~ '^[^0-9٠-٩۰-۹]*[0-9٠-٩۰-۹]{1,4}[^0-9٠-٩۰-۹]*$'))
);
--> statement-breakpoint
ALTER TABLE "import_log" ADD CONSTRAINT "import_log_rule_id_import_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."import_rules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_log" ADD CONSTRAINT "import_log_content_item_id_content_items_id_fk" FOREIGN KEY ("content_item_id") REFERENCES "public"."content_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_rules" ADD CONSTRAINT "import_rules_target_collection_id_collections_id_fk" FOREIGN KEY ("target_collection_id") REFERENCES "public"."collections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_rules" ADD CONSTRAINT "import_rules_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "import_log_created_idx" ON "import_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "import_log_rule_idx" ON "import_log" USING btree ("rule_id","code","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "import_rules_source_external_uq" ON "import_rules" USING btree ("source","external_id");--> statement-breakpoint
CREATE INDEX "import_rules_due_idx" ON "import_rules" USING btree ("next_check_at") WHERE "import_rules"."enabled";--> statement-breakpoint
-- Правило «сразу публиковать» может принадлежать только преподавателю:
-- иначе через импорт обходилось бы правило «публикует только teacher».
CREATE FUNCTION import_rules_publish_teacher() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.publish_mode = 'publish' AND NOT is_active_teacher(NEW.created_by) THEN
    RAISE EXCEPTION 'import_rules: only a teacher can create auto-publishing rules'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER import_rules_publish_teacher
  BEFORE INSERT OR UPDATE OF publish_mode, created_by ON import_rules
  FOR EACH ROW EXECUTE FUNCTION import_rules_publish_teacher();
