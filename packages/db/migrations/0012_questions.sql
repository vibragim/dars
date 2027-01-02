CREATE TYPE "public"."answer_visibility" AS ENUM('public', 'private');--> statement-breakpoint
CREATE TYPE "public"."question_status" AS ENUM('new', 'answered', 'rejected');--> statement-breakpoint
CREATE TABLE "answers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"number" integer,
	"visibility" "answer_visibility" NOT NULL,
	"question_text" text NOT NULL,
	"body" text NOT NULL,
	"topic_id" uuid,
	"verified_by" uuid NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"search_text" text GENERATED ALWAYS AS (search_normalize(question_text || ' ' || body)) STORED,
	"question_search" text GENERATED ALWAYS AS (search_normalize(question_text)) STORED,
	CONSTRAINT "answers_public_numbered" CHECK ("answers"."visibility" <> 'public' OR ("answers"."number" IS NOT NULL AND "answers"."published_at" IS NOT NULL)),
	CONSTRAINT "answers_number_positive" CHECK ("answers"."number" IS NULL OR "answers"."number" > 0),
	CONSTRAINT "answers_question_text" CHECK ("answers"."question_text" = btrim("answers"."question_text", E' \t\n\r\f\x0B') AND char_length("answers"."question_text") BETWEEN 1 AND 2000),
	CONSTRAINT "answers_body" CHECK ("answers"."body" = btrim("answers"."body", E' \t\n\r\f\x0B') AND char_length("answers"."body") BETWEEN 1 AND 20000)
);
--> statement-breakpoint
CREATE TABLE "question_author_links" (
	"question_id" uuid PRIMARY KEY NOT NULL,
	"sealed" text NOT NULL,
	CONSTRAINT "question_author_links_sealed" CHECK ("question_author_links"."sealed" ~ '^q1\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{1,200}$')
);
--> statement-breakpoint
CREATE TABLE "question_notifications" (
	"question_id" uuid PRIMARY KEY NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	"lease_until" timestamp with time zone,
	CONSTRAINT "question_notifications_attempts" CHECK ("question_notifications"."attempts" >= 0),
	CONSTRAINT "question_notifications_released" CHECK ("question_notifications"."released_at" IS NOT NULL OR ("question_notifications"."attempts" = 0 AND "question_notifications"."lease_until" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "question_topics" (
	"id" uuid PRIMARY KEY NOT NULL,
	"title" jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "question_topics_title_text" CHECK (jsonb_typeof("question_topics"."title") = 'object' AND (coalesce("question_topics"."title" ->> 'ru', '') ~ '[^[:space:]]' OR coalesce("question_topics"."title" ->> 'ce', '') ~ '[^[:space:]]' OR coalesce("question_topics"."title" ->> 'ar', '') ~ '[^[:space:]]'))
);
--> statement-breakpoint
CREATE TABLE "questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"body" text NOT NULL,
	"status" "question_status" DEFAULT 'new' NOT NULL,
	"answer_id" uuid,
	"author_lookup" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('hour', now(), 'UTC') NOT NULL,
	CONSTRAINT "questions_body" CHECK ("questions"."body" = btrim("questions"."body", E' \t\n\r\f\x0B') AND char_length("questions"."body") BETWEEN 15 AND 2000),
	CONSTRAINT "questions_answered" CHECK (("questions"."status" = 'answered') = ("questions"."answer_id" IS NOT NULL)),
	CONSTRAINT "questions_author_lookup" CHECK ("questions"."author_lookup" ~ '^[A-Za-z0-9_-]{43}$'),
	CONSTRAINT "questions_created_hour" CHECK ("questions"."created_at" = date_trunc('hour', "questions"."created_at", 'UTC'))
);
--> statement-breakpoint
ALTER TABLE "answers" ADD CONSTRAINT "answers_topic_id_question_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."question_topics"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answers" ADD CONSTRAINT "answers_verified_by_users_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_author_links" ADD CONSTRAINT "question_author_links_question_id_questions_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."questions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_notifications" ADD CONSTRAINT "question_notifications_question_id_questions_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."questions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "questions" ADD CONSTRAINT "questions_answer_id_answers_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."answers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "answers_number_uq" ON "answers" USING btree ("number");--> statement-breakpoint
CREATE INDEX "answers_feed_idx" ON "answers" USING btree ("visibility","published_at");--> statement-breakpoint
CREATE INDEX "answers_topic_idx" ON "answers" USING btree ("topic_id");--> statement-breakpoint
CREATE INDEX "answers_search_idx" ON "answers" USING gin ("search_text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "answers_question_search_idx" ON "answers" USING gin ("question_search" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "question_notifications_due_idx" ON "question_notifications" USING btree ("next_attempt_at");--> statement-breakpoint
CREATE INDEX "questions_inbox_idx" ON "questions" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "questions_author_idx" ON "questions" USING btree ("author_lookup");--> statement-breakpoint
CREATE INDEX "questions_answer_idx" ON "questions" USING btree ("answer_id");--> statement-breakpoint
-- ── Ниже написано вручную (ADR 0005, 0018) ──────────────────────────────────
-- Номер ответа (№ 1024, адрес /q/1024) выдаёт база при первой публикации.
-- Он не меняется и не достаётся другому ответу, даже если этот снят с публикации.
CREATE SEQUENCE answer_number_seq AS integer START 1 OWNED BY answers.number;
--> statement-breakpoint
CREATE FUNCTION answers_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- Ответ пишет и меняет только преподаватель; каждое изменение подтверждается заново.
  IF TG_OP = 'UPDATE' AND NEW.verified_at IS NOT DISTINCT FROM OLD.verified_at THEN
    RAISE EXCEPTION 'answers: every change must be verified again'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT is_active_teacher(NEW.verified_by) THEN
    RAISE EXCEPTION 'answers: only a teacher can write answers'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.number IS NOT NULL THEN
    RAISE EXCEPTION 'answers: the number is assigned by the database'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.number IS DISTINCT FROM OLD.number THEN
    RAISE EXCEPTION 'answers: the number never changes'
      USING ERRCODE = 'check_violation';
  END IF;
  -- Дату первой публикации тоже ставит база.
  IF TG_OP = 'INSERT' THEN
    NEW.published_at := NULL;
  ELSE
    NEW.published_at := OLD.published_at;
  END IF;
  IF NEW.visibility = 'public' THEN
    NEW.number := coalesce(NEW.number, nextval('answer_number_seq'));
    NEW.published_at := coalesce(NEW.published_at, now());
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- Тема — не содержание ответа: её снимает и удаление темы (ON DELETE SET NULL),
-- поэтому topic_id в списке нет. Остальные столбцы ответа — под охраной.
CREATE TRIGGER answers_guard
  BEFORE INSERT OR UPDATE OF visibility, question_text, body, verified_by, verified_at, number, published_at
  ON answers
  FOR EACH ROW EXECUTE FUNCTION answers_guard();
--> statement-breakpoint
CREATE FUNCTION questions_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (NEW.body IS DISTINCT FROM OLD.body
          OR NEW.author_lookup IS DISTINCT FROM OLD.author_lookup
          OR NEW.created_at IS DISTINCT FROM OLD.created_at) THEN
    RAISE EXCEPTION 'questions: the text, the author tag and the time never change'
      USING ERRCODE = 'check_violation';
  END IF;
  -- Ответ, который ни разу не публиковался (личный), принадлежит одному вопросу:
  -- иначе автор другого вопроса увидел бы чужой вопрос в «Мои вопросы».
  IF NEW.answer_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.answer_id IS DISTINCT FROM OLD.answer_id) THEN
    -- Два одновременных связывания с одним ответом идут по очереди. Пустое
    -- изменение, а не FOR UPDATE: при REPEATABLE READ вторая транзакция иначе
    -- проверила бы связи по старому снимку; так она получает ошибку 40001.
    UPDATE answers SET updated_at = updated_at WHERE id = NEW.answer_id;
    IF EXISTS (SELECT 1 FROM answers a WHERE a.id = NEW.answer_id AND a.number IS NULL)
       AND EXISTS (SELECT 1 FROM questions q
                   WHERE q.answer_id = NEW.answer_id AND q.id <> NEW.id) THEN
      RAISE EXCEPTION 'questions: a private answer belongs to one question'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER questions_guard
  BEFORE INSERT OR UPDATE ON questions
  FOR EACH ROW EXECUTE FUNCTION questions_guard();
--> statement-breakpoint
-- Конверт «вопрос → автор» не меняется: его можно только удалить (после письма).
CREATE FUNCTION question_author_links_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'question_author_links: a link never changes'
    USING ERRCODE = 'check_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER question_author_links_immutable
  BEFORE UPDATE ON question_author_links
  FOR EACH ROW EXECUTE FUNCTION question_author_links_immutable();
--> statement-breakpoint
-- Приём вопросов теперь в site_settings «questions.intake»: открыт или закрыт до даты.
DELETE FROM feature_flags WHERE key = 'questions_intake';
