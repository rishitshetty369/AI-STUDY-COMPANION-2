import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const SARVAM_BASE = "https://api.sarvam.ai";
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);

function json(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getRetryDelayMs(res: Response | null, attempt: number): number {
  const retryAfter = res?.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (!Number.isNaN(seconds) && seconds > 0) {
      return Math.min(seconds * 1000, 10000);
    }
  }
  const base = 800 * Math.pow(2, attempt);
  const jitter = Math.floor(Math.random() * 300);
  return Math.min(base + jitter, 10000);
}

async function sarvamRequest(
  apiKey: string,
  path: string,
  init: {
    method?: "GET" | "POST";
    body?: BodyInit;
    headers?: Record<string, string>;
    timeoutMs?: number;
    maxRetries?: number;
  } = {}
): Promise<{ ok: boolean; status: number; text: string; data: unknown }> {
  const method = init.method ?? "POST";
  const timeoutMs = init.timeoutMs ?? 45000;
  const maxRetries = init.maxRetries ?? 2;

  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(`${SARVAM_BASE}${path}`, {
        method,
        headers: {
          "api-subscription-key": apiKey,
          "Accept": "application/json",
          ...(init.headers ?? {}),
        },
        body: init.body,
        signal: controller.signal,
      });

      const text = await res.text();
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text };
      }

      if (res.ok) {
        return { ok: true, status: res.status, text, data };
      }

      if (RETRYABLE_STATUSES.has(res.status) && attempt < maxRetries) {
        await sleep(getRetryDelayMs(res, attempt));
        continue;
      }

      return { ok: false, status: res.status, text, data };
    } catch (err) {
      const message = err instanceof Error && err.name === "AbortError"
        ? `Sarvam request timed out after ${timeoutMs}ms`
        : err instanceof Error
          ? err.message
          : "Network error calling Sarvam";
      lastError = new Error(message);
      if (attempt < maxRetries) {
        await sleep(getRetryDelayMs(null, attempt));
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError ?? new Error("Sarvam request failed after retries.");
}

interface TextChunk {
  page_number: number;
  chunk_index: number;
  content: string;
}

function chunkPages(pages: { page_number: number; extracted_text: string | null }[]): TextChunk[] {
  const CHUNK = 1200;
  const OVERLAP = 150;
  const chunks: TextChunk[] = [];
  let idx = 0;

  for (const page of pages) {
    const clean = (page.extracted_text ?? "").trim();
    if (!clean) continue;
    let start = 0;
    while (start < clean.length) {
      const end = Math.min(start + CHUNK, clean.length);
      const slice = clean.slice(start, end).trim();
      if (slice.length > 0) {
        chunks.push({ page_number: page.page_number, chunk_index: idx++, content: slice });
      }
      if (end >= clean.length) break;
      start = end - OVERLAP;
    }
  }
  return chunks;
}

async function embedAndStoreChunks(
  serviceSupabase: ReturnType<typeof createClient>,
  apiKey: string,
  documentId: string,
  pages: { page_number: number; extracted_text: string | null }[]
): Promise<number> {
  const chunks = chunkPages(pages);
  if (chunks.length === 0) {
    throw new Error("Document contains no extractable text");
  }

  const EMBED_BATCH = 50;
  const vectors: number[][] = [];
  for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
    const batch = chunks.slice(i, i + EMBED_BATCH);
    const embedRes = await sarvamRequest(apiKey, "/v2/embeddings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "embeddinggemma-2",
        input: batch.map((c) => `title: none | text: ${c.content}`),
      }),
      timeoutMs: 45000,
      maxRetries: 2,
    });
    if (!embedRes.ok) {
      throw new Error(`Embedding request failed (${embedRes.status}): ${embedRes.text.slice(0, 500)}`);
    }
    const embedData = embedRes.data as { data?: { embedding: number[] }[] };
    const batchVectors = (embedData.data ?? []).map((d) => d.embedding);
    if (batchVectors.length !== batch.length) {
      throw new Error("Embedding count mismatch");
    }
    vectors.push(...batchVectors);
  }

  await serviceSupabase.from("document_chunks").delete().eq("document_id", documentId);
  const rows = chunks.map((c, i) => ({
    document_id: documentId,
    page_number: c.page_number,
    chunk_index: c.chunk_index,
    content: c.content,
    embedding: JSON.stringify(vectors[i]),
  }));

  const INSERT_BATCH = 50;
  for (let i = 0; i < rows.length; i += INSERT_BATCH) {
    const { error: insertError } = await serviceSupabase.from("document_chunks").insert(rows.slice(i, i + INSERT_BATCH));
    if (insertError) {
      throw new Error(`Failed to store embeddings: ${insertError.message}`);
    }
  }

  return rows.length;
}

