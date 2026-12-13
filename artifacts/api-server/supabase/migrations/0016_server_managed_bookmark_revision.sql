CREATE OR REPLACE FUNCTION public.set_user_event_bookmark_server_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    NEW.updated_at := pg_catalog.clock_timestamp();

    IF TG_OP = 'INSERT' THEN
        NEW.revision := 1;
    ELSE
        NEW.revision := OLD.revision + 1;
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_user_event_bookmark_server_fields()
    FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS user_event_bookmarks_set_server_fields
    ON public.user_event_bookmarks;

CREATE TRIGGER user_event_bookmarks_set_server_fields
    BEFORE INSERT OR UPDATE ON public.user_event_bookmarks
    FOR EACH ROW
    EXECUTE FUNCTION public.set_user_event_bookmark_server_fields();

CREATE OR REPLACE FUNCTION public.sync_user_event_bookmark(
    p_event_id TEXT,
    p_is_favorite BOOLEAN,
    p_updated_at TIMESTAMPTZ
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
    IF (SELECT auth.uid()) IS NULL THEN
        RAISE EXCEPTION 'Authentication is required to sync bookmarks';
    END IF;

    -- Keep p_updated_at for RPC compatibility. The trigger assigns the
    -- authoritative revision and timestamp for every insert or update.
    INSERT INTO public.user_event_bookmarks (user_id, event_id, is_favorite)
    VALUES ((SELECT auth.uid()), p_event_id, p_is_favorite)
    ON CONFLICT (user_id, event_id) DO UPDATE
    SET is_favorite = EXCLUDED.is_favorite;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_user_event_bookmark(TEXT, BOOLEAN, TIMESTAMPTZ)
    FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_user_event_bookmark(TEXT, BOOLEAN, TIMESTAMPTZ)
    TO authenticated;
