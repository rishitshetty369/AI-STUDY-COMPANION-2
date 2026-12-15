import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Upload,
  FileText,
  Loader2,
  Trash2,
  AlertCircle,
  CheckCircle2,
  FolderPlus,
  RefreshCw,
  ChevronDown,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { extractPdfText } from '@/lib/pdfExtract';
import type { DocumentRow, SubjectRow } from '@/lib/types';
import { PageHeader, EmptyState, Spinner, ErrorMessage } from '@/components/ui';
import type { ToastKind } from '@/components/Toasts';

const ACCEPTED = ['application/pdf', 'image/jpeg', 'image/png'];
const MAX_SIZE = 50 * 1024 * 1024;

interface Props {
  push: (kind: ToastKind, message: string) => void;
}

export function MyDocuments({ push }: Props) {
  const [documents, setDocuments] = useState<DocumentRow[] | null>(null);
  const [subjects, setSubjects] = useState<SubjectRow[]>([]);
  const [uploading, setUploading] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [showNewSubject, setShowNewSubject] = useState(false);
  const [newSubject, setNewSubject] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [pagePreview, setPagePreview] = useState<{ pages: { page_number: number; extracted_text: string }[] } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    const [{ data: docs }, { data: subs }] = await Promise.all([
      supabase.from('documents').select('*, subjects(id, name, color)').order('created_at', { ascending: false }),
      supabase.from('subjects').select('*').order('name'),
    ]);
    setDocuments((docs as DocumentRow[]) ?? []);
    setSubjects(subs ?? []);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Poll while any document is processing
  useEffect(() => {
    const processing = documents?.some((d) => d.status === 'processing' || d.status === 'uploading');
    if (processing && !pollRef.current) {
      pollRef.current = setInterval(() => {
        // Poll server-side status for processing docs
        (async () => {
          const processingDocs = (documents ?? []).filter((d) => d.status === 'processing');
          for (const d of processingDocs) {
            try {
              const { data: { session } } = await supabase.auth.getSession();
              if (!session) return;
              const res = await fetch(
                `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/document-processing`,
                {
                  method: 'POST',
                  headers: {
                    'Authorization': `Bearer ${session.access_token}`,
                    'Content-Type': 'application/json',
                  },
                  body: JSON.stringify({ action: 'poll-ocr', documentId: d.id }),
                }
              );
              const body = await res.json().catch(() => null);
              if (res.ok && body?.done) {
                await load();
              }
            } catch {
              // keep polling silently; UI shows current status
            }
          }
        })();
      }, 8000);
    }
    if (!processing && pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    return () => {
      if (!processing && pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [documents, load]);

  const createSubject = async () => {
    const name = newSubject.trim();
    if (!name) return;
    const { error } = await supabase.from('subjects').insert({ name });
    if (error) {
      push('error', 'Could not create the subject. It may already exist.');
      return;
    }
    setNewSubject('');
    setShowNewSubject(false);
    push('success', `Subject "${name}" created.`);
    load();
  };

  const handleUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadError(null);
    const file = files[0];

    if (!ACCEPTED.includes(file.type)) {
      setUploadError('Only PDF, JPG and PNG files are supported.');
      return;
    }
    if (file.size > MAX_SIZE) {
      setUploadError('File is too large. Maximum size is 50 MB.');
      return;
    }

    setUploading(file.name);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not signed in');

      const path = `${user.id}/${crypto.randomUUID()}-${file.name}`;
      const { error: storageError } = await supabase.storage
        .from('documents')
        .upload(path, file, { contentType: file.type });
      if (storageError) throw new Error(`Upload failed: ${storageError.message}`);

      const { data: doc, error: insertError } = await supabase
        .from('documents')
        .insert({
          file_name: file.name,
          storage_path: path,
          mime_type: file.type,
          file_size: file.size,
          status: 'processing',
        })
        .select()
        .maybeSingle();
      if (insertError || !doc) throw new Error('Could not save the document record.');

      // Kick off extraction in the background
      extract(doc.id, file);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed.');
      setUploading(null);
    }
  };

  const extract = async (documentId: string, file: File) => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error('Not signed in');

      const isPdf = file.type === 'application/pdf';
      let pages: { page_number: number; extracted_text: string }[] = [];

      if (isPdf) {
        // Try local text-layer extraction first (pdfjs-dist)
        const localPages = await extractPdfText(file);
        if (localPages.some((p) => p.extracted_text.trim().length > 0)) {
          pages = localPages;
        }
      }

      if (pages.length === 0) {
        // Scanned PDF or image: use Sarvam Document AI
        await submitOcr(documentId);
        setUploading(null);
        push('info', `${file.name}: text extraction is running (OCR). It will appear here when done.`);
        await load();
        return;
      }

      // Store pages, then generate embeddings
      const { error: pagesError } = await supabase.from('document_pages').insert(
        pages.map((p) => ({ document_id: documentId, page_number: p.page_number, extracted_text: p.extracted_text }))
      );
      if (pagesError) throw new Error('Could not save extracted text.');

      await generateEmbeddings(documentId);
      setUploading(null);
      push('success', `${file.name} is ready.`);
      await load();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Extraction failed.';
      await supabase.from('documents').update({ status: 'failed', error_message: message }).eq('id', documentId);
      setUploading(null);
      push('error', `${file.name}: ${message}`);
      await load();
    }
  };

  const submitOcr = async (documentId: string) => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('Not signed in');
    const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/document-processing`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${session.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'start-ocr', documentId }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(body?.error ?? 'OCR submission failed.');
    }
    // Record the job id
    await supabase.from('ocr_jobs').upsert(
      { document_id: documentId, job_id: String(body.jobId), status: 'submitted' },
      { onConflict: 'document_id' }
    );
  };

  const generateEmbeddings = async (documentId: string) => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error('Not signed in');
    const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/document-processing`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${session.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'generate-embeddings', documentId }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(body?.error ?? 'Embedding generation failed.');
    }
  };

  const openPreview = async (doc: DocumentRow) => {
    if (expanded === doc.id) {
      setExpanded(null);
      setPagePreview(null);
      return;
    }
    setExpanded(doc.id);
    setPreviewLoading(true);
    const { data } = await supabase
      .from('document_pages')
      .select('page_number, extracted_text')
      .eq('document_id', doc.id)
      .order('page_number');
    setPagePreview({ pages: data ?? [] });
    setPreviewLoading(false);
  };

  const deleteDocument = async (doc: DocumentRow) => {
    await supabase.storage.from('documents').remove([doc.storage_path]);
    const { error } = await supabase.from('documents').delete().eq('id', doc.id);
    if (error) {
      push('error', 'Could not delete the document.');
      return;
    }
    push('success', `${doc.file_name} deleted.`);
    load();
  };

  const assignSubject = async (docId: string, subjectId: string | null) => {
    await supabase.from('documents').update({ subject_id: subjectId }).eq('id', docId);
    load();
  };

  const retryExtraction = async (doc: DocumentRow) => {
    await supabase.from('documents').update({ status: 'processing', error_message: null }).eq('id', doc.id);
    setUploading(doc.file_name);
    try {
      const { data: fileData } = await supabase.storage.from('documents').download(doc.storage_path);
      if (!fileData) throw new Error('Could not read the stored file.');
      const file = new File([fileData], doc.file_name, { type: doc.mime_type });
      extract(doc.id, file);
    } catch (err) {
      setUploading(null);
      push('error', err instanceof Error ? err.message : 'Retry failed.');
      load();
    }
  };

  if (documents === null) {
    return (
      <div>
        <PageHeader title="My Documents" />
        <Spinner label="Loading documents..." />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="My Documents"
        subtitle="Upload study material. PDF, JPG and PNG are supported (up to 50 MB)."
        action={
          <div className="flex gap-2">
            <button
              onClick={() => setShowNewSubject((v) => !v)}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-navy-800 hover:bg-slate-50"
            >
              <FolderPlus size={16} />
              New subject
            </button>
            <button
              onClick={() => fileInput.current?.click()}
              disabled={uploading !== null}
              className="inline-flex items-center gap-2 rounded-lg bg-navy-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-60"
            >
              {uploading ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
              {uploading ? 'Processing...' : 'Upload'}
            </button>
          </div>
        }
      />

      <input
        ref={fileInput}
        type="file"
        accept=".pdf,.jpg,.jpeg,.png"
        className="hidden"
        onChange={(e) => {
          handleUpload(e.target.files);
          e.target.value = '';
        }}
      />

      {showNewSubject && (
        <div className="mb-5 flex gap-2">
          <input
            value={newSubject}
            onChange={(e) => setNewSubject(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && createSubject()}
            placeholder="Subject name, e.g. Physics"
            className="flex-1 max-w-xs rounded-lg border border-slate-300 px-3.5 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-navy-500"
            autoFocus
          />
          <button onClick={createSubject} className="rounded-lg bg-navy-700 px-4 text-sm font-semibold text-white hover:bg-navy-800">
            Create
          </button>
        </div>
      )}

      {uploadError && (
        <div className="mb-5">
          <ErrorMessage message={uploadError} />
        </div>
      )}

      {documents.length === 0 ? (
        <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); handleUpload(e.dataTransfer.files); }}>
          <EmptyState
            icon={Upload}
            title="No documents yet"
            description="Drag and drop a file here, or use the Upload button. PDF, JPG and PNG are supported."
            action={
              <button
                onClick={() => fileInput.current?.click()}
                className="inline-flex items-center gap-2 rounded-lg bg-navy-700 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-800"
              >
                <Upload size={15} />
                Choose a file
              </button>
            }
          />
        </div>
      ) : (
        <div className="space-y-3">
          {documents.map((doc) => (
            <div key={doc.id} className="rounded-xl bg-white border border-slate-200 overflow-hidden">
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 p-4">
                <div className="flex items-center justify-center w-10 h-10 rounded-lg bg-navy-50 shrink-0">
                  <FileText size={18} className="text-navy-600" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-navy-950 truncate">{doc.file_name}</p>
                  <p className="text-xs text-slate-500">
                    {formatSize(doc.file_size)}
                    {doc.page_count > 0 && ` · ${doc.page_count} pages`}
                    {doc.extraction_method === 'sarvam-doc-ai' && ' · OCR'}
                  </p>
                </div>

                <select
                  value={doc.subject_id ?? ''}
                  onChange={(e) => assignSubject(doc.id, e.target.value || null)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:outline-none focus:ring-2 focus:ring-navy-500"
                >
                  <option value="">No subject</option>
                  {subjects.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>

                <StatusBadge status={doc.status} message={doc.error_message} />

                <div className="flex items-center gap-1 shrink-0">
                  {doc.status === 'failed' && (
                    <button onClick={() => retryExtraction(doc)} title="Retry extraction" className="p-2 rounded-lg text-slate-500 hover:text-navy-700 hover:bg-navy-50">
                      <RefreshCw size={16} />
                    </button>
                  )}
                  {doc.status === 'ready' && (
                    <button
                      onClick={() => openPreview(doc)}
                      className="flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-navy-800 hover:bg-slate-50"
                    >
                      Pages
                      <ChevronDown size={13} className={expanded === doc.id ? 'rotate-180' : ''} />
                    </button>
                  )}
                  <button onClick={() => deleteDocument(doc)} title="Delete" className="p-2 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50">
                    <Trash2 size={16} />
                  </button>
                </div>
              </div>

              {expanded === doc.id && (
                <div className="border-t border-slate-100 bg-slate-50 px-4 py-3">
                  {previewLoading ? (
                    <p className="text-xs text-slate-500 flex items-center gap-2"><Loader2 size={13} className="animate-spin" /> Loading pages...</p>
                  ) : pagePreview && pagePreview.pages.length > 0 ? (
                    <div className="space-y-2 max-h-72 overflow-y-auto">
                      {pagePreview.pages.map((p) => (
                        <div key={p.page_number} className="text-xs">
                          <p className="font-semibold text-navy-700">Page {p.page_number}</p>
                          <p className="text-slate-600 whitespace-pre-wrap line-clamp-4">{p.extracted_text.slice(0, 400)}{p.extracted_text.length > 400 ? '...' : ''}</p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500">No extracted text stored for this document.</p>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function StatusBadge({ status, message }: { status: DocumentRow['status']; message: string | null }) {
  const map = {
    uploading: { cls: 'bg-amber-50 text-amber-700', label: 'Uploading' },
    processing: { cls: 'bg-amber-50 text-amber-700', label: 'Extracting' },
    ready: { cls: 'bg-emerald-50 text-emerald-700', label: 'Ready' },
    failed: { cls: 'bg-rose-50 text-rose-700', label: 'Failed' },
  } as const;
  const s = map[status];
  return (
    <span title={message ?? undefined} className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-full shrink-0 ${s.cls}`}>
      {status === 'processing' && <Loader2 size={11} className="animate-spin" />}
      {status === 'failed' && <AlertCircle size={11} />}
      {status === 'ready' && <CheckCircle2 size={11} />}
      {s.label}
    </span>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}


