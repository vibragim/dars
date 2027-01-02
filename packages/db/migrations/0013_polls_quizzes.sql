CREATE TYPE "public"."post_status" AS ENUM('draft', 'published');--> statement-breakpoint
CREATE TABLE "poll_options" (
	"id" uuid PRIMARY KEY NOT NULL,
	"poll_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"text" text NOT NULL,
	CONSTRAINT "poll_options_position" CHECK ("poll_options"."position" BETWEEN 0 AND 9),
	CONSTRAINT "poll_options_text" CHECK ("poll_options"."text" = btrim("poll_options"."text", E' \t\n\r\f\x0B') AND char_length("poll_options"."text") BETWEEN 1 AND 200)
);
--> statement-breakpoint
CREATE TABLE "poll_votes" (
	"poll_id" uuid NOT NULL,
	"voter" text NOT NULL,
	"option_ids" uuid[] NOT NULL,
	CONSTRAINT "poll_votes_poll_id_voter_pk" PRIMARY KEY("poll_id","voter"),
	CONSTRAINT "poll_votes_voter" CHECK ("poll_votes"."voter" ~ '^[A-Za-z0-9_-]{43}$'),
	CONSTRAINT "poll_votes_choice" CHECK (cardinality("poll_votes"."option_ids") BETWEEN 1 AND 10)
);
--> statement-breakpoint
CREATE TABLE "polls" (
	"id" uuid PRIMARY KEY NOT NULL,
	"question" text NOT NULL,
	"multiple" boolean DEFAULT false NOT NULL,
	"status" "post_status" DEFAULT 'draft' NOT NULL,
	"content_item_id" uuid,
	"collection_id" uuid,
	"closes_at" timestamp with time zone,
	"voters" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"published_by" uuid,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "polls_question" CHECK ("polls"."question" = btrim("polls"."question", E' \t\n\r\f\x0B') AND char_length("polls"."question") BETWEEN 1 AND 300),
	CONSTRAINT "polls_one_place" CHECK ("polls"."content_item_id" IS NULL OR "polls"."collection_id" IS NULL),
	CONSTRAINT "polls_voters" CHECK ("polls"."voters" >= 0),
	CONSTRAINT "polls_published" CHECK ("polls"."status" = 'draft' OR "polls"."published_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "quiz_attempt_answers" (
	"attempt_id" uuid NOT NULL,
	"question_id" uuid NOT NULL,
	"option_ids" uuid[] NOT NULL,
	"correct" boolean NOT NULL,
	CONSTRAINT "quiz_attempt_answers_attempt_id_question_id_pk" PRIMARY KEY("attempt_id","question_id"),
	CONSTRAINT "quiz_attempt_answers_choice" CHECK (cardinality("quiz_attempt_answers"."option_ids") BETWEEN 1 AND 6)
);
--> statement-breakpoint
CREATE TABLE "quiz_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"quiz_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"score" smallint NOT NULL,
	"total" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quiz_attempts_total" CHECK ("quiz_attempts"."total" BETWEEN 1 AND 50),
	CONSTRAINT "quiz_attempts_score" CHECK ("quiz_attempts"."score" BETWEEN 0 AND "quiz_attempts"."total")
);
--> statement-breakpoint
CREATE TABLE "quiz_options" (
	"id" uuid PRIMARY KEY NOT NULL,
	"question_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"text" text NOT NULL,
	"correct" boolean DEFAULT false NOT NULL,
	CONSTRAINT "quiz_options_position" CHECK ("quiz_options"."position" BETWEEN 0 AND 5),
	CONSTRAINT "quiz_options_text" CHECK ("quiz_options"."text" = btrim("quiz_options"."text", E' \t\n\r\f\x0B') AND char_length("quiz_options"."text") BETWEEN 1 AND 300)
);
--> statement-breakpoint
CREATE TABLE "quiz_questions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"quiz_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"text" text NOT NULL,
	"explanation" text,
	CONSTRAINT "quiz_questions_position" CHECK ("quiz_questions"."position" BETWEEN 0 AND 49),
	CONSTRAINT "quiz_questions_text" CHECK ("quiz_questions"."text" = btrim("quiz_questions"."text", E' \t\n\r\f\x0B') AND char_length("quiz_questions"."text") BETWEEN 1 AND 1000),
	CONSTRAINT "quiz_questions_explanation" CHECK ("quiz_questions"."explanation" IS NULL OR ("quiz_questions"."explanation" = btrim("quiz_questions"."explanation", E' \t\n\r\f\x0B') AND char_length("quiz_questions"."explanation") BETWEEN 1 AND 2000))
);
--> statement-breakpoint
CREATE TABLE "quizzes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"intro" text,
	"status" "post_status" DEFAULT 'draft' NOT NULL,
	"content_item_id" uuid,
	"collection_id" uuid,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"published_by" uuid,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quizzes_title" CHECK ("quizzes"."title" = btrim("quizzes"."title", E' \t\n\r\f\x0B') AND char_length("quizzes"."title") BETWEEN 1 AND 200),
	CONSTRAINT "quizzes_intro" CHECK ("quizzes"."intro" IS NULL OR ("quizzes"."intro" = btrim("quizzes"."intro", E' \t\n\r\f\x0B') AND char_length("quizzes"."intro") BETWEEN 1 AND 2000)),
	CONSTRAINT "quizzes_one_place" CHECK ("quizzes"."content_item_id" IS NULL OR "quizzes"."collection_id" IS NULL),
	CONSTRAINT "quizzes_attempts" CHECK ("quizzes"."attempts" >= 0),
	CONSTRAINT "quizzes_published" CHECK ("quizzes"."status" = 'draft' OR "quizzes"."published_at" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "poll_options" ADD CONSTRAINT "poll_options_poll_id_polls_id_fk" FOREIGN KEY ("poll_id") REFERENCES "public"."polls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "poll_votes" ADD CONSTRAINT "poll_votes_poll_id_polls_id_fk" FOREIGN KEY ("poll_id") REFERENCES "public"."polls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "polls" ADD CONSTRAINT "polls_content_item_id_content_items_id_fk" FOREIGN KEY ("content_item_id") REFERENCES "public"."content_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "polls" ADD CONSTRAINT "polls_collection_id_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "polls" ADD CONSTRAINT "polls_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "polls" ADD CONSTRAINT "polls_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quiz_attempt_answers" ADD CONSTRAINT "quiz_attempt_answers_attempt_id_quiz_attempts_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."quiz_attempts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quiz_attempt_answers" ADD CONSTRAINT "quiz_attempt_answers_question_id_quiz_questions_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."quiz_questions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quiz_attempts" ADD CONSTRAINT "quiz_attempts_quiz_id_quizzes_id_fk" FOREIGN KEY ("quiz_id") REFERENCES "public"."quizzes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quiz_attempts" ADD CONSTRAINT "quiz_attempts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quiz_options" ADD CONSTRAINT "quiz_options_question_id_quiz_questions_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."quiz_questions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quiz_questions" ADD CONSTRAINT "quiz_questions_quiz_id_quizzes_id_fk" FOREIGN KEY ("quiz_id") REFERENCES "public"."quizzes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quizzes" ADD CONSTRAINT "quizzes_content_item_id_content_items_id_fk" FOREIGN KEY ("content_item_id") REFERENCES "public"."content_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quizzes" ADD CONSTRAINT "quizzes_collection_id_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quizzes" ADD CONSTRAINT "quizzes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quizzes" ADD CONSTRAINT "quizzes_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "poll_options_position_uq" ON "poll_options" USING btree ("poll_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "poll_options_text_uq" ON "poll_options" USING btree ("poll_id",lower("text"));--> statement-breakpoint
CREATE INDEX "polls_feed_idx" ON "polls" USING btree ("status","published_at");--> statement-breakpoint
CREATE INDEX "polls_lesson_idx" ON "polls" USING btree ("content_item_id");--> statement-breakpoint
CREATE INDEX "polls_collection_idx" ON "polls" USING btree ("collection_id");--> statement-breakpoint
CREATE INDEX "quiz_attempt_answers_question_idx" ON "quiz_attempt_answers" USING btree ("question_id");--> statement-breakpoint
CREATE INDEX "quiz_attempts_user_idx" ON "quiz_attempts" USING btree ("user_id","quiz_id","created_at");--> statement-breakpoint
CREATE INDEX "quiz_attempts_quiz_idx" ON "quiz_attempts" USING btree ("quiz_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quiz_options_position_uq" ON "quiz_options" USING btree ("question_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "quiz_options_text_uq" ON "quiz_options" USING btree ("question_id",lower("text"));--> statement-breakpoint
CREATE UNIQUE INDEX "quiz_questions_position_uq" ON "quiz_questions" USING btree ("quiz_id","position");--> statement-breakpoint
CREATE INDEX "quizzes_feed_idx" ON "quizzes" USING btree ("status","published_at");--> statement-breakpoint
CREATE INDEX "quizzes_lesson_idx" ON "quizzes" USING btree ("content_item_id");--> statement-breakpoint
CREATE INDEX "quizzes_collection_idx" ON "quizzes" USING btree ("collection_id");--> statement-breakpoint
-- ── Ниже написано вручную (ADR 0005, 0019) ──────────────────────────────────
-- Действующий член команды с одной из ролей: не удалён и не заблокирован.
CREATE FUNCTION is_active_role(user_id uuid, roles role[]) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM users u
    WHERE u.id = user_id AND u.role = ANY (roles) AND u.status = 'active' AND u.deleted_at IS NULL)
$$;
--> statement-breakpoint
-- Опрос создаётся черновиком; публикуют преподаватель и редактор, нужно два
-- варианта. У опубликованного опроса вопрос и варианты не меняются, а с голосами
-- он не уходит обратно в черновики. Число голосов и дату публикации ставит база.
-- Снятый с публикации опрос забывает, кто публиковал: снова опубликовать можно,
-- только назвав публикующего заново.
CREATE FUNCTION polls_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'polls: a poll is created as a draft' USING ERRCODE = 'check_violation';
    END IF;
    NEW.voters := 0;
    NEW.published_at := NULL;
    RETURN NEW;
  END IF;
  -- счётчик меняет только триггер голосов (он вызывает этот триггер вложенно)
  IF NEW.voters IS DISTINCT FROM OLD.voters AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'polls: voters are counted by the database' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'published' AND OLD.status = 'draft' THEN
    IF NOT is_active_role(NEW.published_by, ARRAY['teacher', 'editor']::role[]) THEN
      RAISE EXCEPTION 'polls: only a teacher or an editor publishes a poll'
        USING ERRCODE = 'check_violation';
    END IF;
    IF (SELECT count(*) FROM poll_options o WHERE o.poll_id = NEW.id) < 2 THEN
      RAISE EXCEPTION 'polls: a poll needs at least two options' USING ERRCODE = 'check_violation';
    END IF;
    NEW.published_at := now();
  ELSE
    NEW.published_at := OLD.published_at;
  END IF;
  IF OLD.status = 'published' THEN
    IF NEW.status = 'draft' AND OLD.voters > 0 THEN
      RAISE EXCEPTION 'polls: a poll with votes stays published' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.status = 'draft' THEN
      NEW.published_by := NULL;
    END IF;
    IF NEW.question IS DISTINCT FROM OLD.question OR NEW.multiple IS DISTINCT FROM OLD.multiple THEN
      RAISE EXCEPTION 'polls: a published poll does not change' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER polls_guard
  BEFORE INSERT OR UPDATE ON polls
  FOR EACH ROW EXECUTE FUNCTION polls_guard();
--> statement-breakpoint
-- Варианты меняются только у черновика. Строку опроса триггер трогает пустым
-- изменением: правка вариантов и публикация идут по очереди, а при REPEATABLE
-- READ вторая из них получает ошибку сериализации (40001), а не старый снимок.
CREATE FUNCTION poll_options_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  poll uuid;
  state post_status;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.poll_id <> OLD.poll_id THEN
    RAISE EXCEPTION 'poll_options: an option stays in its poll' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN poll := OLD.poll_id; ELSE poll := NEW.poll_id; END IF;
  UPDATE polls SET updated_at = updated_at WHERE id = poll RETURNING status INTO state;
  -- опроса нет: его удаляют вместе с вариантами
  IF FOUND AND state = 'published' THEN
    RAISE EXCEPTION 'poll_options: a published poll keeps its options'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER poll_options_guard
  BEFORE INSERT OR UPDATE OR DELETE ON poll_options
  FOR EACH ROW EXECUTE FUNCTION poll_options_guard();
--> statement-breakpoint
-- Голос — только в открытом опросе, варианты этого опроса без повторов, в обычном
-- опросе один. Новый голос сразу прибавляется к счётчику: это же изменение строки
-- опроса ставит голоса и снятие с публикации в очередь. Голос можно изменить, но
-- не отозвать: он уходит только вместе с опросом.
CREATE FUNCTION poll_votes_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  many boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM polls p WHERE p.id = OLD.poll_id) THEN
      RAISE EXCEPTION 'poll_votes: a vote is not withdrawn' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.poll_id <> OLD.poll_id OR NEW.voter <> OLD.voter) THEN
    RAISE EXCEPTION 'poll_votes: a vote stays with its poll and voter'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    UPDATE polls p SET voters = p.voters + 1
     WHERE p.id = NEW.poll_id AND p.status = 'published'
       AND (p.closes_at IS NULL OR p.closes_at > now())
    RETURNING p.multiple INTO many;
  ELSE
    SELECT p.multiple INTO many FROM polls p
     WHERE p.id = NEW.poll_id AND p.status = 'published'
       AND (p.closes_at IS NULL OR p.closes_at > now())
       FOR SHARE;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'poll_votes: the poll is not open' USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT count(DISTINCT o) FROM unnest(NEW.option_ids) o) <> cardinality(NEW.option_ids)
     OR EXISTS (SELECT 1 FROM unnest(NEW.option_ids) o
                WHERE NOT EXISTS (SELECT 1 FROM poll_options po
                                  WHERE po.id = o AND po.poll_id = NEW.poll_id)) THEN
    RAISE EXCEPTION 'poll_votes: options of this poll, once each' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT many AND cardinality(NEW.option_ids) <> 1 THEN
    RAISE EXCEPTION 'poll_votes: this poll takes one option' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER poll_votes_guard
  BEFORE INSERT OR UPDATE OR DELETE ON poll_votes
  FOR EACH ROW EXECUTE FUNCTION poll_votes_guard();
