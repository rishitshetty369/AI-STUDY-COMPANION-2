export type NoteLength = 'short' | 'medium' | 'detailed';

export interface DocumentRow {
  id: string;
  subject_id: string | null;
  file_name: string;
  storage_path: string;
  mime_type: string;
  file_size: number;
  status: 'uploading' | 'processing' | 'ready' | 'failed';
  extraction_method: 'pdf-parser' | 'sarvam-doc-ai' | null;
  page_count: number;
  error_message: string | null;
  created_at: string;
  subjects?: { id: string; name: string; color: string | null } | null;
}

export interface SubjectRow {
  id: string;
  name: string;
  color: string | null;
}

export interface NoteRow {
  id: string;
  document_id: string;
  length: NoteLength;
  title: string | null;
  content: NoteContent;
  created_at: string;
}

export interface NoteContent {
  summary: string;
  short_notes: { heading: string; text: string }[];
  definitions: { term: string; definition: string }[];
  important_points: string[];
  formulas: { formula: string; explanation: string }[];
}

export interface ChatMessageRow {
  id: string;
  document_id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: number[] | null;
  created_at: string;
}

export interface QuizQuestionRow {
  id: string;
  question_text: string;
  question_type: 'mcq' | 'short_answer';
  options: string[] | null;
  correct_answer: string;
  explanation: string | null;
  page_number: number | null;
  position: number;
}

export interface QuizRow {
  id: string;
  document_id: string;
  title: string | null;
  question_type: 'mcq' | 'short_answer' | 'mixed';
  status: 'generating' | 'ready' | 'failed';
  quiz_questions?: QuizQuestionRow[];
}

export interface QuizAttemptRow {
  id: string;
  quiz_id: string;
  answers: { question_id: string; answer: string; correct: boolean }[];
  score: number;
  total: number;
  completed_at: string;
}

export interface AudioFileRow {
  id: string;
  source_id: string | null;
  language: 'en' | 'hi' | 'mr';
  status: 'processing' | 'ready' | 'failed';
  storage_path: string | null;
  duration_seconds: number | null;
  error_message: string | null;
  created_at: string;
}

export interface ExamPrepRow {
  id: string;
  document_id: string;
  prep_type: 'two_mark' | 'five_mark' | 'important_questions' | 'formula_sheet' | 'quick_revision';
  title: string | null;
  content: string;
  created_at: string;
}

export type { QuizRow as Quiz };

export type LanguageCode = 'en' | 'hi' | 'mr';

export const LANGUAGES: { code: LanguageCode; label: string; sarvamLocale: string }[] = [
  { code: 'en', label: 'English', sarvamLocale: 'en-IN' },
  { code: 'hi', label: 'हिन्दी Hindi', sarvamLocale: 'hi-IN' },
  { code: 'mr', label: 'मराठी Marathi', sarvamLocale: 'mr-IN' },
];
