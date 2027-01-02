ALTER TABLE "users" ADD COLUMN "consent_version" varchar(20);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_consent" CHECK (("users"."consent_version" IS NULL) = ("users"."consent_at" IS NULL));