--> statement-breakpoint
-- Тест создаётся черновиком; публикует только преподаватель, и у каждого вопроса
-- должно быть два варианта и хотя бы один верный. Тест, который проходили, не
-- уходит обратно в черновики. Число попыток и дату публикации ставит база.
-- Снятый с публикации тест забывает, кто публиковал.
CREATE FUNCTION quizzes_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'quizzes: a quiz is created as a draft' USING ERRCODE = 'check_violation';
    END IF;
    NEW.attempts := 0;
    NEW.published_at := NULL;
    RETURN NEW;
  END IF;
  IF NEW.attempts IS DISTINCT FROM OLD.attempts AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'quizzes: attempts are counted by the database'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'published' AND OLD.status = 'draft' THEN
    IF NOT is_active_role(NEW.published_by, ARRAY['teacher']::role[]) THEN
      RAISE EXCEPTION 'quizzes: only a teacher publishes a quiz' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM quiz_questions q WHERE q.quiz_id = NEW.id)
       OR EXISTS (
         SELECT 1 FROM quiz_questions q
         WHERE q.quiz_id = NEW.id
           AND ((SELECT count(*) FROM quiz_options o WHERE o.question_id = q.id) < 2
                OR NOT EXISTS (SELECT 1 FROM quiz_options o WHERE o.question_id = q.id AND o.correct))) THEN
      RAISE EXCEPTION 'quizzes: every question needs two options and a correct one'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.published_at := now();
  ELSE
    NEW.published_at := OLD.published_at;
  END IF;
  IF OLD.status = 'published' AND NEW.status = 'draft' THEN
    IF OLD.attempts > 0 THEN
      RAISE EXCEPTION 'quizzes: a quiz that was taken stays published'
        USING ERRCODE = 'check_violation';
    END IF;
    NEW.published_by := NULL;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER quizzes_guard
  BEFORE INSERT OR UPDATE ON quizzes
  FOR EACH ROW EXECUTE FUNCTION quizzes_guard();
