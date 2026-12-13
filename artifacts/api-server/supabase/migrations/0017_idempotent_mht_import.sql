ALTER FUNCTION public.commit_mht_import(JSONB, JSONB)
    RENAME TO commit_mht_import_without_idempotency;

REVOKE ALL ON FUNCTION public.commit_mht_import_without_idempotency(JSONB, JSONB)
    FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.admin_import_idempotency (
    admin_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    idempotency_key TEXT NOT NULL
        CHECK (pg_catalog.length(idempotency_key) BETWEEN 1 AND 128),
    inserted_count INTEGER NOT NULL CHECK (inserted_count >= 0),
    updated_count INTEGER NOT NULL CHECK (updated_count >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (admin_user_id, idempotency_key)
);

ALTER TABLE public.admin_import_idempotency ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_import_idempotency FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.commit_mht_import(
    p_events JSONB,
    p_history JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_admin_user_id UUID;
    v_idempotency_key TEXT;
    v_inserted_count INTEGER;
    v_updated_count INTEGER;
    v_result JSONB;
BEGIN
    IF pg_catalog.jsonb_typeof(p_history) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Importhistorie ist ungültig';
    END IF;

    v_idempotency_key := NULLIF(p_history ->> 'idempotency_key', '');
    IF v_idempotency_key IS NULL THEN
        RETURN public.commit_mht_import_without_idempotency(p_events, p_history);
    END IF;

    v_admin_user_id := (p_history ->> 'admin_user_id')::UUID;
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(v_admin_user_id::TEXT || ':' || v_idempotency_key, 0)
    );

    SELECT inserted_count, updated_count
    INTO v_inserted_count, v_updated_count
    FROM public.admin_import_idempotency
    WHERE admin_user_id = v_admin_user_id
      AND idempotency_key = v_idempotency_key;

    IF FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
            'inserted_count', v_inserted_count,
            'updated_count', v_updated_count
        );
    END IF;

    v_result := public.commit_mht_import_without_idempotency(p_events, p_history);
    v_inserted_count := (v_result ->> 'inserted_count')::INTEGER;
    v_updated_count := (v_result ->> 'updated_count')::INTEGER;

    INSERT INTO public.admin_import_idempotency (
        admin_user_id,
        idempotency_key,
        inserted_count,
        updated_count
    )
    VALUES (
        v_admin_user_id,
        v_idempotency_key,
        v_inserted_count,
        v_updated_count
    );

    RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.commit_mht_import(JSONB, JSONB)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_mht_import(JSONB, JSONB)
    TO service_role;
