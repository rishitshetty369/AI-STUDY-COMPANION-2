import { useEffect, useState } from 'react';
import {
  ClipboardCheck,
  FileText,
  Loader2,
  Sparkles,
  HelpCircle,
  ListChecks,
  Sigma,
  Zap,
  Headphones,
  History,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { callStudyAi } from '@/lib/studyAiClient';
import type { DocumentRow, ExamPrepRow, LanguageCode } from '@/lib/types';
import { PageHeader, EmptyState, Spinner, ErrorMessage } from '@/components/ui';
import type { ToastKind } from '@/components/Toasts';

interface Props {
  push: (kind: ToastKind, message: string) => void;
}

const PREP_TYPES = [
  {
    key: 'two_mark' as const,
    label: '2-Mark Answers',
    desc: 'Short, easy-to-remember answers to likely short questions.',
    icon: HelpCircle,
  },
  {
    key: 'five_mark' as const,
    label: '5-Mark Answers',
    desc: 'Structured answers with intro, key points and conclusion.',
    icon: FileText,
  },
  {
    key: 'important_questions' as const,
    label: 'Important Questions',
    desc: 'The most exam-likely questions, ranked, with answer hints.',
    icon: ListChecks,
  },
  {
    key: 'formula_sheet' as const,
    label: 'Formula Sheet',
    desc: 'Every formula and theorem with variable meanings and usage.',
    icon: Sigma,
  },
  {
    key: 'quick_revision' as const,
    label: 'Quick Revision',
    desc: 'A 10-minute pre-exam revision sheet of the essentials.',
    icon: Zap,
  },
];

export function ExamPreparation({ push }: Props) {
  const [documents, setDocuments] = useState<DocumentRow[] | null>(null);
  const [selectedDoc, setSelectedDoc] = useState('');
  const [language, setLanguage] = useState<LanguageCode>('en');
  const [generating, setGenerating] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<ExamPrepRow[]>([]);
  const [active, setActive] = useState<ExamPrepRow | null>(null);
  const [convertingAudio, setConvertingAudio] = useState(false);

  useEffect(() => {
    (async () => {
      const [{ data: docs }, { data: preps }] = await Promise.all([
        supabase.from('documents').select('*, subjects(id, name, color)').eq('status', 'ready').order('created_at', { ascending: false }),
        supabase.from('exam_prep').select('*').order('created_at', { ascending: false }).limit(30),
      ]);
      setDocuments((docs as DocumentRow[]) ?? []);
      setSaved((preps as ExamPrepRow[]) ?? []);
    })();
  }, []);

  const generate = async (prepType: (typeof PREP_TYPES)[number]['key']) => {
    if (!selectedDoc) return;
    setGenerating(prepType);
    setError(null);
    try {
      const { prep } = await callStudyAi<{ prep: ExamPrepRow }>('exam-prep', {
        documentId: selectedDoc,
        prepType,
        language,
      });
      setSaved((s) => [prep, ...s]);
      setActive(prep);
      push('success', 'Exam material ready.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Generation failed.');
    } finally {
      setGenerating(null);
    }
  };

  const convertToAudio = async (prep: ExamPrepRow) => {
    setConvertingAudio(true);
    try {
      const { audioBase64 } = await callStudyAi<{ audioBase64: string }>('tts', {
        text: prep.content.replace(/[#*_[\]]/g, '').slice(0, 2400),
        language,
      });
      const binary = atob(audioBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
      new Audio(url).play().catch(() => {});
      push('success', 'Playing audio version.');
    } catch (err) {
      push('error', err instanceof Error ? err.message : 'Audio conversion failed.');
    } finally {
      setConvertingAudio(false);
    }
  };

  if (documents === null) {
    return (
      <div>
        <PageHeader title="Exam Preparation" />
        <Spinner label="Loading..." />
      </div>
    );
  }

  const selected = documents.find((d) => d.id === selectedDoc);

  return (
    <div className="max-w-4xl">
      <PageHeader title="Exam Preparation" subtitle="Generate exam-ready material from your own study notes and documents." />

      {documents.length === 0 ? (
        <EmptyState
          icon={ClipboardCheck}
          title="No ready documents"
          description="Upload your study material first. Exam preparation works from your own documents."
        />
      ) : (
        <>
          <div className="rounded-2xl bg-white border border-slate-200 p-5 mb-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1.5">Study material</label>
                <select
                  value={selectedDoc}
                  onChange={(e) => { setSelectedDoc(e.target.value); setActive(null); }}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-navy-500"
                >
                  <option value="">Select a document...</option>
                  {documents.map((d) => <option key={d.id} value={d.id}>{d.file_name}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1.5">Language</label>
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value as LanguageCode)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm bg-white"
                >
                  <option value="en">English</option>
                  <option value="hi">हिन्दी Hindi</option>
                  <option value="mr">मराठी Marathi</option>
                </select>
              </div>
            </div>
            {selected && (
              <p className="text-xs text-slate-500 mt-2 flex items-center gap-1">
                <FileText size={12} />
                {selected.file_name} · {selected.page_count} pages
              </p>
            )}
          </div>

          {selectedDoc && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-8">
              {PREP_TYPES.map((t) => {
                const Icon = t.icon;
                const busy = generating === t.key;
                return (
                  <button
                    key={t.key}
                    onClick={() => generate(t.key)}
                    disabled={generating !== null}
                    className="text-left rounded-xl bg-white border border-slate-200 p-4 hover:border-navy-400 hover:shadow-md transition-all disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    <div className="flex items-center justify-center w-9 h-9 rounded-lg bg-navy-50 mb-3">
                      {busy ? <Loader2 size={17} className="animate-spin text-navy-600" /> : <Icon size={17} className="text-navy-600" />}
                    </div>
                    <p className="text-sm font-semibold text-navy-950">{t.label}</p>
                    <p className="text-xs text-slate-500 mt-0.5">{t.desc}</p>
                  </button>
                );
              })}
            </div>
          )}

          {error && <div className="mb-6"><ErrorMessage message={error} /></div>}

          {active && (
            <div className="rounded-2xl bg-white border border-slate-200 p-6 mb-8">
              <div className="flex items-start justify-between gap-4 mb-4">
                <h2 className="text-lg font-bold text-navy-950">{active.title}</h2>
                <button
                  onClick={() => convertToAudio(active)}
                  disabled={convertingAudio}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-navy-200 px-3 py-1.5 text-xs font-semibold text-navy-700 hover:bg-navy-50 disabled:opacity-60 shrink-0"
                >
                  {convertingAudio ? <Loader2 size={13} className="animate-spin" /> : <Headphones size={13} />}
                  Listen
                </button>
              </div>
              <div className="prose-sm max-w-none text-slate-700 whitespace-pre-wrap leading-relaxed text-sm">
                {active.content}
              </div>
            </div>
          )}

          {saved.length > 0 && (
            <div>
              <h2 className="text-sm font-semibold text-slate-600 mb-3 flex items-center gap-2">
                <History size={14} />
                Previously generated
              </h2>
              <div className="space-y-2">
                {saved.map((p) => (
                  <button
                    key={p.id}
                    onClick={() => setActive(p)}
                    className={`w-full text-left rounded-xl border p-4 transition-colors ${
                      active?.id === p.id ? 'border-navy-500 bg-navy-50' : 'bg-white border-slate-200 hover:border-navy-300'
                    }`}
                  >
                    <p className="text-sm font-semibold text-navy-950 truncate">{p.title ?? p.prep_type}</p>
                    <p className="text-xs text-slate-500 mt-0.5">{new Date(p.created_at).toLocaleString()}</p>
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