--> statement-breakpoint
-- У опубликованного теста вопросы не добавляются, не удаляются и не переставляются;
-- поправить можно текст и пояснение. Строку теста триггер трогает пустым
-- изменением (как у вариантов опроса): правка и публикация идут по очереди.
CREATE FUNCTION quiz_questions_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  quiz uuid;
  state post_status;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.quiz_id <> OLD.quiz_id THEN
    RAISE EXCEPTION 'quiz_questions: a question stays in its quiz' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN quiz := OLD.quiz_id; ELSE quiz := NEW.quiz_id; END IF;
  UPDATE quizzes SET updated_at = updated_at WHERE id = quiz RETURNING status INTO state;
  IF FOUND AND state = 'published'
     AND (TG_OP <> 'UPDATE' OR NEW.position <> OLD.position) THEN
    RAISE EXCEPTION 'quiz_questions: a published quiz keeps its questions; only the text can be corrected'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER quiz_questions_guard
  BEFORE INSERT OR UPDATE OR DELETE ON quiz_questions
  FOR EACH ROW EXECUTE FUNCTION quiz_questions_guard();
--> statement-breakpoint
-- У опубликованного теста варианты не добавляются, не удаляются, не переставляются,
-- и верный ответ не меняется; поправить можно только текст варианта.
CREATE FUNCTION quiz_options_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  question uuid;
  quiz uuid;
  state post_status;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.question_id <> OLD.question_id THEN
    RAISE EXCEPTION 'quiz_options: an option stays with its question'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN question := OLD.question_id; ELSE question := NEW.question_id; END IF;
  SELECT q.quiz_id INTO quiz FROM quiz_questions q WHERE q.id = question;
  -- вопроса нет: его удаляют вместе с вариантами
  IF FOUND THEN
    UPDATE quizzes SET updated_at = updated_at WHERE id = quiz RETURNING status INTO state;
    IF FOUND AND state = 'published'
       AND (TG_OP <> 'UPDATE' OR NEW.position <> OLD.position OR NEW.correct <> OLD.correct) THEN
      RAISE EXCEPTION 'quiz_options: a published quiz keeps its answers; only the text can be corrected'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER quiz_options_guard
  BEFORE INSERT OR UPDATE OR DELETE ON quiz_options
  FOR EACH ROW EXECUTE FUNCTION quiz_options_guard();
