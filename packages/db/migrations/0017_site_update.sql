CREATE TABLE "site_update" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"auto" boolean DEFAULT true NOT NULL,
	"requested_at" timestamp with time zone,
	"seen_at" timestamp with time zone,
	"checked_at" timestamp with time zone,
	"current_version" varchar(60),
	"latest_version" varchar(60),
	"state" varchar(10) DEFAULT 'idle' NOT NULL,
	"step" varchar(40),
	"error" varchar(40),
	"finished_at" timestamp with time zone,
	CONSTRAINT "site_update_single" CHECK ("site_update"."id" = 1),
	CONSTRAINT "site_update_state" CHECK ("site_update"."state" IN ('idle', 'running', 'ok', 'fail'))
);
--> statement-breakpoint
INSERT INTO "site_update" ("id") VALUES (1);
