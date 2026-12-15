import { existsSync, readFileSync, writeFileSync } from 'node:fs';

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) return {};
  return Object.fromEntries(
    readFileSync(filePath, 'utf8')
      .split('\n')
      .filter((l) => l.includes('=') && !l.trimStart().startsWith('#'))
      .map((l) => [
        l.split('=')[0].trim(),
        l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, ''),
      ])
  );
}

const env = {
  ...loadEnvFile('.env'),
  ...loadEnvFile('.env.local'),
  ...process.env,
};

const URL = env.VITE_SUPABASE_URL;
const ANON = env.VITE_SUPABASE_ANON_KEY;
if (!URL || !ANON) {
  throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in .env, .env.local, or process.env');
}
const results = [];

function log(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function api(path, options = {}) {
  const res = await fetch(`${URL}${path}`, options);
  return res;
}

// ---------- 1. Sign up / sign in a test user ----------
const email = `test-${Date.now()}@study-test.edu`;
const password = 'test-pass-12345';

let signUpRes = await api('/auth/v1/signup', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', apikey: ANON },
  body: JSON.stringify({ email, password }),
});
let signUpBody = await signUpRes.json();
let token = signUpBody?.access_token;
if (!token) {
  // email confirmation may be on; try password sign-in
  const signInRes = await api('/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: ANON },
    body: JSON.stringify({ email, password }),
  });
  const signInBody = await signInRes.json();
  token = signInBody?.access_token;
}
log('auth: sign up + get session token', Boolean(token), token ? '' : JSON.stringify(signUpBody).slice(0, 200));

const authHeaders = {
  'Authorization': `Bearer ${token}`,
  'Content-Type': 'application/json',
  apikey: ANON,
};

// ---------- 2. Create subject + document record ----------
const subRes = await api('/rest/v1/subjects', {
  method: 'POST',
  headers: { ...authHeaders, Prefer: 'return=representation' },
  body: JSON.stringify({ name: 'Physics' }),
});
const subBody = await subRes.json();
const subjectId = Array.isArray(subBody) ? subBody[0]?.id : null;
log('db: create subject', subRes.ok, subRes.ok ? '' : JSON.stringify(subBody).slice(0, 200));

// Build a small 2-page "textbook" PDF-like test using extracted text directly.
// We simulate a ready document by inserting pages, then trigger embedding generation
// through the edge function (which is the real code path for stored text).
const docRes = await api('/rest/v1/documents', {
  method: 'POST',
  headers: { ...authHeaders, Prefer: 'return=representation' },
  body: JSON.stringify({
    file_name: 'physics-test.txt.pdf',
    storage_path: 'none/test.pdf',
    mime_type: 'application/pdf',
    file_size: 12345,
    status: 'processing',
    subject_id: subjectId,
  }),
});
const docBody = await docRes.json();
const docId = Array.isArray(docBody) ? docBody[0]?.id : null;
log('db: create document row', docRes.ok && Boolean(docId), docRes.ok ? '' : JSON.stringify(docBody).slice(0, 200));

const pageText1 = `Newton's laws of motion are three fundamental laws of classical mechanics. The first law states that an object at rest stays at rest and an object in motion stays in motion with the same speed and in the same direction unless acted upon by an unbalanced force. This is also called the law of inertia. Inertia is the tendency of an object to resist changes in its state of motion. The second law states that the acceleration of an object depends on the net force acting upon the object and the object's mass. The formula is F = ma, where F is force in newtons, m is mass in kilograms, and a is acceleration in metres per second squared.`;
const pageText2 = `The third law states that for every action there is an equal and opposite reaction. When one body exerts a force on a second body, the second body simultaneously exerts a force equal in magnitude and opposite in direction on the first body. Momentum p is defined as the product of mass and velocity: p = mv. The law of conservation of momentum states that the total momentum of a closed system is constant if no external forces act on it. Kinetic energy is the energy of motion, given by KE = (1/2)mv^2. Work done is force times displacement: W = Fd.`;

const pagesRes = await api('/rest/v1/document_pages', {
  method: 'POST',
  headers: authHeaders,
  body: JSON.stringify([
    { document_id: docId, page_number: 1, extracted_text: pageText1 },
    { document_id: docId, page_number: 2, extracted_text: pageText2 },
  ]),
});
log('db: insert document pages', pagesRes.ok, pagesRes.ok ? '' : await pagesRes.text());

// ---------- 3. Generate embeddings via the real edge function ----------
const embRes = await api('/functions/v1/document-processing', {
  method: 'POST',
  headers: authHeaders,
  body: JSON.stringify({ action: 'generate-embeddings', documentId: docId }),
});
const embBody = await embRes.json();
log('edge: generate embeddings (real Sarvam API)', embRes.ok, embRes.ok ? `${embBody.chunks} chunks embedded` : JSON.stringify(embBody).slice(0, 300));

// Mark ready (the real flow does this after embedding)
await api(`/rest/v1/documents?id=eq.${docId}`, {
  method: 'PATCH',
  headers: authHeaders,
  body: JSON.stringify({ status: 'ready', page_count: 2 }),
});

// ---------- 4. Chat (RAG) ----------
const chatRes = await api('/functions/v1/study-ai', {
  method: 'POST',
  headers: authHeaders,
  body: JSON.stringify({ action: 'chat', documentId: docId, question: 'What is Newton\'s second law and its formula?', language: 'en' }),
});
const chatBody = await chatRes.json();
const chatOk = chatRes.ok && typeof chatBody.answer === 'string' && chatBody.answer.length > 10;
log('edge: chat with RAG + citations', chatOk, chatOk ? `cites pages: ${(chatBody.citations ?? []).join(',')}` : JSON.stringify(chatBody).slice(0, 300));

