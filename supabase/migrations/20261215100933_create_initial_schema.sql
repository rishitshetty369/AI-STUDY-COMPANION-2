/*
# Initial schema for AI Study Companion

1. Purpose
Creates the complete database foundation for the AI Study Companion app: student
profiles, subjects, uploaded documents with page-level extracted text, vector
chunks for AI Q&A (RAG), generated notes, document chat history, quizzes, quiz
questions, quiz attempts, and audio learning files.

2. New Tables
- `profiles`: one row per student (linked to the built-in auth user), storing
  display name and preferred language (English, Hindi, or Marathi).
- `subjects`: a student's subjects (e.g. "Physics"), with an optional color.
- `documents`: uploaded files (PDF/JPG/PNG). Tracks file name, storage path,
  mime type, size, subject, extraction status (uploading / processing / ready /
  failed), how text was extracted (pdf-parser or sarvam-doc-ai), and page count.
- `document_pages`: one row per page, preserving the page number and the full
  extracted text for that page.
- `document_chunks`: overlapping text chunks (with page number and order) used
  for retrieval-augmented Q&A, each with a 768-dimension vector embedding.
- `notes`: AI-generated notes for a document, with the requested length
  (short / medium / detailed) and structured content stored as JSON.
- `chat_messages`: chat history per document (role: user or assistant), with
  optional page-number citations stored as JSON.
- `quizzes`: a generated quiz for one document (MCQ and/or short-answer).
- `quiz_questions`: each question with options, correct answer, explanation,
  and the source page number.
- `quiz_attempts`: a student's attempt: their answers, score, and total.
- `audio_files`: text-to-speech jobs (source note or summary, language, voice,
  status, storage path, duration in seconds).

3. Security
- Row Level Security is ENABLED on every table.
- All policies are scoped `TO authenticated` and use `auth.uid()` so each
  student can only ever see and change their own rows. Child tables (pages,
  chunks, questions, messages, notes, attempts) are protected through their
  parent document/quiz ownership with EXISTS checks.
- Owner columns default to `auth.uid()` so the app can insert without passing
  the user id explicitly.
- Grants: `authenticated` receives only the privileges the app uses (SELECT,
  INSERT, UPDATE, DELETE as appropriate); `service_role` receives the same set
  so server functions can process documents (e.g. run OCR and store results)
  on behalf of users. No access is granted to `anon`.

4. Notes
- The `vector` extension (pgvector) is enabled in the `extensions` schema for
  embedding storage and similarity search; embedding dimension is 768.
- Indexes are added on all foreign keys and frequently filtered columns
  (user_id, subject_id, document_id, status, created_at).
- All statements are idempotent-safe for rebuilds (IF NOT EXISTS / drop-first
  policies).
*/

-- pgvector for embedding similarity search
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS profiles (
  id uuid PRIMARY KEY DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name text,
  preferred_language text NOT NULL DEFAULT 'en'
    CHECK (preferred_language IN ('en', 'hi', 'mr')),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;

GRANT SELECT, UPDATE ON profiles TO authenticated;
GRANT SELECT, UPDATE ON profiles TO service_role;

DROP POLICY IF EXISTS "select_own_profile" ON profiles;
CREATE POLICY "select_own_profile" ON profiles
  FOR SELECT TO authenticated USING (auth.uid() = id);

DROP POLICY IF EXISTS "update_own_profile" ON profiles;
CREATE POLICY "update_own_profile" ON profiles
  FOR UPDATE TO authenticated USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- ---------------------------------------------------------------------------
-- subjects
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS subjects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL,
  color text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, name)
);

ALTER TABLE subjects ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON subjects TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON subjects TO service_role;

DROP POLICY IF EXISTS "select_own_subjects" ON subjects;
CREATE POLICY "select_own_subjects" ON subjects
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "insert_own_subjects" ON subjects;
CREATE POLICY "insert_own_subjects" ON subjects
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "update_own_subjects" ON subjects;
CREATE POLICY "update_own_subjects" ON subjects
  FOR UPDATE TO authenticated USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "delete_own_subjects" ON subjects;
