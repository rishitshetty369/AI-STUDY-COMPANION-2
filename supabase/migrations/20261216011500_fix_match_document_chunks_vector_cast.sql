/*
# Fix match_document_chunks vector cast and search_path

1. Problem
   - Passing a JSON-stringified vector to `p_query_embedding jsonb` turns it into
     a jsonb scalar string (`'"[...]"'`), whose `::text` retains surrounding
     quotes and fails `::extensions.vector` casting.
   - The `vector` extension and `<=>` operator live in the `extensions` schema,
     and the function lacked `SET search_path = public, extensions`.

2. Fix
   - Keep the existing signature `(uuid, jsonb, integer)` and `SECURITY INVOKER`
     behavior so all RLS policies and grants remain intact.
   - Set `search_path = public, extensions`.
   - Accept both jsonb arrays (`[...]`) and jsonb strings (`"[...]"`), unquoting
     with `#>> '{}'` when `jsonb_typeof` is `'string'`, then cast to
     `extensions.vector(768)`.
*/

CREATE OR REPLACE FUNCTION public.match_document_chunks(
  p_document_id uuid,
  p_query_embedding jsonb,
  p_match_count integer DEFAULT 5
)
RETURNS TABLE (
  id uuid,
  page_number integer,
  content text,
  similarity double precision
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, extensions
AS $$
DECLARE
  v_vec extensions.vector(768);
BEGIN
  IF p_query_embedding IS NULL THEN
    RETURN;
  END IF;

  IF jsonb_typeof(p_query_embedding) = 'string' THEN
    v_vec := (p_query_embedding #>> '{}')::extensions.vector(768);
  ELSE
    v_vec := (p_query_embedding::text)::extensions.vector(768);
  END IF;

  RETURN QUERY
  SELECT
    c.id,
    c.page_number,
    c.content,
    1 - (c.embedding <=> v_vec) AS similarity
  FROM public.document_chunks c
  WHERE c.document_id = p_document_id
    AND c.embedding IS NOT NULL
  ORDER BY c.embedding <=> v_vec
  LIMIT GREATEST(COALESCE(p_match_count, 5), 1);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.match_document_chunks(uuid, jsonb, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_document_chunks(uuid, jsonb, integer) TO authenticated, service_role;
