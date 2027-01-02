CREATE TYPE "public"."live_platform" AS ENUM('telegram', 'youtube', 'vk', 'zoom', 'instagram', 'other');--> statement-breakpoint
CREATE TYPE "public"."news_kind" AS ENUM('announcement', 'live');--> statement-breakpoint
CREATE TYPE "public"."notification_kind" AS ENUM('news', 'digest');--> statement-breakpoint
CREATE TABLE "news_posts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" "news_kind" NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"starts_at" timestamp with time zone,
	"platform" "live_platform",
	"link" text,
	"status" "post_status" DEFAULT 'draft' NOT NULL,
	"created_by" uuid,
	"published_by" uuid,
	"published_at" timestamp with time zone,
	"notified_by" uuid,
	"notified_at" timestamp with time zone,
	"notice" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "news_posts_title" CHECK ("news_posts"."title" = btrim("news_posts"."title", E' \t\n\r\f\x0B') AND char_length("news_posts"."title") BETWEEN 1 AND 200),
	CONSTRAINT "news_posts_body" CHECK (char_length("news_posts"."body") <= 5000),
	CONSTRAINT "news_posts_live" CHECK (("news_posts"."kind" = 'live') = ("news_posts"."starts_at" IS NOT NULL) AND ("news_posts"."kind" = 'live') = ("news_posts"."platform" IS NOT NULL)),
	CONSTRAINT "news_posts_link" CHECK ("news_posts"."link" IS NULL OR ("news_posts"."link" ~ '^https://[^[:space:]]+$' AND char_length("news_posts"."link") <= 500)),
	CONSTRAINT "news_posts_published" CHECK ("news_posts"."status" = 'draft' OR "news_posts"."published_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "collection_follows" (
	"user_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_follows_user_id_collection_id_pk" PRIMARY KEY("user_id","collection_id")
);
--> statement-breakpoint
CREATE TABLE "lesson_events" (
	"content_item_id" uuid PRIMARY KEY NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "notification_jobs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" "notification_kind" NOT NULL,
	"news_id" uuid,
	"round_on" date,
	"lesson_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"quiz_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"email_done" boolean DEFAULT false NOT NULL,
	"push_done" boolean DEFAULT false NOT NULL,
	"pushed_to" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_jobs_kind" CHECK (("notification_jobs"."kind" = 'news') = ("notification_jobs"."news_id" IS NOT NULL) AND ("notification_jobs"."kind" = 'digest') = ("notification_jobs"."round_on" IS NOT NULL)),
	CONSTRAINT "notification_jobs_attempts" CHECK ("notification_jobs"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "notification_settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"email" boolean DEFAULT false NOT NULL,
	"news" boolean DEFAULT true NOT NULL,
	"lessons" boolean DEFAULT true NOT NULL,
	"reviews" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_success_at" timestamp with time zone,
	"failing_since" timestamp with time zone,
	CONSTRAINT "push_subscriptions_endpoint" CHECK ("push_subscriptions"."endpoint" ~ '^https://[^[:space:]]+$' AND char_length("push_subscriptions"."endpoint") <= 2000),
	CONSTRAINT "push_subscriptions_keys" CHECK ("push_subscriptions"."p256dh" ~ '^[A-Za-z0-9_-]{87}$' AND "push_subscriptions"."auth" ~ '^[A-Za-z0-9_-]{22}$')
);
--> statement-breakpoint
CREATE TABLE "review_reminders" (
	"user_id" uuid NOT NULL,
	"quiz_id" uuid NOT NULL,
	"due_on" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_reminders_user_id_quiz_id_due_on_pk" PRIMARY KEY("user_id","quiz_id","due_on")
);
--> statement-breakpoint
ALTER TABLE "news_posts" ADD CONSTRAINT "news_posts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "news_posts" ADD CONSTRAINT "news_posts_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "news_posts" ADD CONSTRAINT "news_posts_notified_by_users_id_fk" FOREIGN KEY ("notified_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_follows" ADD CONSTRAINT "collection_follows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_follows" ADD CONSTRAINT "collection_follows_collection_id_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lesson_events" ADD CONSTRAINT "lesson_events_content_item_id_content_items_id_fk" FOREIGN KEY ("content_item_id") REFERENCES "public"."content_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_jobs" ADD CONSTRAINT "notification_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_jobs" ADD CONSTRAINT "notification_jobs_news_id_news_posts_id_fk" FOREIGN KEY ("news_id") REFERENCES "public"."news_posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_reminders" ADD CONSTRAINT "review_reminders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_reminders" ADD CONSTRAINT "review_reminders_quiz_id_quizzes_id_fk" FOREIGN KEY ("quiz_id") REFERENCES "public"."quizzes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "news_posts_feed_idx" ON "news_posts" USING btree ("status","published_at");--> statement-breakpoint
CREATE INDEX "news_posts_live_idx" ON "news_posts" USING btree ("status","starts_at") WHERE "news_posts"."kind" = 'live';--> statement-breakpoint
CREATE INDEX "collection_follows_collection_idx" ON "collection_follows" USING btree ("collection_id");--> statement-breakpoint
CREATE INDEX "lesson_events_pending_idx" ON "lesson_events" USING btree ("published_at") WHERE "lesson_events"."processed_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_jobs_news_uq" ON "notification_jobs" USING btree ("user_id","news_id");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_jobs_round_uq" ON "notification_jobs" USING btree ("user_id","round_on");--> statement-breakpoint
CREATE INDEX "notification_jobs_due_idx" ON "notification_jobs" USING btree ("next_attempt_at");--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscriptions_endpoint_uq" ON "push_subscriptions" USING btree ("endpoint");--> statement-breakpoint
CREATE INDEX "push_subscriptions_user_idx" ON "push_subscriptions" USING btree ("user_id");--> statement-breakpoint
-- ── Ниже написано вручную (ADR 0005, 0020) ──────────────────────────────────
-- Запись «Новостей» создаётся черновиком; на сайт её выпускают преподаватель,
-- редактор и помощник (announcement.publish). Дату публикации ставит база, вид
-- записи не меняется. Снятая с публикации запись забывает, кто публиковал.
-- «Сообщить подписчикам» (notify.broadcast) — только преподаватель и только об
-- опубликованной записи; время ставит база, стереть отметку нельзя. Тогда же база
-- запоминает текст (notice): подписчики получат то, что одобрил преподаватель, даже
-- если запись поправят, пока рассылка идёт. Кто опубликовал, не переписывается.
-- Удаление пользователя обнуляет published_by и notified_by — это разрешено.
-- Время правки (updated_at) тоже ставит база — те же часы, что у notified_at:
-- «изменили после уведомления» сравнивает два времени одних часов. Правка —
-- это новое содержание или статус; отметка об уведомлении и уход автора — нет.
CREATE FUNCTION news_posts_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'news_posts: a post is created as a draft' USING ERRCODE = 'check_violation';
    END IF;
    NEW.published_at := NULL;
    NEW.published_by := NULL;
    NEW.notified_at := NULL;
    NEW.notified_by := NULL;
    NEW.notice := NULL;
    NEW.created_at := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'news_posts: the kind of a post does not change'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.created_at := OLD.created_at;
  IF (NEW.title, NEW.body, NEW.link, NEW.starts_at, NEW.platform, NEW.status)
     IS DISTINCT FROM (OLD.title, OLD.body, OLD.link, OLD.starts_at, OLD.platform, OLD.status) THEN
    NEW.updated_at := now();
  ELSE
    NEW.updated_at := OLD.updated_at;
  END IF;
  IF NEW.status = 'published' AND OLD.status = 'draft' THEN
    IF NOT is_active_role(NEW.published_by, ARRAY['teacher', 'editor', 'assistant']::role[]) THEN
      RAISE EXCEPTION 'news_posts: only a teacher, an editor or an assistant publishes a post'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.published_at := now();
  ELSE
    NEW.published_at := OLD.published_at;
    IF NEW.status = 'draft' THEN
      NEW.published_by := NULL;
    ELSIF NEW.published_by IS DISTINCT FROM OLD.published_by AND NEW.published_by IS NOT NULL THEN
      RAISE EXCEPTION 'news_posts: who published a post does not change'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.notified_at IS DISTINCT FROM OLD.notified_at THEN
    IF NEW.notified_at IS NULL OR NEW.status <> 'published'
       OR NOT is_active_role(NEW.notified_by, ARRAY['teacher']::role[]) THEN
      RAISE EXCEPTION 'news_posts: only a teacher notifies about a published post'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.notified_at := now();
    -- update: это уже не первое уведомление, и с прошлого текст изменился
    NEW.notice := jsonb_build_object(
      'title', NEW.title, 'body', NEW.body, 'link', NEW.link,
      'starts_at', NEW.starts_at, 'platform', NEW.platform,
      'update', OLD.notice IS NOT NULL AND (
        OLD.notice->>'title', OLD.notice->>'body', OLD.notice->>'link',
        (OLD.notice->>'starts_at')::timestamptz, OLD.notice->>'platform'
      ) IS DISTINCT FROM (NEW.title, NEW.body, NEW.link, NEW.starts_at, NEW.platform::text));
  ELSE
    IF NEW.notified_by IS DISTINCT FROM OLD.notified_by AND NEW.notified_by IS NOT NULL THEN
      RAISE EXCEPTION 'news_posts: only a teacher notifies about a published post'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.notice := OLD.notice;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER news_posts_guard
  BEFORE INSERT OR UPDATE ON news_posts
  FOR EACH ROW EXECUTE FUNCTION news_posts_guard();
--> statement-breakpoint
-- Задание о записи ставится только в той транзакции, где преподаватель нажал
-- «Сообщить» (notified_at = now() — время этой транзакции): ни другой роли, ни
-- обходным путём рассылку не начать и задание на другую запись не перевесить.
CREATE FUNCTION notification_jobs_news_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.news_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM news_posts p
     WHERE p.id = NEW.news_id AND p.status = 'published' AND p.notified_at = now()
  ) THEN
    RAISE EXCEPTION 'notification_jobs: a news job is queued only when a teacher notifies'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER notification_jobs_news_guard
  BEFORE INSERT OR UPDATE OF news_id ON notification_jobs
  FOR EACH ROW EXECUTE FUNCTION notification_jobs_news_guard();
--> statement-breakpoint
-- Урок впервые вышел на сайт: запись для ежедневной сводки тем, кто следит за
-- его плейлистом. Повторная публикация (после снятия) нового события не даёт.
CREATE FUNCTION lesson_events_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO lesson_events (content_item_id) VALUES (NEW.id) ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER lesson_events_insert
  AFTER INSERT ON content_items
  FOR EACH ROW
  WHEN (NEW.status = 'published' AND NEW.type IN ('lesson', 'live_recording'))
  EXECUTE FUNCTION lesson_events_record();
--> statement-breakpoint
CREATE TRIGGER lesson_events_publish
  AFTER UPDATE OF status ON content_items
  FOR EACH ROW
  WHEN (NEW.status = 'published' AND OLD.status IS DISTINCT FROM 'published'
        AND NEW.type IN ('lesson', 'live_recording'))
  EXECUTE FUNCTION lesson_events_record();
--> statement-breakpoint
-- Уже выходившие уроки — как давно разосланные: и опубликованные, и скрытые после
-- публикации (archived с published_at). Повторный выход старого урока не выдаст
-- его подписчикам за новый.
INSERT INTO lesson_events (content_item_id, published_at, processed_at)
SELECT id, coalesce(published_at, now()), now()
  FROM content_items
 WHERE type IN ('lesson', 'live_recording')
   AND (status = 'published' OR (status = 'archived' AND published_at IS NOT NULL));
