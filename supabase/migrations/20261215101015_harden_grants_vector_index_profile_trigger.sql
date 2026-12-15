/*
# Hardening: revoke anon grants, vector index, profile auto-creation

1. Security
   - Revokes the platform's default blanket grants from the `anon` role on all
     app tables. The app requires sign-in, so only `authenticated` (and
     `service_role` for server functions) should hold privileges. RLS already
     blocked anon row access; this removes the unnecessary grants as well.
   - Revokes EXECUTE on the profile trigger function from PUBLIC/anon.

2. New objects
   - HNSW index on `document_chunks.embedding` for fast similarity search in
     the document Q&A (RAG) feature.
   - Trigger `on_auth_user_created`: when a student signs up, a matching row in
     `profiles` is created automatically (SECURITY DEFINER function owned by
     postgres, executable only by the owner; not callable as RPC).
*/

-- Revoke default anon grants (app requires sign-in; anon has no policies)
REVOKE ALL ON profiles, subjects, documents, document_pages, document_chunks,
  notes, chat_messages, quizzes, quiz_questions, quiz_attempts, audio_files
  FROM anon;

-- Fast approximate nearest-neighbor search for RAG retrieval
CREATE INDEX IF NOT EXISTS idx_document_chunks_embedding
  ON document_chunks USING hnsw (embedding extensions.vector_cosine_ops);

-- Auto-create a profile row for each new student account
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, display_name)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data ->> 'display_name', split_part(NEW.email, '@', 1))
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
