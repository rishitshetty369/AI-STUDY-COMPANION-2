import { useEffect, useMemo, useState } from 'react';
import {
  ListChecks,
  Loader2,
  Sparkles,
  CheckCircle2,
  XCircle,
  Trophy,
  RotateCcw,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { callStudyAi } from '@/lib/studyAiClient';
import type { DocumentRow, QuizRow, QuizQuestionRow, QuizAttemptRow, LanguageCode } from '@/lib/types';
import { PageHeader, EmptyState, Spinner, ErrorMessage } from '@/components/ui';
import type { ToastKind } from '@/components/Toasts';

interface Props {
  push: (kind: ToastKind, message: string) => void;
}

type Phase = 'setup' | 'taking' | 'results';

export function QuizGenerator({ push }: Props) {
  const [documents, setDocuments] = useState<DocumentRow[] | null>(null);
  const [pastQuizzes, setPastQuizzes] = useState<QuizRow[]>([]);
  const [attempts, setAttempts] = useState<QuizAttemptRow[]>([]);
  const [selectedDoc, setSelectedDoc] = useState('');
  const [questionType, setQuestionType] = useState<'mcq' | 'short_answer' | 'mixed'>('mcq');
  const [count, setCount] = useState(5);
  const [language, setLanguage] = useState<LanguageCode>('en');
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>('setup');
  const [activeQuiz, setActiveQuiz] = useState<QuizRow | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [lastAttempt, setLastAttempt] = useState<{ score: number; total: number } | null>(null);

  const loadHistory = async () => {
    const { data } = await supabase
      .from('quizzes')
      .select('*, quiz_questions(*)')
      .eq('status', 'ready')
      .order('created_at', { ascending: false })
      .limit(10);
    setPastQuizzes((data as QuizRow[]) ?? []);
    const { data: atts } = await supabase
      .from('quiz_attempts')
      .select('*')
      .order('completed_at', { ascending: false })
      .limit(10);
    setAttempts((atts as QuizAttemptRow[]) ?? []);
  };

  useEffect(() => {
    (async () => {
      const { data: docs } = await supabase
        .from('documents')
        .select('*, subjects(id, name, color)')
        .eq('status', 'ready')
        .order('created_at', { ascending: false });
      setDocuments((docs as DocumentRow[]) ?? []);
      await loadHistory();
    })();
  }, []);

  const generate = async () => {
    if (!selectedDoc) return;
    setGenerating(true);
    setError(null);
    try {
      const { quiz } = await callStudyAi<{ quiz: QuizRow }>('generate-quiz', {
        documentId: selectedDoc,
        questionType,
        count,
        language,
      });
      push('success', 'Quiz ready. Good luck!');
      startQuiz(quiz);
      loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Quiz generation failed.');
    } finally {
      setGenerating(false);
    }
  };

  const startQuiz = (quiz: QuizRow) => {
    setActiveQuiz(quiz);
    setAnswers({});
    setLastAttempt(null);
    setPhase('taking');
  };

  const submit = async () => {
    if (!activeQuiz?.quiz_questions) return;
    const questions = activeQuiz.quiz_questions;
    let score = 0;
    const attemptAnswers = questions.map((q) => {
      const given = (answers[q.id] ?? '').trim();
      const correct = isAnswerCorrect(given, q);
      if (correct) score++;
      return { question_id: q.id, answer: given, correct };
    });
    const total = questions.length;
    setLastAttempt({ score, total });
    setPhase('results');
    await supabase.from('quiz_attempts').insert({
      quiz_id: activeQuiz.id,
      answers: attemptAnswers,
      score,
      total,
    });
    if (score === total) push('success', `Perfect score! ${score}/${total}`);
    else if (score >= total / 2) push('success', `Scored ${score}/${total}. Review the explanations below.`);
    else push('info', `Scored ${score}/${total}. Keep practicing!`);
    loadHistory();
  };

  const questions = useMemo(() => activeQuiz?.quiz_questions ?? [], [activeQuiz]);

  if (documents === null) {
    return (
      <div>
        <PageHeader title="Quiz Generator" />
        <Spinner label="Loading..." />
      </div>
    );
  }

  return (
    <div className="max-w-4xl">
      <PageHeader title="Quiz Generator" subtitle="Test yourself with AI-generated questions from your documents." />

      {phase === 'setup' && (
        <>
          {documents.length === 0 ? (
            <EmptyState
              icon={ListChecks}
              title="No ready documents"
              description="Upload and process a document first, then come back to generate a quiz from it."
            />
          ) : (
            <div className="rounded-2xl bg-white border border-slate-200 p-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-600 mb-1.5">Document</label>
                  <select
                    value={selectedDoc}
                    onChange={(e) => setSelectedDoc(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-navy-500"
                  >
                    <option value="">Select a document...</option>
                    {documents.map((d) => <option key={d.id} value={d.id}>{d.file_name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1.5">Question type</label>
                  <select
                    value={questionType}
                    onChange={(e) => setQuestionType(e.target.value as typeof questionType)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm bg-white"
                  >
                    <option value="mcq">Multiple choice</option>
                    <option value="short_answer">Short answer</option>
                    <option value="mixed">Mixed</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1.5">Questions</label>
                  <select
                    value={count}
                    onChange={(e) => setCount(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm bg-white"
                  >
                    {[3, 5, 8, 10].map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </div>
              </div>
              <div className="flex flex-col sm:flex-row gap-3 mt-4">
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value as LanguageCode)}
                  className="rounded-lg border border-slate-300 px-3 py-2.5 text-sm bg-white sm:w-40"
                >
                  <option value="en">English</option>
                  <option value="hi">हिन्दी Hindi</option>
                  <option value="mr">मराठी Marathi</option>
                </select>
                <button
                  onClick={generate}
                  disabled={!selectedDoc || generating}
                  className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-navy-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-60"
                >
                  {generating ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />}
                  {generating ? 'Writing your quiz...' : 'Generate quiz'}
                </button>
              </div>
              {error && <div className="mt-4"><ErrorMessage message={error} /></div>}
            </div>
          )}

          {pastQuizzes.length > 0 && (
            <div className="mt-8">
              <h2 className="text-sm font-semibold text-slate-600 mb-3">Recent quizzes</h2>
              <div className="space-y-2">
                {pastQuizzes.map((q) => {
                  const attempt = attempts.find((a) => a.quiz_id === q.id);
                  return (
                    <div key={q.id} className="flex flex-col sm:flex-row sm:items-center gap-3 rounded-xl bg-white border border-slate-200 p-4">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-navy-950 truncate">{q.title ?? 'Quiz'}</p>
                        <p className="text-xs text-slate-500">
                          {q.quiz_questions?.length ?? 0} questions
                          {attempt && ` · Last score: ${attempt.score}/${attempt.total}`}
                        </p>
                      </div>
                      <button
                        onClick={() => startQuiz(q)}
                        className="inline-flex items-center gap-2 rounded-lg border border-navy-200 px-3.5 py-2 text-xs font-semibold text-navy-700 hover:bg-navy-50 shrink-0"
                      >
                        <RotateCcw size={13} />
                        Retake
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      {phase === 'taking' && activeQuiz && (
        <div className="space-y-4">
          {questions.map((q, i) => (
            <div key={q.id} className="rounded-2xl bg-white border border-slate-200 p-5">
              <p className="text-sm font-semibold text-navy-950 mb-3">
                {i + 1}. {q.question_text}
                {q.page_number != null && <span className="ml-2 text-[11px] font-medium text-slate-400">Page {q.page_number}</span>}
              </p>
              {q.question_type === 'mcq' && q.options ? (
                <div className="space-y-2">
                  {q.options.map((opt, oi) => (
                    <label
                      key={oi}
                      className={`flex items-center gap-3 rounded-lg border px-3.5 py-2.5 text-sm cursor-pointer transition-colors ${
                        answers[q.id] === opt
                          ? 'border-navy-500 bg-navy-50 text-navy-900'
                          : 'border-slate-200 hover:border-navy-300 text-slate-700'
                      }`}
                    >
                      <input
                        type="radio"
                        name={`q-${q.id}`}
                        checked={answers[q.id] === opt}
                        onChange={() => setAnswers((a) => ({ ...a, [q.id]: opt }))}
                        className="accent-navy-700"
                      />
                      {opt}
                    </label>
                  ))}
                </div>
              ) : (
                <textarea
                  value={answers[q.id] ?? ''}
                  onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))}
                  rows={2}
                  placeholder="Type your answer..."
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-navy-500"
                />
              )}
            </div>
          ))}
          <button
            onClick={submit}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-navy-700 px-4 py-3 text-sm font-semibold text-white hover:bg-navy-800"
          >
            <CheckCircle2 size={16} />
            Submit answers
          </button>
        </div>
      )}

      {phase === 'results' && activeQuiz && lastAttempt && (
        <div>
          <div className="rounded-2xl bg-gradient-to-br from-navy-700 to-navy-900 text-white p-8 mb-6 text-center">
            <Trophy size={36} className="mx-auto mb-3 text-amber-300" />
            <p className="text-4xl font-bold">{lastAttempt.score}/{lastAttempt.total}</p>
            <p className="text-navy-200 text-sm mt-1">
              {lastAttempt.score === lastAttempt.total
                ? 'Perfect score. Outstanding!'
                : lastAttempt.score >= lastAttempt.total / 2
                  ? 'Good work. Review the explanations to perfect it.'
                  : 'Keep practicing — read the explanations below.'}
            </p>
          </div>

          <div className="space-y-4">
            {questions.map((q, i) => {
              const given = (answers[q.id] ?? '').trim();
              const correct = isAnswerCorrect(given, q);
              return (
                <div key={q.id} className="rounded-2xl bg-white border border-slate-200 p-5">
                  <div className="flex items-start gap-2.5">
                    {correct ? (
                      <CheckCircle2 size={18} className="text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <XCircle size={18} className="text-rose-600 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-navy-950">{i + 1}. {q.question_text}</p>
                      <p className="text-xs mt-2 text-slate-600">
                        Your answer: <span className={correct ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>{given || '(blank)'}</span>
                      </p>
                      {!correct && (
                        <p className="text-xs mt-1 text-slate-600">
                          Correct answer: <span className="text-emerald-700 font-semibold">{q.correct_answer}</span>
                        </p>
                      )}
                      {q.explanation && (
                        <p className="text-xs mt-2 rounded-lg bg-slate-50 px-3 py-2 text-slate-600">{q.explanation}</p>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <button
            onClick={() => setPhase('setup')}
            className="mt-6 w-full rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-navy-800 hover:bg-slate-50"
          >
            Back to quiz setup
          </button>
        </div>
      )}
    </div>
  );
}

function isAnswerCorrect(given: string, q: QuizQuestionRow): boolean {
  if (!given) return false;
  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9\u0900-\u097F]/g, ' ').replace(/\s+/g, ' ').trim();
  if (q.question_type === 'mcq') {
    return normalize(given) === normalize(q.correct_answer);
  }
  // Short answer: accept if the given answer contains the key tokens of the correct answer
  const g = normalize(given);
  const c = normalize(q.correct_answer);
  if (g === c) return true;
  const keyTokens = c.split(' ').filter((t) => t.length > 3);
  if (keyTokens.length === 0) return g.includes(c);
  const hits = keyTokens.filter((t) => g.includes(t)).length;
  return hits / keyTokens.length >= 0.6;
}
