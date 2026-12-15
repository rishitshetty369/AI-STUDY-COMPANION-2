/*
# Create exam_prep table

1. New Tables
- `exam_prep`: stores generated exam preparation material for a document.
  - `document_id` (uuid, FK to documents, cascade delete)
  - `prep_type` (two_mark | five_mark | important_questions | formula_sheet | quick_revision)
  - `title` (text)
  - `content` (text, markdown-formatted generated material)

2. Security
- RLS enabled; owner-scoped via user_id (default auth.uid()).
- Grants: authenticated SELECT/INSERT/DELETE (materials are regenerated, not
  edited); service_role full for the server function.
*/

CREATE TABLE IF NOT EXISTS exam_prep (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  prep_type text NOT NULL CHECK (prep_type IN ('two_mark','five_mark','important_questions','formula_sheet','quick_revision')),
  title text,
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE exam_prep ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, DELETE ON exam_prep TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON exam_prep TO service_role;

DROP POLICY IF EXISTS "select_own_exam_prep" ON exam_prep;
CREATE POLICY "select_own_exam_prep" ON exam_prep
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "insert_own_exam_prep" ON exam_prep
;
CREATE POLICY "insert_own_exam_prep" ON exam_prep
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "delete_own_exam_prep" ON exam_prep;
CREATE POLICY "delete_own_exam_prep" ON exam_prep
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

CREATE INDEX IF NOT EXISTS idx_exam_prep_document ON exam_prep (document_id);
CREATE INDEX IF NOT EXISTS idx_exam_prep_user ON exam_prep (user_id, created_at DESC);