--> statement-breakpoint
-- Попытка — только у опубликованного теста, total — число его вопросов. Попытка
-- не меняется. Счётчик попыток ведёт база: новая прибавляется (это же изменение
-- ставит попытки и снятие с публикации в очередь), удалённая — вычитается.
CREATE FUNCTION quiz_attempts_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'quiz_attempts: an attempt never changes' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    UPDATE quizzes SET attempts = attempts - 1 WHERE id = OLD.quiz_id;
    RETURN OLD;
  END IF;
  UPDATE quizzes SET attempts = attempts + 1 WHERE id = NEW.quiz_id AND status = 'published';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'quiz_attempts: the quiz is not published' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.total <> (SELECT count(*) FROM quiz_questions q WHERE q.quiz_id = NEW.quiz_id) THEN
    RAISE EXCEPTION 'quiz_attempts: total is the number of questions'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER quiz_attempts_guard
  BEFORE INSERT OR UPDATE OR DELETE ON quiz_attempts
  FOR EACH ROW EXECUTE FUNCTION quiz_attempts_guard();
--> statement-breakpoint
-- При завершении транзакции: ответ на каждый вопрос есть, счёт — число верных.
CREATE FUNCTION quiz_attempts_complete() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  answered integer;
  right_answers integer;
BEGIN
  -- попытка ушла в той же транзакции (вместе с тестом или человеком)
  IF NOT EXISTS (SELECT 1 FROM quiz_attempts a WHERE a.id = NEW.id) THEN
    RETURN NULL;
  END IF;
  SELECT count(*), count(*) FILTER (WHERE x.correct) INTO answered, right_answers
    FROM quiz_attempt_answers x WHERE x.attempt_id = NEW.id;
  IF answered <> NEW.total OR right_answers <> NEW.score THEN
    RAISE EXCEPTION 'quiz_attempts: the score must match the answers'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER quiz_attempts_complete
  AFTER INSERT ON quiz_attempts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION quiz_attempts_complete();
