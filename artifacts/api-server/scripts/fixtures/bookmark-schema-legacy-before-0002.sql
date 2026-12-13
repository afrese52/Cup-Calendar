-- Legacy bookmark schema: users were resolved through profiles and events
-- had to exist in the Fortnite events table.
CREATE SCHEMA auth;
CREATE TABLE auth.users (id UUID PRIMARY KEY);
CREATE FUNCTION auth.uid()
RETURNS UUID
LANGUAGE sql
STABLE
AS $$
    SELECT NULLIF(current_setting('request.jwt.claim.sub', TRUE), '')::UUID
$$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated;
    END IF;
END;
$$;

GRANT USAGE ON SCHEMA auth TO anon, authenticated;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated;

CREATE TABLE public.user_profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL
);

CREATE TABLE public.fortnite_events (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL
);

CREATE TABLE public.user_event_bookmarks (
    user_id UUID NOT NULL,
    event_id TEXT NOT NULL,
    is_favorite BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (user_id, event_id),
    CONSTRAINT bookmark_owner_legacy_profile_constraint
        FOREIGN KEY (user_id) REFERENCES public.user_profiles(id) ON DELETE CASCADE,
    CONSTRAINT bookmark_legacy_event_link_constraint
        FOREIGN KEY (event_id) REFERENCES public.fortnite_events(id) ON DELETE CASCADE
);

INSERT INTO auth.users (id) VALUES
    ('10000000-0000-0000-0000-000000000001'),
    ('20000000-0000-0000-0000-000000000002');

INSERT INTO public.user_profiles (id, display_name) VALUES
    ('10000000-0000-0000-0000-000000000001', 'Erstes Konto'),
    ('20000000-0000-0000-0000-000000000002', 'Zweites Konto');

-- Both event IDs are deleted and re-imported by the regression test:
-- legacy-event-one is favorited, while legacy-event-two is explicitly unfavorited.
INSERT INTO public.fortnite_events (id, title) VALUES
    ('legacy-event-one', 'Älteres Turnier'),
    ('legacy-event-two', 'Weiteres älteres Turnier');

INSERT INTO public.user_event_bookmarks (user_id, event_id, is_favorite) VALUES
    ('10000000-0000-0000-0000-000000000001', 'legacy-event-one', TRUE),
    ('20000000-0000-0000-0000-000000000002', 'legacy-event-two', FALSE);