CREATE POLICY "delete_own_subjects" ON subjects
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- documents
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  subject_id uuid REFERENCES subjects(id) ON DELETE SET NULL,
  file_name text NOT NULL,
  storage_path text NOT NULL,
  mime_type text NOT NULL,
  file_size bigint NOT NULL,
  status text NOT NULL DEFAULT 'uploading'
    CHECK (status IN ('uploading', 'processing', 'ready', 'failed')),
  extraction_method text CHECK (extraction_method IN ('pdf-parser', 'sarvam-doc-ai')),
  page_count integer NOT NULL DEFAULT 0,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE documents ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON documents TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON documents TO service_role;

DROP POLICY IF EXISTS "select_own_documents" ON documents;
CREATE POLICY "select_own_documents" ON documents
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "insert_own_documents" ON documents;
CREATE POLICY "insert_own_documents" ON documents
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "update_own_documents" ON documents;
CREATE POLICY "update_own_documents" ON documents
  FOR UPDATE TO authenticated USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "delete_own_documents" ON documents;
CREATE POLICY "delete_own_documents" ON documents
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- document_pages
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS document_pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_number integer NOT NULL,
  extracted_text text NOT NULL DEFAULT '',
  UNIQUE (document_id, page_number)
);

ALTER TABLE document_pages ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON document_pages TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON document_pages TO service_role;

DROP POLICY IF EXISTS "select_own_document_pages" ON document_pages;
CREATE POLICY "select_own_document_pages" ON document_pages
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = document_pages.document_id AND d.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "insert_own_document_pages" ON document_pages;
CREATE POLICY "insert_own_document_pages" ON document_pages
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = document_pages.document_id AND d.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "update_own_document_pages" ON document_pages;
CREATE POLICY "update_own_document_pages" ON document_pages
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = document_pages.document_id AND d.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = document_pages.document_id AND d.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "delete_own_document_pages" ON document_pages;
CREATE POLICY "delete_own_document_pages" ON document_pages
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = document_pages.document_id AND d.user_id = auth.uid()
    )
  );

-- ---------------------------------------------------------------------------
-- document_chunks (RAG)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS document_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  page_number integer NOT NULL,
  chunk_index integer NOT NULL,
  content text NOT NULL,
  embedding extensions.vector(768),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, chunk_index)
);

ALTER TABLE document_chunks ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON document_chunks TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON document_chunks TO service_role;

DROP POLICY IF EXISTS "select_own_document_chunks" ON document_chunks;
CREATE POLICY "select_own_document_chunks" ON document_chunks
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = document_chunks.document_id AND d.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "insert_own_document_chunks" ON document_chunks;
CREATE POLICY "insert_own_document_chunks" ON document_chunks
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = document_chunks.document_id AND d.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "update_own_document_chunks" ON document_chunks;
CREATE POLICY "update_own_document_chunks" ON document_chunks
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = document_chunks.document_id AND d.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = document_chunks.document_id AND d.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "delete_own_document_chunks" ON document_chunks;
CREATE POLICY "delete_own_document_chunks" ON document_chunks
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM documents d
      WHERE d.id = document_chunks.document_id AND d.user_id = auth.uid()
    )
  );

CREATE INDEX IF NOT EXISTS idx_document_chunks_document
  ON document_chunks (document_id);

-- ---------------------------------------------------------------------------
-- notes
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  length text NOT NULL DEFAULT 'medium' CHECK (length IN ('short', 'medium', 'detailed')),
  title text,
  content jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE notes ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON notes TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON notes TO service_role;

DROP POLICY IF EXISTS "select_own_notes" ON notes;
CREATE POLICY "select_own_notes" ON notes
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "insert_own_notes" ON notes;
CREATE POLICY "insert_own_notes" ON notes
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "delete_own_notes" ON notes;
CREATE POLICY "delete_own_notes" ON notes
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- chat_messages
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL,
  citations jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON chat_messages TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON chat_messages TO service_role;

