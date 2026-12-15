import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  MessageSquareText,
  Send,
  Loader2,
  FileText,
  User,
  BookOpenCheck,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { callStudyAi } from '@/lib/studyAiClient';
import type { DocumentRow, ChatMessageRow, LanguageCode } from '@/lib/types';
import { PageHeader, EmptyState, Spinner, ErrorMessage } from '@/components/ui';
import type { ToastKind } from '@/components/Toasts';

interface Props {
  push: (kind: ToastKind, message: string) => void;
}

export function ChatWithDocuments({ push }: Props) {
  const [documents, setDocuments] = useState<DocumentRow[] | null>(null);
  const [selectedDoc, setSelectedDoc] = useState<string>('');
  const [messages, setMessages] = useState<ChatMessageRow[]>([]);
  const [question, setQuestion] = useState('');
  const [language, setLanguage] = useState<LanguageCode>('en');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    (async () => {
      const { data } = await supabase
        .from('documents')
        .select('*, subjects(id, name, color)')
        .eq('status', 'ready')
        .order('created_at', { ascending: false });
      setDocuments((data as DocumentRow[]) ?? []);
    })();
  }, []);

  // Load chat history when a document is selected
  useEffect(() => {
    if (!selectedDoc) {
      setMessages([]);
      return;
    }
    (async () => {
      const { data } = await supabase
        .from('chat_messages')
        .select('*')
        .eq('document_id', selectedDoc)
        .order('created_at', { ascending: true });
      setMessages((data as ChatMessageRow[]) ?? []);
    })();
  }, [selectedDoc]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const ask = async (e: FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (!q || !selectedDoc || sending) return;

    setQuestion('');
    setError(null);
    setSending(true);

    // Optimistic user message
    const optimistic: ChatMessageRow = {
      id: `temp-${Date.now()}`,
      document_id: selectedDoc,
      role: 'user',
      content: q,
      citations: null,
      created_at: new Date().toISOString(),
    };
    setMessages((m) => [...m, optimistic]);

    try {
      const { answer, citations } = await callStudyAi<{ answer: string; citations: number[] }>('chat', {
        documentId: selectedDoc,
        question: q,
        language,
      });
      setMessages((m) => [
        ...m,
        {
          id: `a-${Date.now()}`,
          document_id: selectedDoc,
          role: 'assistant',
          content: answer,
          citations,
          created_at: new Date().toISOString(),
        },
      ]);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not get an answer.';
      setError(message);
      push('error', message);
      // Remove optimistic message on failure so the user can retry
      setMessages((m) => m.filter((x) => x.id !== optimistic.id));
      setQuestion(q);
    } finally {
      setSending(false);
    }
  };

  if (documents === null) {
    return (
      <div>
        <PageHeader title="Chat with Documents" />
        <Spinner label="Loading..." />
      </div>
    );
  }

  if (documents.length === 0) {
    return (
      <div>
        <PageHeader title="Chat with Documents" />
        <EmptyState
          icon={MessageSquareText}
          title="No ready documents"
          description="Upload a document first. Once it's processed you can ask questions about it here."
        />
      </div>
    );
  }

  const selected = documents.find((d) => d.id === selectedDoc);

  return (
    <div className="max-w-4xl">
      <PageHeader title="Chat with Documents" subtitle="Ask anything about your uploaded material. Answers cite the source pages." />

      <div className="flex flex-col sm:flex-row gap-3 mb-4">
        <div className="flex-1">
          <select
            value={selectedDoc}
            onChange={(e) => setSelectedDoc(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-navy-500"
          >
            <option value="">Select a document to chat with...</option>
            {documents.map((d) => (
              <option key={d.id} value={d.id}>{d.file_name}</option>
            ))}
          </select>
        </div>
        <div>
          <select
            value={language}
            onChange={(e) => setLanguage(e.target.value as LanguageCode)}
            className="w-full sm:w-40 rounded-lg border border-slate-300 px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-navy-500"
          >
            <option value="en">English</option>
            <option value="hi">हिन्दी Hindi</option>
            <option value="mr">मराठी Marathi</option>
          </select>
        </div>
      </div>

      {selectedDoc ? (
        <div className="rounded-2xl bg-white border border-slate-200 flex flex-col" style={{ height: 'calc(100vh - 22rem)', minHeight: 420 }}>
          <div className="flex items-center gap-2 px-4 py-3 border-b border-slate-100">
            <FileText size={16} className="text-navy-600" />
            <span className="text-sm font-semibold text-navy-950 truncate">{selected?.file_name}</span>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
            {messages.length === 0 && (
              <div className="flex flex-col items-center justify-center h-full text-center px-4">
                <BookOpenCheck size={28} className="text-navy-300 mb-3" />
                <p className="text-sm text-slate-500 max-w-xs">
                  Ask a question about this document, like "Explain the main concept of chapter 1" or "What formula is used on page 3?"
                </p>
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`flex gap-3 ${m.role === 'user' ? 'justify-end' : ''}`}>
                {m.role === 'assistant' && (
                  <div className="flex items-center justify-center w-7 h-7 rounded-full bg-navy-100 shrink-0 mt-0.5">
                    <BookOpenCheck size={13} className="text-navy-700" />
                  </div>
                )}
                <div
                  className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                    m.role === 'user'
                      ? 'bg-navy-700 text-white rounded-br-md'
                      : 'bg-slate-100 text-slate-800 rounded-bl-md'
                  }`}
                >
                  <p className="whitespace-pre-wrap">{m.content}</p>
                  {m.citations && m.citations.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-2">
                      {m.citations.map((p) => (
                        <span key={p} className="text-[10px] font-semibold bg-navy-100 text-navy-700 rounded px-1.5 py-0.5">
                          Page {p}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                {m.role === 'user' && (
                  <div className="flex items-center justify-center w-7 h-7 rounded-full bg-navy-700 shrink-0 mt-0.5">
                    <User size={13} className="text-white" />
                  </div>
                )}
              </div>
            ))}
            {sending && (
              <div className="flex gap-3">
                <div className="flex items-center justify-center w-7 h-7 rounded-full bg-navy-100 shrink-0">
                  <Loader2 size={13} className="animate-spin text-navy-700" />
                </div>
                <div className="bg-slate-100 rounded-2xl rounded-bl-md px-4 py-3">
                  <Loader2 size={16} className="animate-spin text-slate-500" />
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {error && (
            <div className="px-4 pb-2">
              <ErrorMessage message={error} />
            </div>
          )}

          <form onSubmit={ask} className="flex gap-2 border-t border-slate-100 p-3">
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask a question about this document..."
              disabled={sending}
              className="flex-1 rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-navy-500 focus:border-navy-500 disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={sending || !question.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-navy-700 px-4 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-60"
            >
              <Send size={15} />
            </button>
          </form>
        </div>
      ) : (
        <EmptyState
          icon={MessageSquareText}
          title="Select a document"
          description="Choose one of your ready documents above to start asking questions about it."
        />
      )}
    </div>
  );
}
