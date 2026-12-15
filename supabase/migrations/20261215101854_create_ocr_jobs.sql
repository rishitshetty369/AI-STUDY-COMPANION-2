/*
# Create ocr_jobs table

1. New Tables
- `ocr_jobs`: tracks Sarvam Document AI Parse jobs for uploaded documents.
  - `document_id` (uuid, FK to documents, cascade delete)
  - `job_id` (text, Sarvam job identifier)
  - `status` (text: submitted / running / completed / failed)
  - `created_at`, `updated_at` (timestamps)

2. Security
- RLS enabled. Owner-scoped through the parent document (EXISTS check on
  documents.user_id = auth.uid()). service_role has full access since edge
  functions create and update these rows server-side.
*/

CREATE TABLE IF NOT EXISTS ocr_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  job_id text NOT NULL,
  status text NOT NULL DEFAULT 'submitted'
    CHECK (status IN ('submitted', 'running', 'completed', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id)
);

ALTER TABLE ocr_jobs ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON ocr_jobs TO service_role;

DROP POLICY IF EXISTS "select_own_ocr_jobs" ON ocr_jobs;
CREATE POLICY "select_own_ocr_jobs" ON ocr_jobs
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = ocr_jobs.document_id AND d.user_id = auth.uid()
    )
  );

CREATE INDEX IF NOT EXISTS idx_ocr_jobs_document ON ocr_jobs (document_id);
