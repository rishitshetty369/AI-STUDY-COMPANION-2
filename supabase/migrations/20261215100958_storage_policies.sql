/*
# Storage policies for documents and audio buckets

1. Purpose
   Private buckets `documents` and `audio` were created. Files are stored under
   a folder named with the student's user id (`{user_id}/...`), so ownership is
   enforced by the folder prefix.

2. Security
   - Owners (authenticated, folder prefix = their user id) can upload, read,
     update and delete their own files.
   - service_role (used by server functions for OCR processing and audio
     generation) gets full access to both buckets.
   - No public/anon access. Buckets remain private; reads go through signed
     URLs or authenticated requests.
*/

DROP POLICY IF EXISTS "own uploads documents" ON storage.objects;
CREATE POLICY "own uploads documents" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'documents'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "own reads documents" ON storage.objects;
CREATE POLICY "own reads documents" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'documents'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "own updates documents" ON storage.objects;
CREATE POLICY "own updates documents" ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'documents'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'documents'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "own deletes documents" ON storage.objects;
CREATE POLICY "own deletes documents" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'documents'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "own uploads audio" ON storage.objects;
CREATE POLICY "own uploads audio" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'audio'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "own reads audio" ON storage.objects;
CREATE POLICY "own reads audio" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'audio'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "own updates audio" ON storage.objects;
CREATE POLICY "own updates audio" ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'audio'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'audio'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "own deletes audio" ON storage.objects;
CREATE POLICY "own deletes audio" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'audio'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- service_role for server-side processing (OCR, TTS)
DROP POLICY IF EXISTS "service full documents" ON storage.objects;
CREATE POLICY "service full documents" ON storage.objects
  FOR ALL TO service_role
  USING (bucket_id IN ('documents', 'audio'))
  WITH CHECK (bucket_id IN ('documents', 'audio'));
