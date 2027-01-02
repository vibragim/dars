ALTER TABLE "email_tokens" ADD COLUMN "ticket_hash" text;--> statement-breakpoint
ALTER TABLE "email_tokens" ADD COLUMN "code_hash" text;--> statement-breakpoint
ALTER TABLE "email_tokens" ADD COLUMN "code_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "email_tokens" ADD COLUMN "code_attempts" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "label" varchar(100);--> statement-breakpoint
CREATE INDEX "email_tokens_ticket_idx" ON "email_tokens" USING btree ("ticket_hash");--> statement-breakpoint
ALTER TABLE "email_tokens" ADD CONSTRAINT "email_tokens_code" CHECK ("email_tokens"."code_hash" IS NULL OR ("email_tokens"."purpose" = 'verify' AND "email_tokens"."ticket_hash" IS NOT NULL AND "email_tokens"."code_expires_at" IS NOT NULL AND "email_tokens"."password_hash" IS NOT NULL));