--> statement-breakpoint
-- Ответ: вопрос из теста этой попытки, варианты этого вопроса без повторов.
-- Верно ли, решает база: выбраны ровно все верные варианты. Ответ не меняется
-- и не удаляется: уходит только вместе с попыткой или тестом (тогда одной из
-- этих строк уже нет).
CREATE FUNCTION quiz_attempt_answers_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  quiz uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM quiz_attempts a WHERE a.id = OLD.attempt_id)
       AND EXISTS (SELECT 1 FROM quiz_questions q WHERE q.id = OLD.question_id) THEN
      RAISE EXCEPTION 'quiz_attempt_answers: an answer never changes'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'quiz_attempt_answers: an answer never changes'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT a.quiz_id INTO quiz FROM quiz_attempts a WHERE a.id = NEW.attempt_id;
  IF NOT EXISTS (SELECT 1 FROM quiz_questions q WHERE q.id = NEW.question_id AND q.quiz_id = quiz) THEN
    RAISE EXCEPTION 'quiz_attempt_answers: the question is not from this quiz'
      USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT count(DISTINCT o) FROM unnest(NEW.option_ids) o) <> cardinality(NEW.option_ids)
     OR EXISTS (SELECT 1 FROM unnest(NEW.option_ids) o
                WHERE NOT EXISTS (SELECT 1 FROM quiz_options qo
                                  WHERE qo.id = o AND qo.question_id = NEW.question_id)) THEN
    RAISE EXCEPTION 'quiz_attempt_answers: options of this question, once each'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.correct := (SELECT coalesce(array_agg(qo.id ORDER BY qo.id), '{}')
                    FROM quiz_options qo WHERE qo.question_id = NEW.question_id AND qo.correct)
               = (SELECT array_agg(o ORDER BY o) FROM unnest(NEW.option_ids) o);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER quiz_attempt_answers_guard
  BEFORE INSERT OR UPDATE OR DELETE ON quiz_attempt_answers
  FOR EACH ROW EXECUTE FUNCTION quiz_attempt_answers_guard();