// Unanswerable question must be refused
const chatRefuseRes = await api('/functions/v1/study-ai', {
  method: 'POST',
  headers: authHeaders,
  body: JSON.stringify({ action: 'chat', documentId: docId, question: 'What is the capital of France?', language: 'en' }),
});
const chatRefuseBody = await chatRefuseRes.json();
const refused = typeof chatRefuseBody.answer === 'string' && /not covered|not contained|not available/i.test(chatRefuseBody.answer);
log('edge: chat refuses out-of-document question', refused, refused ? '' : chatRefuseBody.answer?.slice(0, 150));

// ---------- 5. Notes ----------
const notesRes = await api('/functions/v1/study-ai', {
  method: 'POST',
  headers: authHeaders,
  body: JSON.stringify({ action: 'generate-notes', documentId: docId, length: 'medium', language: 'en' }),
});
const notesBody = await notesRes.json();
const noteContent = notesBody?.note?.content;
const notesOk =
  notesRes.ok &&
  typeof noteContent?.summary === 'string' &&
  Array.isArray(noteContent?.short_notes) &&
  Array.isArray(noteContent?.definitions) &&
  Array.isArray(noteContent?.important_points) &&
  Array.isArray(noteContent?.formulas);
log('edge: generate structured notes', notesOk, notesOk ? `${noteContent.important_points.length} points, ${noteContent.formulas.length} formulas` : JSON.stringify(notesBody).slice(0, 300));
const noteId = notesBody?.note?.id;

// ---------- 6. Quiz ----------
const quizRes = await api('/functions/v1/study-ai', {
  method: 'POST',
  headers: authHeaders,
  body: JSON.stringify({ action: 'generate-quiz', documentId: docId, questionType: 'mcq', count: 3, language: 'en' }),
});
const quizBody = await quizRes.json();
const quizId = quizBody?.quiz?.id;
log('edge: generate quiz', quizRes.ok && Boolean(quizId), quizRes.ok ? '' : JSON.stringify(quizBody).slice(0, 300));

// fetch questions
if (!quizId) {
  log('db: quiz questions with options + explanations', false, 'Skipped: quiz creation did not return a quiz id');
} else {
  const qRes = await api(`/rest/v1/quiz_questions?quiz_id=eq.${quizId}&order=position`, { headers: authHeaders });
  const questions = await qRes.json();
  const mcqOk = Array.isArray(questions) && questions.length >= 1 && questions.every((q) => Array.isArray(q.options) && q.options.length === 4 && q.correct_answer && q.explanation);
  log('db: quiz questions with options + explanations', mcqOk, mcqOk ? `${questions.length} questions` : JSON.stringify(questions).slice(0, 300));
}

// ---------- 7. Exam prep ----------
const examRes = await api('/functions/v1/study-ai', {
  method: 'POST',
  headers: authHeaders,
  body: JSON.stringify({ action: 'exam-prep', documentId: docId, prepType: 'formula_sheet', language: 'en' }),
});
const examBody = await examRes.json();
log('edge: exam prep (formula sheet)', examRes.ok && typeof examBody?.prep?.content === 'string', examRes.ok ? `${examBody.prep.content.length} chars` : JSON.stringify(examBody).slice(0, 300));

// ---------- 8. TTS ----------
const ttsRes = await api('/functions/v1/study-ai', {
  method: 'POST',
  headers: authHeaders,
  body: JSON.stringify({ action: 'tts', text: 'Newton\'s second law states that force equals mass times acceleration.', language: 'en' }),
});
const ttsBody = await ttsRes.json();
const ttsOk = ttsRes.ok && typeof ttsBody?.audioBase64 === 'string' && ttsBody.audioBase64.length > 1000;
log('edge: Bulbul text-to-speech', ttsOk, ttsOk ? `${ttsBody.audioBase64.length} base64 chars` : JSON.stringify(ttsBody).slice(0, 300));

// ---------- 9. Translate ----------
const trRes = await api('/functions/v1/study-ai', {
  method: 'POST',
  headers: authHeaders,
  body: JSON.stringify({ action: 'translate', text: 'Force equals mass times acceleration.', targetLanguage: 'hi' }),
});
const trBody = await trRes.json();
log('edge: translate to Hindi', trRes.ok && typeof trBody?.translatedText === 'string' && trBody.translatedText.length > 0, trBody?.translatedText ?? JSON.stringify(trBody).slice(0, 200));

// ---------- 10. Notes in Hindi ----------
const notesHiRes = await api('/functions/v1/study-ai', {
  method: 'POST',
  headers: authHeaders,
  body: JSON.stringify({ action: 'generate-notes', documentId: docId, length: 'short', language: 'hi' }),
});
const notesHiBody = await notesHiRes.json();
const hiSummary = notesHiBody?.note?.content?.summary ?? '';
const hiOk = notesHiRes.ok && /[\u0900-\u097F]/.test(hiSummary);
log('edge: notes in Hindi (Devanagari output)', hiOk, hiOk ? hiSummary.slice(0, 60) : JSON.stringify(notesHiBody).slice(0, 200));

// ---------- 11. Auth isolation: anon cannot read documents ----------
const anonRes = await api('/rest/v1/documents', { headers: { apikey: ANON } });
const anonBody = await anonRes.json().catch(() => null);
const anonBlocked =
  (Array.isArray(anonBody) && anonBody.length === 0) ||
  anonRes.status === 401 ||
  anonRes.status === 403 ||
  anonBody?.code === '42501';
log(
  'security: anon gets no rows (RLS)',
  anonBlocked,
  Array.isArray(anonBody) ? `${anonBody.length} rows visible to anon` : `HTTP ${anonRes.status} (${anonBody?.code ?? 'denied'})`
);

writeFileSync('test-results.json', JSON.stringify(results, null, 2));
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
