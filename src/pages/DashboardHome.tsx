import { useEffect, useMemo, useState } from 'react';
import {
  FileText,
  BookMarked,
  ListChecks,
  NotebookPen,
  Upload,
  ArrowRight,
  Sparkles,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import type { DocumentRow, SubjectRow } from '@/lib/types';
import { PageHeader, EmptyState, Spinner } from '@/components/ui';
import type { PageKey } from '@/components/DashboardLayout';

interface Props {
  onNavigate: (page: PageKey) => void;
}

export function DashboardHome({ onNavigate }: Props) {
  const [documents, setDocuments] = useState<DocumentRow[] | null>(null);
  const [subjects, setSubjects] = useState<SubjectRow[]>([]);

  useEffect(() => {
    (async () => {
      const [{ data: docs }, { data: subs }] = await Promise.all([
        supabase.from('documents').select('*, subjects(id, name, color)').order('created_at', { ascending: false }),
        supabase.from('subjects').select('*').order('name'),
      ]);
      setDocuments((docs as DocumentRow[]) ?? []);
      setSubjects(subs ?? []);
    })();
  }, []);

  const readyDocs = useMemo(() => documents?.filter((d) => d.status === 'ready') ?? [], [documents]);

  const stats = [
    { label: 'Documents', value: documents?.length ?? 0, icon: FileText, to: 'documents' as PageKey },
    { label: 'Subjects', value: subjects.length, icon: BookMarked, to: 'documents' as PageKey },
    { label: 'Ready for AI', value: readyDocs.length, icon: Sparkles, to: 'notes' as PageKey },
  ];

  if (documents === null) {
    return <Spinner label="Loading dashboard..." />;
  }

  return (
    <div>
      <PageHeader
        title="Dashboard"
        subtitle="Welcome back. Here's an overview of your study materials."
        action={
          <button
            onClick={() => onNavigate('documents')}
            className="inline-flex items-center gap-2 rounded-lg bg-navy-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-800 transition-colors"
          >
            <Upload size={16} />
            Upload document
          </button>
        }
      />

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-8">
        {stats.map((s) => {
          const Icon = s.icon;
          return (
            <button
              key={s.label}
              onClick={() => onNavigate(s.to)}
              className="text-left rounded-2xl bg-white border border-slate-200 p-5 hover:border-navy-300 hover:shadow-md transition-all"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center justify-center w-10 h-10 rounded-xl bg-navy-50">
                  <Icon size={20} className="text-navy-600" />
                </div>
                <ArrowRight size={16} className="text-slate-300" />
              </div>
              <p className="text-3xl font-bold text-navy-950 mt-4">{s.value}</p>
              <p className="text-sm text-slate-500">{s.label}</p>
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-2xl bg-white border border-slate-200 p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-semibold text-navy-950">Recent documents</h2>
            <button onClick={() => onNavigate('documents')} className="text-sm font-medium text-navy-600 hover:text-navy-800">
              View all
            </button>
          </div>
          {documents.length === 0 ? (
            <EmptyState
              icon={FileText}
              title="No documents yet"
              description="Upload a PDF, JPG or PNG to get started with AI notes, chat and quizzes."
              action={
                <button
                  onClick={() => onNavigate('documents')}
                  className="inline-flex items-center gap-2 rounded-lg bg-navy-700 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-800"
                >
                  <Upload size={15} />
                  Upload your first document
                </button>
              }
            />
          ) : (
            <ul className="divide-y divide-slate-100">
              {documents.slice(0, 5).map((d) => (
                <li key={d.id} className="flex items-center gap-3 py-3">
                  <div className="flex items-center justify-center w-9 h-9 rounded-lg bg-navy-50 shrink-0">
                    <FileText size={16} className="text-navy-600" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-navy-950 truncate">{d.file_name}</p>
                    <p className="text-xs text-slate-500">
                      {d.subjects?.name ?? 'No subject'} · {d.status === 'ready' ? `${d.page_count} pages` : d.status}
                    </p>
                  </div>
                  <span
                    className={`text-[11px] font-semibold px-2 py-1 rounded-full ${
                      d.status === 'ready'
                        ? 'bg-emerald-50 text-emerald-700'
                        : d.status === 'failed'
                          ? 'bg-rose-50 text-rose-700'
                          : 'bg-amber-50 text-amber-700'
                    }`}
                  >
                    {d.status}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-2xl bg-white border border-slate-200 p-6">
          <h2 className="font-semibold text-navy-950 mb-4">What you can do</h2>
          <div className="space-y-3">
            {[
              { icon: NotebookPen, title: 'AI Notes', desc: 'Summaries, definitions, key points and formulas from any document.', to: 'notes' as PageKey },
              { icon: Sparkles, title: 'Chat with Documents', desc: 'Ask questions and get answers grounded in your material with page citations.', to: 'chat' as PageKey },
              { icon: ListChecks, title: 'Quiz yourself', desc: 'Auto-generated MCQs and short-answer questions with explanations.', to: 'quiz' as PageKey },
            ].map((c) => {
              const Icon = c.icon;
              return (
                <button
                  key={c.title}
                  onClick={() => onNavigate(c.to)}
                  className="w-full flex items-start gap-3 rounded-xl border border-slate-200 p-4 text-left hover:border-navy-300 hover:bg-navy-50/40 transition-colors"
                >
                  <div className="flex items-center justify-center w-9 h-9 rounded-lg bg-navy-50 shrink-0">
                    <Icon size={17} className="text-navy-600" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-navy-950">{c.title}</p>
                    <p className="text-xs text-slate-500 mt-0.5">{c.desc}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
