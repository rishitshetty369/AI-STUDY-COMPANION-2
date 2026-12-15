# Project memory

## Product intent & audience

- **AI Study Companion**: AI-powered study/exam-prep platform for school and college students.
- Core flows: document upload → text extraction → AI notes, RAG document Q&A, quiz generation, audio learning, multilingual support (English, Hindi, Marathi).
- Built in phases: MVP first (upload, extraction, AI notes, doc Q&A); quiz, audio, and multilingual features deferred to later phases but kept in the architecture.

## Brand personality & voice

- Real SaaS product feel — polished and professional, not a generic chatbot template.
- Clean, modern, trustworthy, student-friendly tone.

## Visual design & UX direction

- Clean light theme with navy/blue accent palette.
- Student dashboard with left sidebar nav: Dashboard, My Documents, AI Notes, Chat with Documents, Quiz Generator, Audio Learning.
- Card-based layouts, clear typography, responsive (desktop + mobile).
- Required UX patterns: loading indicators, error messages, empty states, success notifications.

## Decisions, constraints & rationale

- Stack: React + TypeScript frontend (Vite), secure server-side backend, simplest integrated Bolt database/storage.
- Path alias `@/` → `src/` for module imports (per `.bolt/prompt`).
- Sarvam integration (all server-side, API key in server env secrets, never in frontend code or source):
  - Sarvam 105B for text generation (notes, Q&A, quizzes).
  - Sarvam Document AI/OCR for scanned PDFs and images; PDF parser for selectable-text PDFs — endpoint/model identifiers to be confirmed against official docs at https://docs.sarvam.ai/ (do not invent endpoints).
  - Bulbul TTS planned for audio learning (summary/note → speech, with audio player + language selection).
  - Translation APIs planned for EN/HI/MR multilingual support.
- RAG design for doc Q&A: document chunking → embeddings → retrieval; answers grounded in content with page-number citations; must explicitly state when an answer isn't in the document.
- Preserve page numbers and extracted text from document parsing.
- Documents organized by subject; upload accepts PDF, JPG, PNG with file names and upload status shown.
- Notes output supports short / medium / detailed length selection.
- No mock/hardcoded AI responses in shipped features; never represent unimplemented features as working.
- Database creation was planned as the first build step (user approved plan out of plan mode).
- User will supply Sarvam API key as a secret when integration step is reached.

## Open questions & assumptions

- Assumed no auth requirement yet — may need user accounts/subject scoping later.
- Exact Sarvam endpoint paths, model IDs, and request formats must be verified from official docs at build time.
- Choice of chunk size, embedding model, and vector storage approach for RAG not yet finalized.
- Quiz answer-checking UX (auto-grade vs self-check) not yet specified.