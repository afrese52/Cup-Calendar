-- DELETE payloads use the replica identity. The composite bookmark key would
-- disclose both user_id and event_id to subscribers for cascading deletes.
ALTER TABLE public.user_event_bookmarks
    ADD COLUMN IF NOT EXISTS realtime_id UUID;

UPDATE public.user_event_bookmarks
SET realtime_id = gen_random_uuid()
WHERE realtime_id IS NULL;

ALTER TABLE public.user_event_bookmarks
    ALTER COLUMN realtime_id SET DEFAULT gen_random_uuid(),
    ALTER COLUMN realtime_id SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS user_event_bookmarks_realtime_id_key
    ON public.user_event_bookmarks (realtime_id);

ALTER TABLE public.user_event_bookmarks
    REPLICA IDENTITY USING INDEX user_event_bookmarks_realtime_id_key;
