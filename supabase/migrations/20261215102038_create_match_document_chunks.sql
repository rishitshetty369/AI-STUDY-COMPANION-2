/*
# Create match_document_chunks function for RAG retrieval

1. New Functions
- `match_document_chunks(p_document_id uuid, p_query_embedding jsonb / vector, p_match_count int)`:
  Returns the top-N most semantically similar chunks for a query embedding,
  ordered by cosine distance. Used by the Chat with Documents feature.

2. Security
- SECURITY DEFINER is NOT used: the function runs with the caller's rights.
- EXECUTE revoked from PUBLIC/anon, granted to authenticated. Ownership is
  additionally verified in the calling server function, but RLS on
  document_chunks (EXISTS document where user_id = auth.uid()) also applies
  since the function does not bypass RLS.
- service_role granted EXECUTE because the study-ai edge function calls it
  after verifying document ownership.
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
    1 - (c.embedding <=> (CAST($2 AS jsonb)::text)::extensions.vector) AS similarity
  FROM document_chunks c
  WHERE c.document_id = p_document_id
    AND c.embedding IS NOT NULL
  ORDER BY c.embedding <=> (CAST($2 AS jsonb)::text)::extensions.vector
  LIMIT p_match_count;
$$;

REVOKE EXECUTE ON FUNCTION public.match_document_chunks(uuid, jsonb, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_document_chunks(uuid, jsonb, integer) TO authenticated, service_role;
