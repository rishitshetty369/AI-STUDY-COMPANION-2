/*
# Fix match_document_chunks vector parameter handling

The query embedding arrives from the client as a JSON-encoded array string.
Cast it through btrim to strip surrounding quotes before casting to vector.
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
LANGUAGE sql
STABLE
AS $$
  SELECT
    c.id,
    c.page_number,
    c.content,
    1 - (c.embedding <=> btrim($2::text, '"')::extensions.vector) AS similarity
  FROM document_chunks c
  WHERE c.document_id = p_document_id
    AND c.embedding IS NOT NULL
  ORDER BY c.embedding <=> btrim($2::text, '"')::extensions.vector
  LIMIT p_match_count;
$$;

REVOKE EXECUTE ON FUNCTION public.match_document_chunks(uuid, jsonb, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_document_chunks(uuid, jsonb, integer) TO authenticated, service_role;