type RawDocAiPage = {
  page_num?: number;
  page_number?: number;
  blocks?: { text?: string; content?: string }[];
};

function extractPagesFromDocAiResults(results: Record<string, unknown>): { page_number: number; extracted_text: string }[] {
  const docs = Array.isArray(results.documents) ? (results.documents as { pages?: RawDocAiPage[] }[]) : [];
  const docPages = docs.flatMap((d) => (Array.isArray(d.pages) ? d.pages : []));
  const directPages = Array.isArray(results.pages)
    ? (results.pages as RawDocAiPage[])
    : Array.isArray((results.job as { pages?: RawDocAiPage[] } | undefined)?.pages)
      ? ((results.job as { pages: RawDocAiPage[] }).pages)
      : [];
  const jobPages = docPages.length > 0 ? docPages : directPages;

  return jobPages.map((p, i) => {
    const text = (p.blocks ?? [])
      .map((b) => b.text ?? b.content ?? "")
      .join("\n")
      .trim();
    return { page_number: p.page_num ?? p.page_number ?? i + 1, extracted_text: text };
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const authHeader = req.headers.get("Authorization") ?? "";
    const userSupabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_ANON_KEY") ?? "",
      { global: { headers: { Authorization: authHeader } } }
    );
    const { data: { user } } = await userSupabase.auth.getUser();
    if (!user) return json({ error: "Not authenticated" }, 401);

    const serviceSupabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
    );

    const { action, documentId } = await req.json();
    if (!documentId || typeof documentId !== "string") {
      return json({ error: "documentId is required" }, 400);
    }

    // Verify ownership
    const { data: doc, error: docError } = await serviceSupabase
      .from("documents")
      .select("id, user_id, file_name, storage_path, mime_type, status")
      .eq("id", documentId)
      .maybeSingle();
    if (docError || !doc || doc.user_id !== user.id) {
      return json({ error: "Document not found" }, 404);
    }

    if (action === "start-ocr") {
      const { data: fileData, error: fileError } = await serviceSupabase
        .storage
        .from("documents")
        .download(doc.storage_path);
      if (fileError || !fileData) {
        await serviceSupabase.from("documents").update({ status: "failed", error_message: "Could not read stored file" }).eq("id", doc.id);
        return json({ error: "Could not read stored file" }, 500);
      }

      const apiKey = Deno.env.get("SARVAM_API_KEY");
      if (!apiKey) {
        return json({ error: "Sarvam API key is not configured on the server" }, 503);
      }

      const form = new FormData();
      form.append("file", fileData, doc.file_name);
      form.append("output_format", "json");
      const parseRes = await sarvamRequest(apiKey, "/doc-ai/v1/job/parse", {
        method: "POST",
        body: form,
        timeoutMs: 60000,
        maxRetries: 2,
      });

      if (!parseRes.ok) {
        await serviceSupabase.from("documents").update({ status: "failed", error_message: `OCR submission failed (${parseRes.status})` }).eq("id", doc.id);
        return json({ error: `Sarvam Document AI rejected the file (${parseRes.status})`, detail: parseRes.text.slice(0, 500) }, 502);
      }
      const parseData = parseRes.data as Record<string, unknown>;
      const jobId = parseData.job_id ?? parseData.jobId ?? parseData.id;
      if (!jobId) {
        await serviceSupabase.from("documents").update({ status: "failed", error_message: "OCR job did not return an id" }).eq("id", doc.id);
        return json({ error: "Unexpected response from Sarvam Document AI" }, 502);
      }

      await serviceSupabase.from("documents").update({ status: "processing" }).eq("id", doc.id);
      return json({ jobId: String(jobId) }, 200);
    }

    if (action === "check-ocr") {
      const { data: jobRow } = await serviceSupabase
        .from("ocr_jobs")
        .select("job_id, status")
        .eq("document_id", doc.id)
        .maybeSingle();
      return json({ job: jobRow ?? null }, 200);
    }

    if (action === "poll-ocr") {
      const { data: jobRow } = await serviceSupabase
        .from("ocr_jobs")
        .select("job_id, status")
        .eq("document_id", doc.id)
        .maybeSingle();
      if (!jobRow) return json({ done: false }, 200);
      if (jobRow.status === "completed") return json({ done: true }, 200);
      if (jobRow.status === "failed") return json({ done: true, failed: true }, 200);

      const apiKey = Deno.env.get("SARVAM_API_KEY");
      if (!apiKey) return json({ error: "Sarvam API key is not configured" }, 503);

      const statusRes = await sarvamRequest(apiKey, `/doc-ai/v1/job/${jobRow.job_id}/status`, {
        method: "GET",
        timeoutMs: 25000,
        maxRetries: 1,
      });
      if (!statusRes.ok) {
        return json({ done: false }, 200);
      }
      const statusData = statusRes.data as { status?: string; job?: { status?: string } };
      const state = statusData.status ?? statusData.job?.status ?? "";

      if (state === "completed" || state === "partially_completed") {
        const resultsRes = await sarvamRequest(apiKey, `/doc-ai/v1/job/${jobRow.job_id}/results`, {
          method: "GET",
          timeoutMs: 45000,
          maxRetries: 2,
        });
        if (!resultsRes.ok) {
          await serviceSupabase.from("documents").update({ status: "failed", error_message: "Could not fetch OCR results" }).eq("id", doc.id);
          await serviceSupabase.from("ocr_jobs").update({ status: "failed" }).eq("document_id", doc.id);
          return json({ done: true, failed: true }, 200);
        }

        const pages = extractPagesFromDocAiResults(resultsRes.data as Record<string, unknown>);
        if (pages.length === 0 || pages.every((p) => p.extracted_text === "")) {
          await serviceSupabase.from("documents").update({ status: "failed", error_message: "No text could be extracted from this file" }).eq("id", doc.id);
          await serviceSupabase.from("ocr_jobs").update({ status: "failed" }).eq("document_id", doc.id);
          return json({ done: true, failed: true }, 200);
        }

        await serviceSupabase.from("document_pages").delete().eq("document_id", doc.id);
        await serviceSupabase.from("document_pages").insert(
          pages.map((p) => ({ document_id: doc.id, page_number: p.page_number, extracted_text: p.extracted_text }))
        );
        await serviceSupabase
          .from("documents")
          .update({ status: "ready", page_count: pages.length, extraction_method: "sarvam-doc-ai" })
          .eq("id", doc.id);
        await serviceSupabase.from("ocr_jobs").update({ status: "completed" }).eq("document_id", doc.id);

        try {
          await embedAndStoreChunks(serviceSupabase, apiKey, doc.id, pages);
        } catch {
          // Embeddings are best-effort here; chat falls back to page text if missing
        }

        return json({ done: true }, 200);
      }

      if (state === "failed" || state === "cancelled" || state === "rejected") {
        await serviceSupabase.from("documents").update({ status: "failed", error_message: "OCR job failed" }).eq("id", doc.id);
        await serviceSupabase.from("ocr_jobs").update({ status: "failed" }).eq("document_id", doc.id);
        return json({ done: true, failed: true }, 200);
      }

      await serviceSupabase.from("ocr_jobs").update({ status: "running", updated_at: new Date().toISOString() }).eq("document_id", doc.id);
      return json({ done: false }, 200);
    }

    if (action === "generate-embeddings") {
      const apiKey = Deno.env.get("SARVAM_API_KEY");
      if (!apiKey) {
        return json({ error: "Sarvam API key is not configured on the server" }, 503);
      }

      const { data: pages } = await serviceSupabase
        .from("document_pages")
        .select("page_number, extracted_text")
        .eq("document_id", doc.id)
        .order("page_number", { ascending: true });
      if (!pages || pages.length === 0) {
        return json({ error: "No extracted text found for this document" }, 400);
      }

      try {
        const chunkCount = await embedAndStoreChunks(serviceSupabase, apiKey, doc.id, pages);
        await serviceSupabase.from("documents").update({ status: "ready", page_count: pages.length }).eq("id", doc.id);
        return json({ chunks: chunkCount }, 200);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Embedding failed";
        const status = msg.includes("no extractable text") ? 400 : msg.includes("Embedding request failed") ? 502 : 500;
        return json({ error: msg }, status);
      }
    }

    return json({ error: "Unknown action" }, 400);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Unexpected error" }, 500);
  }
});