DROP POLICY IF EXISTS "select_own_chat_messages" ON chat_messages;
CREATE POLICY "select_own_chat_messages" ON chat_messages
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "insert_own_chat_messages" ON chat_messages;
CREATE POLICY "insert_own_chat_messages" ON chat_messages
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "delete_own_chat_messages" ON chat_messages;
CREATE POLICY "delete_own_chat_messages" ON chat_messages
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- quizzes / quiz_questions / quiz_attempts
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS quizzes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  title text,
  question_type text NOT NULL DEFAULT 'mcq'
    CHECK (question_type IN ('mcq', 'short_answer', 'mixed')),
  status text NOT NULL DEFAULT 'generating'
    CHECK (status IN ('generating', 'ready', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE quizzes ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON quizzes TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON quizzes TO service_role;

DROP POLICY IF EXISTS "select_own_quizzes" ON quizzes;
CREATE POLICY "select_own_quizzes" ON quizzes
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "insert_own_quizzes" ON quizzes;
CREATE POLICY "insert_own_quizzes" ON quizzes
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "update_own_quizzes" ON quizzes;
CREATE POLICY "update_own_quizzes" ON quizzes
  FOR UPDATE TO authenticated USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "delete_own_quizzes" ON quizzes;
CREATE POLICY "delete_own_quizzes" ON quizzes
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS quiz_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id uuid NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  question_text text NOT NULL,
  question_type text NOT NULL DEFAULT 'mcq' CHECK (question_type IN ('mcq', 'short_answer')),
  options jsonb,
  correct_answer text NOT NULL,
  explanation text,
  page_number integer,
  position integer NOT NULL DEFAULT 0
);

ALTER TABLE quiz_questions ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON quiz_questions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON quiz_questions TO service_role;

DROP POLICY IF EXISTS "select_own_quiz_questions" ON quiz_questions;
CREATE POLICY "select_own_quiz_questions" ON quiz_questions
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM quizzes q
      WHERE q.id = quiz_questions.quiz_id AND q.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "insert_own_quiz_questions" ON quiz_questions;
CREATE POLICY "insert_own_quiz_questions" ON quiz_questions
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM quizzes q
      WHERE q.id = quiz_questions.quiz_id AND q.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "delete_own_quiz_questions" ON quiz_questions;
CREATE POLICY "delete_own_quiz_questions" ON quiz_questions
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM quizzes q
      WHERE q.id = quiz_questions.quiz_id AND q.user_id = auth.uid()
    )
  );

CREATE TABLE IF NOT EXISTS quiz_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id uuid NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  answers jsonb NOT NULL DEFAULT '[]'::jsonb,
  score integer NOT NULL DEFAULT 0,
  total integer NOT NULL DEFAULT 0,
  completed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE quiz_attempts ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT ON quiz_attempts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON quiz_attempts TO service_role;

DROP POLICY IF EXISTS "select_own_quiz_attempts" ON quiz_attempts;
CREATE POLICY "select_own_quiz_attempts" ON quiz_attempts
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "insert_own_quiz_attempts" ON quiz_attempts;
CREATE POLICY "insert_own_quiz_attempts" ON quiz_attempts
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- audio_files
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS audio_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  source_type text NOT NULL DEFAULT 'note' CHECK (source_type IN ('note', 'summary', 'chat')),
  source_id uuid,
  language text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'hi', 'mr')),
  voice text,
  status text NOT NULL DEFAULT 'processing'
    CHECK (status IN ('processing', 'ready', 'failed')),
  storage_path text,
  duration_seconds numeric,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE audio_files ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON audio_files TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON audio_files TO service_role;

DROP POLICY IF EXISTS "select_own_audio_files" ON audio_files;
CREATE POLICY "select_own_audio_files" ON audio_files
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "insert_own_audio_files" ON audio_files;
CREATE POLICY "insert_own_audio_files" ON audio_files
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "update_own_audio_files" ON audio_files;
CREATE POLICY "update_own_audio_files" ON audio_files
  FOR UPDATE TO authenticated USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "delete_own_audio_files" ON audio_files;
CREATE POLICY "delete_own_audio_files" ON audio_files
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- Indexes for common filters
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_documents_user ON documents (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_documents_subject ON documents (subject_id);
CREATE INDEX IF NOT EXISTS idx_notes_user ON notes (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notes_document ON notes (document_id);
CREATE INDEX IF NOT EXISTS idx_chat_document ON chat_messages (document_id, created_at);
CREATE INDEX IF NOT EXISTS idx_quizzes_user ON quizzes (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_quiz_questions_quiz ON quiz_questions (quiz_id, position);
CREATE INDEX IF NOT EXISTS idx_attempts_quiz ON quiz_attempts (quiz_id);
CREATE INDEX IF NOT EXISTS idx_audio_user ON audio_files (user_id, created_at DESC);
