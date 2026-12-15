import { useEffect, useRef, useState } from 'react';
import {
  Headphones,
  Play,
  Pause,
  Loader2,
  FileText,
  Volume2,
  NotebookPen,
  ClipboardCheck,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { callStudyAi } from '@/lib/studyAiClient';
import type { DocumentRow, NoteRow, ExamPrepRow, LanguageCode } from '@/lib/types';
import { PageHeader, EmptyState, Spinner, ErrorMessage } from '@/components/ui';
import type { ToastKind } from '@/components/Toasts';
import { LANGUAGES } from '@/lib/types';

interface Props {
  push: (kind: ToastKind, message: string) => void;
}

interface AudioItem {
  id: string;
  title: string;
  source: 'note' | 'exam-prep';
  text: string;
}

export function AudioLearning({ push }: Props) {
  const [readyDocs, setReadyDocs] = useState<DocumentRow[]>([]);
  const [language, setLanguage] = useState<LanguageCode>('en');
  const [items, setItems] = useState<AudioItem[]>([]);
  const [current, setCurrent] = useState<AudioItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const [{ data: n }, { data: p }, { data: d }] = await Promise.all([
          supabase.from('notes').select('*').order('created_at', { ascending: false }).limit(20),
          supabase.from('exam_prep').select('*').order('created_at', { ascending: false }).limit(20),
          supabase.from('documents').select('*').eq('status', 'ready'),
        ]);
        const noteRows = (n as NoteRow[]) ?? [];
        const prepRows = (p as ExamPrepRow[]) ?? [];
        setReadyDocs((d as DocumentRow[]) ?? []);

        const list: AudioItem[] = [
          ...noteRows.map((x) => ({
            id: `note-${x.id}`,
            title: x.title ?? 'Notes',
            source: 'note' as const,
            text: noteToText(x.content),
          })),
          ...prepRows.map((x) => ({
            id: `prep-${x.id}`,
            title: x.title ?? 'Exam prep',
            source: 'exam-prep' as const,
            text: x.content.replace(/[#*_[\]]/g, ''),
          })),
        ];
        setItems(list);
      } finally {
        setLoading(false);
      }
    })();

    return () => {
      audioRef.current?.pause();
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
      }
    };
  }, []);

  const play = async (item: AudioItem) => {
    setCurrent(item);
    setLoadingAudio(true);
    setError(null);
    setPlaying(false);
    try {
      const { audioBase64 } = await callStudyAi<{ audioBase64: string; audioParts?: string[] }>('tts', {
        text: item.text.slice(0, 20000),
        language,
      });
      const binary = atob(audioBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));

      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
      }
      objectUrlRef.current = url;

      if (!audioRef.current) {
        audioRef.current = new Audio();
        audioRef.current.onended = () => setPlaying(false);
        audioRef.current.onpause = () => setPlaying(false);
        audioRef.current.onplay = () => setPlaying(true);
      }
      audioRef.current.src = url;
      await audioRef.current.play();
      push('success', 'Playing. Use the player controls below.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Audio generation failed.');
    } finally {
      setLoadingAudio(false);
    }
  };

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing) {
      audio.pause();
    } else {
      audio.play().catch(() => {});
    }
  };

  const stop = () => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
  };

  if (loading) {
    return (
      <div>
        <PageHeader title="Audio Learning" />
        <Spinner label="Loading..." />
      </div>
    );
  }

  return (
    <div className="max-w-4xl">
      <PageHeader title="Audio Learning" subtitle="Turn your notes and exam material into speech and revise on the go." />

      {items.length === 0 ? (
        <EmptyState
          icon={Headphones}
          title="Nothing to listen to yet"
          description="Generate AI Notes or Exam Preparation material first. Then convert them to audio here."
        />
      ) : (
        <>
          <div className="rounded-2xl bg-white border border-slate-200 p-5 mb-6">
            <label className="block text-xs font-semibold text-slate-600 mb-1.5">Voice language</label>
            <div className="flex gap-2">
              {LANGUAGES.map((l) => (
                <button
                  key={l.code}
                  onClick={() => setLanguage(l.code)}
                  className={`flex-1 rounded-lg border px-3 py-2 text-sm font-semibold transition-colors ${
                    language === l.code
                      ? 'border-navy-500 bg-navy-50 text-navy-800'
                      : 'border-slate-200 text-slate-600 hover:border-navy-300'
                  }`}
                >
                  {l.label}
                </button>
              ))}
            </div>
          </div>

          {error && <div className="mb-5"><ErrorMessage message={error} /></div>}

          {current && (
            <div className="rounded-2xl bg-gradient-to-br from-navy-800 to-navy-950 text-white p-6 mb-6">
              <div className="flex items-center gap-4">
                <div className="flex items-center justify-center w-14 h-14 rounded-full bg-white/10">
                  <Volume2 size={24} className="text-white" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold truncate">{current.title}</p>
                  <p className="text-xs text-navy-200">{LANGUAGES.find((l) => l.code === language)?.label} · Bulbul voice</p>
                </div>
                <button
                  onClick={togglePlay}
                  className="flex items-center justify-center w-12 h-12 rounded-full bg-white text-navy-900 hover:bg-navy-100 transition-colors shrink-0"
                  title={playing ? 'Pause' : 'Play'}
                >
                  {playing ? <Pause size={20} /> : <Play size={20} className="ml-0.5" />}
                </button>
                <button
                  onClick={stop}
                  className="rounded-full bg-white/10 px-4 h-12 text-xs font-semibold hover:bg-white/20 shrink-0"
                >
                  Stop
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            {items.map((item) => (
              <div key={item.id} className="flex flex-col sm:flex-row sm:items-center gap-3 rounded-xl bg-white border border-slate-200 p-4">
                <div className="flex items-center justify-center w-9 h-9 rounded-lg bg-navy-50 shrink-0">
                  {item.source === 'note' ? (
                    <NotebookPen size={16} className="text-navy-600" />
                  ) : (
                    <ClipboardCheck size={16} className="text-navy-600" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-navy-950 truncate">{item.title}</p>
                  <p className="text-xs text-slate-500">
                    {item.source === 'note' ? 'AI Notes' : 'Exam Prep'} · {item.text.length} chars
                  </p>
                </div>
                <button
                  onClick={() => play(item)}
                  disabled={loadingAudio}
                  className="inline-flex items-center gap-2 rounded-lg bg-navy-700 px-4 py-2 text-xs font-semibold text-white hover:bg-navy-800 disabled:opacity-60 shrink-0"
                >
                  {loadingAudio && current?.id === item.id ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <Play size={13} />
                  )}
                  Listen
                </button>
              </div>
            ))}
          </div>

          {readyDocs.length === 0 && (
            <p className="text-xs text-slate-400 mt-4 flex items-center gap-1.5">
              <FileText size={12} />
              Tip: generate notes from your documents first to build your audio library.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function noteToText(c: unknown): string {
  const content = c as { summary?: string; important_points?: string[]; definitions?: { term: string; definition: string }[]; short_notes?: { heading: string; text: string }[] };
  const parts: string[] = [];
  if (content.summary) parts.push(content.summary);
  if (content.important_points?.length) parts.push(content.important_points.join('. '));
  if (content.definitions?.length) parts.push(content.definitions.map((d) => `${d.term}: ${d.definition}`).join('. '));
  if (content.short_notes?.length) parts.push(content.short_notes.map((s) => `${s.heading}. ${s.text}`).join('. '));
  return parts.join('. ');
}
