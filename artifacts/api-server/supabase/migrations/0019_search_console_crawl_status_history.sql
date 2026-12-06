CREATE TABLE IF NOT EXISTS public.search_console_crawl_status_history (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    page_url TEXT NOT NULL,
    verdict TEXT,
    coverage_state TEXT,
    robots_txt_state TEXT,
    indexing_state TEXT,
    page_fetch_state TEXT,
    observed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS search_console_crawl_status_history_page_observed_idx
    ON public.search_console_crawl_status_history (page_url, observed_at, id);

ALTER TABLE public.search_console_crawl_status_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.search_console_crawl_status_history FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.search_console_crawl_status_history TO service_role;
