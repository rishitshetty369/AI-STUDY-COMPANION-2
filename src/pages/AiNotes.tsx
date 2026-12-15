import { useEffect, useMemo, useState } from 'react';
import {
  NotebookPen,
  FileText,
  Sparkles,
  Loader2,
  BookOpen,
  Lightbulb,
  ListChecks,
  Sigma,
  Headphones,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { callStudyAi } from '@/lib/studyAiClient';
import type { DocumentRow, NoteRow, NoteContent, NoteLength, LanguageCode } from '@/lib/types';
import { PageHeader, EmptyState, Spinner, ErrorMessage } from '@/components/ui';
import type { ToastKind } from '@/components/Toasts';

interface Props {
  push: (kind: ToastKind, message: string) => void;
}

const LENGTH_OPTIONS: { value: NoteLength; label: string; hint: string }[] = [
  { value: 'short', label: 'Short', hint: 'Quick skim' },
  { value: 'medium', label: 'Medium', hint: 'Balanced' },
  { value: 'detailed', label: 'Detailed', hint: 'Deep dive' },
];

export function AiNotes({ push }: Props) {
  const [documents, setDocuments] = useState<DocumentRow[] | null>(null);
  const [notes, setNotes] = useState<NoteRow[]>([]);
  const [selectedDoc, setSelectedDoc] = useState<string>('');
  const [length, setLength] = useState<NoteLength>('medium');
  const [language, setLanguage] = useState<LanguageCode>('en');
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeNote, setActiveNote] = useState<NoteRow | null>(null);
  const [convertingAudio, setConvertingAudio] = useState(false);

  useEffect(() => {
    (async () => {
      const [{ data: docs }, { data: savedNotes }] = await Promise.all([
        supabase.from('documents').select('*, subjects(id, name, color)').eq('status', 'ready').order('created_at', { ascending: false }),
        supabase.from('notes').select('*').order('created_at', { ascending: false }).limit(50),
      ]);
      setDocuments((docs as DocumentRow[]) ?? []);
      setNotes((savedNotes as NoteRow[]) ?? []);
    })();
  }, []);

  const generate = async () => {
    if (!selectedDoc) return;
    setGenerating(true);
    setError(null);
    try {
      const { note } = await callStudyAi<{ note: NoteRow }>('generate-notes', {
        documentId: selectedDoc,
        length,
        language,
      });
      setNotes((n) => [note, ...n]);
      setActiveNote(note);
      push('success', 'Notes generated and saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Note generation failed.');
    } finally {
      setGenerating(false);
    }
  };

  const convertToAudio = async (note: NoteRow) => {
    setConvertingAudio(true);
    try {
      const text = noteToSpeechText(note.content);
      const { audioBase64 } = await callStudyAi<{ audioBase64: string }>('tts', {
        text: text.slice(0, 2400),
        language,
      });
      playBase64Wav(audioBase64);
      push('success', 'Playing audio version of your notes.');
    } catch (err) {
      push('error', err instanceof Error ? err.message : 'Audio conversion failed.');
    } finally {
      setConvertingAudio(false);
    }
  };

  const readyDocs = useMemo(() => documents ?? [], [documents]);

  if (documents === null) {
    return (
      <div>
        <PageHeader title="AI Notes" />
        <Spinner label="Loading..." />
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="AI Notes" subtitle="Generate structured study notes from any ready document." />

      {readyDocs.length === 0 ? (
        <EmptyState
          icon={NotebookPen}
          title="No ready documents"
          description="Upload a document first. Once its text is extracted, you can generate notes from it."
        />
      ) : (
        <div className="rounded-2xl bg-white border border-slate-200 p-5 mb-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">Document</label>
              <select
                value={selectedDoc}
                onChange={(e) => setSelectedDoc(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-navy-500"
              >
                <option value="">Select a document...</option>
                {readyDocs.map((d) => (
                  <option key={d.id} value={d.id}>{d.file_name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1.5">Language</label>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value as LanguageCode)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-navy-500"
              >
                <option value="en">English</option>
                <option value="hi">हिन्दी Hindi</option>
                <option value="mr">मराठी Marathi</option>
              </select>
            </div>
            <div className="flex items-end">
              <button
                onClick={generate}
                disabled={!selectedDoc || generating}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-navy-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {generating ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />}
                {generating ? 'Generating...' : 'Generate notes'}
              </button>
            </div>
          </div>

          <div className="flex gap-2 mt-4">
            {LENGTH_OPTIONS.map((o) => (
              <button
                key={o.value}
                onClick={() => setLength(o.value)}
                className={`flex-1 rounded-lg border px-3 py-2 text-left transition-colors ${
                  length === o.value
                    ? 'border-navy-500 bg-navy-50'
                    : 'border-slate-200 hover:border-navy-300'
                }`}
              >
                <p className={`text-sm font-semibold ${length === o.value ? 'text-navy-800' : 'text-slate-700'}`}>{o.label}</p>
                <p className="text-[11px] text-slate-500">{o.hint}</p>
              </button>
            ))}
          </div>

          {error && <div className="mt-4"><ErrorMessage message={error} /></div>}
        </div>
      )}

      {notes.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-1">
            <h2 className="text-sm font-semibold text-slate-600 mb-3">Saved notes</h2>
            <div className="space-y-2">
              {notes.map((n) => (
                <button
                  key={n.id}
                  onClick={() => setActiveNote(n)}
                  className={`w-full text-left rounded-xl border p-4 transition-colors ${
                    activeNote?.id === n.id ? 'border-navy-500 bg-navy-50' : 'bg-white border-slate-200 hover:border-navy-300'
                  }`}
                >
                  <p className="text-sm font-semibold text-navy-950 truncate">{n.title ?? 'Notes'}</p>
                  <p className="text-xs text-slate-500 mt-0.5 capitalize">{n.length} · {new Date(n.created_at).toLocaleDateString()}</p>
                </button>
              ))}
            </div>
          </div>

          <div className="lg:col-span-2">
            {activeNote ? (
              <NoteView
                note={activeNote}
                onConvertToAudio={() => convertToAudio(activeNote)}
                convertingAudio={convertingAudio}
              />
            ) : (
              <div className="rounded-2xl bg-white border border-slate-200 p-10 text-center text-sm text-slate-500">
                Select a saved note to read it here.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function NoteView({ note, onConvertToAudio, convertingAudio }: { note: NoteRow; onConvertToAudio: () => void; convertingAudio: boolean }) {
  const c = note.content;
  return (
    <div className="rounded-2xl bg-white border border-slate-200 p-6 space-y-6 max-h-[75vh] overflow-y-auto">
      <div className="flex items-start justify-between gap-4">
        <h2 className="text-lg font-bold text-navy-950">{note.title ?? 'Notes'}</h2>
        <button
          onClick={onConvertToAudio}
          disabled={convertingAudio}
          className="inline-flex items-center gap-1.5 rounded-lg border border-navy-200 px-3 py-1.5 text-xs font-semibold text-navy-700 hover:bg-navy-50 disabled:opacity-60 shrink-0"
        >
          {convertingAudio ? <Loader2 size={13} className="animate-spin" /> : <Headphones size={13} />}
          Listen
        </button>
      </div>

      <Section icon={BookOpen} title="Chapter Summary">
        <p className="text-sm text-slate-700 leading-relaxed">{c.summary}</p>
      </Section>

      {c.short_notes?.length > 0 && (
        <Section icon={FileText} title="Short Notes">
          <div className="space-y-3">
            {c.short_notes.map((sn, i) => (
              <div key={i}>
                <p className="text-sm font-semibold text-navy-900">{sn.heading}</p>
                <p className="text-sm text-slate-600 mt-0.5">{sn.text}</p>
              </div>
            ))}
          </div>
        </Section>
      )}

      {c.definitions?.length > 0 && (
        <Section icon={Lightbulb} title="Key Definitions">
          <dl className="space-y-2">
            {c.definitions.map((d, i) => (
              <div key={i} className="rounded-lg bg-slate-50 px-3.5 py-2.5">
                <dt className="text-sm font-semibold text-navy-800">{d.term}</dt>
                <dd className="text-sm text-slate-600 mt-0.5">{d.definition}</dd>
              </div>
            ))}
          </dl>
        </Section>
      )}

      {c.important_points?.length > 0 && (
        <Section icon={ListChecks} title="Important Points">
          <ul className="space-y-1.5">
            {c.important_points.map((p, i) => (
              <li key={i} className="flex gap-2 text-sm text-slate-700">
                <span className="text-navy-500 font-bold">•</span>
                <span>{p}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {c.formulas?.length > 0 && (
        <Section icon={Sigma} title="Formulas">
          <div className="space-y-2">
            {c.formulas.map((f, i) => (
              <div key={i} className="rounded-lg border border-navy-100 bg-navy-50/50 px-3.5 py-2.5">
                <p className="text-sm font-mono font-semibold text-navy-900">{f.formula}</p>
                <p className="text-xs text-slate-600 mt-1">{f.explanation}</p>
              </div>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}

function Section({ icon: Icon, title, children }: { icon: typeof BookOpen; title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="flex items-center gap-2 mb-2.5">
        <Icon size={16} className="text-navy-600" />
        <h3 className="text-sm font-bold text-navy-950 uppercase tracking-wide">{title}</h3>
      </div>
      {children}
    </div>
  );
}

function noteToSpeechText(c: NoteContent): string {
  const parts = [c.summary];
  if (c.important_points?.length) parts.push(c.important_points.join('. '));
  if (c.definitions?.length) parts.push(c.definitions.map((d) => `${d.term}: ${d.definition}`).join('. '));
  if (c.short_notes?.length) parts.push(c.short_notes.map((s) => `${s.heading}. ${s.text}`).join('. '));
  return parts.filter(Boolean).join('. ');
}

function playBase64Wav(base64: string) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const blob = new Blob([bytes], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  audio.play().catch(() => {});
}
