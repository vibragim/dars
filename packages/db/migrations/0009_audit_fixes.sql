ALTER TYPE "public"."email_token_purpose" ADD VALUE 'unlock';--> statement-breakpoint
CREATE TABLE "trusted_devices" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"label" varchar(100) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alerts" (
	"key" text PRIMARY KEY NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"mailed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "content_stats" (
	"content_item_id" uuid NOT NULL,
	"day" date NOT NULL,
	"starts" integer DEFAULT 0 NOT NULL,
	"finishes" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "content_stats_content_item_id_day_pk" PRIMARY KEY("content_item_id","day"),
	CONSTRAINT "content_stats_nonneg" CHECK ("content_stats"."starts" >= 0 AND "content_stats"."finishes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "service_status" (
	"name" varchar(40) PRIMARY KEY NOT NULL,
	"ok" boolean DEFAULT true NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	"last_ok_at" timestamp with time zone,
	"error" varchar(100)
);
--> statement-breakpoint
ALTER TABLE "email_tokens" ADD COLUMN "password_hash" text;--> statement-breakpoint
ALTER TABLE "trusted_devices" ADD CONSTRAINT "trusted_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "content_stats" ADD CONSTRAINT "content_stats_content_item_id_content_items_id_fk" FOREIGN KEY ("content_item_id") REFERENCES "public"."content_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trusted_devices_user_idx" ON "trusted_devices" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "content_stats_day_idx" ON "content_stats" USING btree ("day");--> statement-breakpoint

-- Видимых вкладок теперь от 2 до 5: раздел, который ещё не готов, можно скрыть.
CREATE OR REPLACE FUNCTION check_nav_items() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  visible_count integer;
  default_count integer;
BEGIN
  SELECT count(*) FILTER (WHERE visible), count(*) FILTER (WHERE is_default)
    INTO visible_count, default_count FROM nav_items;
  IF visible_count NOT BETWEEN 2 AND 5 THEN
    RAISE EXCEPTION 'nav_items: visible tabs must be 2..5, got %', visible_count
      USING ERRCODE = 'check_violation';
  END IF;
  IF default_count <> 1 THEN
    RAISE EXCEPTION 'nav_items: exactly one default tab required, got %', default_count
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
