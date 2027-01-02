-- Правила целостности, которые нельзя выразить простым CHECK.
-- Они дублируют проверки сервисного слоя: даже ошибка в коде не даст их нарушить.

-- 1. Опубликовать материал может только преподаватель (verified_by с ролью teacher).
--    Роль admin этого права не имеет (раздел «Неизменные правила ИИ» мастер-промта).
CREATE FUNCTION is_active_teacher(user_id uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM users u WHERE u.id = user_id AND u.role = 'teacher' AND u.deleted_at IS NULL)
$$;
--> statement-breakpoint
CREATE FUNCTION content_items_teacher_verification() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.verified_by IS NOT NULL
     AND (TG_OP = 'INSERT'
          OR OLD.verified_by IS DISTINCT FROM NEW.verified_by
          OR (NEW.status = 'published' AND OLD.status IS DISTINCT FROM 'published'))
     AND NOT is_active_teacher(NEW.verified_by) THEN
    RAISE EXCEPTION 'only a teacher can verify or publish content_items'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER content_items_teacher_verification
  BEFORE INSERT OR UPDATE OF status, verified_by ON content_items
  FOR EACH ROW EXECUTE FUNCTION content_items_teacher_verification();
--> statement-breakpoint
CREATE FUNCTION chapters_teacher_verification() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.verified_by IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.verified_by IS DISTINCT FROM NEW.verified_by)
     AND NOT is_active_teacher(NEW.verified_by) THEN
    RAISE EXCEPTION 'only a teacher can verify chapters'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER chapters_teacher_verification
  BEFORE INSERT OR UPDATE OF verified_by ON chapters
  FOR EACH ROW EXECUTE FUNCTION chapters_teacher_verification();
--> statement-breakpoint

-- 2. Журнал действий только дополняется.
CREATE FUNCTION forbid_audit_log_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = 'insufficient_privilege';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_audit_log_change();
--> statement-breakpoint
CREATE TRIGGER audit_log_no_truncate
  BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_audit_log_change();
--> statement-breakpoint

-- 3. Видимых вкладок нижней панели от 3 до 5 и ровно одна по умолчанию.
--    Проверка отложена до конца транзакции, чтобы можно было менять порядок и видимость пачкой.
CREATE FUNCTION check_nav_items() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  visible_count integer;
  default_count integer;
BEGIN
  SELECT count(*) FILTER (WHERE visible), count(*) FILTER (WHERE is_default)
    INTO visible_count, default_count FROM nav_items;
  IF visible_count NOT BETWEEN 3 AND 5 THEN
    RAISE EXCEPTION 'nav_items: visible tabs must be 3..5, got %', visible_count
      USING ERRCODE = 'check_violation';
  END IF;
  IF default_count <> 1 THEN
    RAISE EXCEPTION 'nav_items: exactly one default tab required, got %', default_count
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER nav_items_limits
  AFTER INSERT OR UPDATE OR DELETE ON nav_items
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_nav_items();
