import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const SARVAM_BASE = "https://api.sarvam.ai";

function json(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function getAuthedUserId(req: Request): Promise<string | null> {
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) return null;
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_ANON_KEY") ?? "",
    { global: { headers: { Authorization: authHeader } } }
  );
  const { data: { user } } = await supabase.auth.getUser();
  return user?.id ?? null;
}

function chunkText(text: string, pageNumber: number): { page_number: number; chunk_index: number; content: string }[] {
  const CHUNK = 1200;
  const OVERLAP = 150;
  const chunks: { page_number: number; chunk_index: number; content: string }[] = [];
  const clean = text.trim();
  if (!clean) return chunks;
  let start = 0;
  let idx = 0;
  while (start < clean.length) {
    const end = Math.min(start + CHUNK, clean.length);
    const slice = clean.slice(start, end).trim();
    if (slice) chunks.push({ page_number: pageNumber, chunk_index: idx++, content: slice });
    if (end >= clean.length) break;
    start = end - OVERLAP;
  }
  return chunks;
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
      // Download the stored file and submit it to Sarvam Document AI Parse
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
      const parseRes = await fetch(`${SARVAM_BASE}/doc-ai/v1/job/parse`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "api-subscription-key": apiKey, Accept: "application/json" },
        body: form,
      });
      const parseText = await parseRes.text();
      if (!parseRes.ok) {
        await serviceSupabase.from("documents").update({ status: "failed", error_message: `OCR submission failed (${parseRes.status})` }).eq("id", doc.id);
        return json({ error: `Sarvam Document AI rejected the file (${parseRes.status})`, detail: parseText.slice(0, 500) }, 502);
      }
      const parseData = JSON.parse(parseText);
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
      // Check the Sarvam OCR job; when complete, store pages + embeddings.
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

      // Ask Sarvam for job status
      const statusRes = await fetch(`${SARVAM_BASE}/doc-ai/v1/job/${jobRow.job_id}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}`, "api-subscription-key": apiKey, Accept: "application/json" },
      });
      if (!statusRes.ok) {
        return json({ done: false }, 200);
      }
      const statusData = await statusRes.json();
      const state = statusData.status ?? statusData.job?.status ?? "";

      if (state === "completed" || state === "partially_completed") {
        // Fetch per-page JSON results
        const resultsRes = await fetch(`${SARVAM_BASE}/doc-ai/v1/job/${jobRow.job_id}`, {
          method: "GET",
          headers: { Authorization: `Bearer ${apiKey}`, "api-subscription-key": apiKey, Accept: "application/json" },
        });
        if (!resultsRes.ok) {
          await serviceSupabase.from("documents").update({ status: "failed", error_message: "Could not fetch OCR results" }).eq("id", doc.id);
          await serviceSupabase.from("ocr_jobs").update({ status: "failed" }).eq("document_id", doc.id);
          return json({ done: true, failed: true }, 200);
        }
        const results = await resultsRes.json();

        // Extract pages from the JSON output. Output format json: pages[].blocks[]
        const pages: { page_number: number; extracted_text: string }[] = [];
        const jobPages = results.pages ?? results.job?.pages ?? [];
        jobPages.forEach((p: { page_number?: number; blocks?: { text?: string; content?: string }[] }, i: number) => {
          const text = (p.blocks ?? [])
            .map((b) => b.text ?? b.content ?? "")
            .join("\n")
            .trim();
          pages.push({ page_number: p.page_number ?? i + 1, extracted_text: text });
        });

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

        // Generate embeddings in the background so polling returns quickly
        try {
          const embedRes = await fetch(`${SARVAM_BASE}/v2/embeddings`, {
            method: "POST",
            headers: { Authorization: `Bearer ${apiKey}`, "api-subscription-key": apiKey, "Content-Type": "application/json" },
            body: JSON.stringify({
              model: "embeddinggemma-2",
              input: pages.flatMap((p) => chunkText(p.extracted_text, p.page_number).map((c) => `title: none | text: ${c.content}`)),
            }),
          });
          if (embedRes.ok) {
            const embedData = await embedRes.json();
            const vectors: number[][] = (embedData.data ?? []).map((d: { embedding: number[] }) => d.embedding);
            const allChunks = pages.flatMap((p) => chunkText(p.extracted_text, p.page_number));
            if (vectors.length === allChunks.length && allChunks.length > 0) {
              await serviceSupabase.from("document_chunks").delete().eq("document_id", doc.id);
              const rows = allChunks.map((c, i) => ({
                document_id: doc.id,
                page_number: c.page_number,
                chunk_index: c.chunk_index,
                content: c.content,
                embedding: JSON.stringify(vectors[i]),
              }));
              for (let i = 0; i < rows.length; i += 50) {
                await serviceSupabase.from("document_chunks").insert(rows.slice(i, i + 50));
              }
            }
          }
        } catch {
          // Embeddings are best-effort here; chat falls back to page text if missing
        }

        return json({ done: true }, 200);
      }

      if (state === "failed" || state === "cancelled") {
        await serviceSupabase.from("documents").update({ status: "failed", error_message: "OCR job failed" }).eq("id", doc.id);
        await serviceSupabase.from("ocr_jobs").update({ status: "failed" }).eq("document_id", doc.id);
        return json({ done: true, failed: true }, 200);
      }

      // Still running
      await serviceSupabase.from("ocr_jobs").update({ status: "running", updated_at: new Date().toISOString() }).eq("document_id", doc.id);
      return json({ done: false }, 200);
    }

    if (action === "generate-embeddings") {
      const apiKey = Deno.env.get("SARVAM_API_KEY");
      if (!apiKey) {
        return json({ error: "Sarvam API key is not configured on the server" }, 503);
      }

      // Load pages that need chunking/embedding
      const { data: pages } = await serviceSupabase
        .from("document_pages")
        .select("page_number, extracted_text")
        .eq("document_id", doc.id)
        .order("page_number", { ascending: true });
      if (!pages || pages.length === 0) {
        return json({ error: "No extracted text found for this document" }, 400);
      }

      // Chunk with overlap (~1200 chars, 150 overlap)
      type Chunk = { page_number: number; chunk_index: number; content: string };
      const chunks: Chunk[] = [];
      const CHUNK = 1200;
      const OVERLAP = 150;
      let idx = 0;
      for (const page of pages) {
        const text = (page.extracted_text ?? "").trim();
        if (!text) continue;
        let start = 0;
        while (start < text.length) {
          const end = Math.min(start + CHUNK, text.length);
          const slice = text.slice(start, end).trim();
          if (slice.length > 0) {
            chunks.push({ page_number: page.page_number, chunk_index: idx++, content: slice });
          }
          if (end >= text.length) break;
          start = end - OVERLAP;
        }
      }
      if (chunks.length === 0) {
        return json({ error: "Document contains no extractable text" }, 400);
      }

      // Batch embeddings (OpenAI-compatible endpoint, 768 dims)
      const embedRes = await fetch(`${SARVAM_BASE}/v2/embeddings`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "api-subscription-key": apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "embeddinggemma-2",
          input: chunks.map((c) => `title: none | text: ${c.content}`),
        }),
      });
      if (!embedRes.ok) {
        const t = await embedRes.text();
        return json({ error: `Embedding request failed (${embedRes.status})`, detail: t.slice(0, 500) }, 502);
      }
      const embedData = await embedRes.json();
      const vectors: number[][] = (embedData.data ?? []).map((d: { embedding: number[] }) => d.embedding);
      if (vectors.length !== chunks.length) {
        return json({ error: "Embedding count mismatch" }, 502);
      }

      // Replace existing chunks
      await serviceSupabase.from("document_chunks").delete().eq("document_id", doc.id);
      const rows = chunks.map((c, i) => ({
        document_id: doc.id,
        page_number: c.page_number,
        chunk_index: c.chunk_index,
        content: c.content,
        embedding: JSON.stringify(vectors[i]),
      }));
      const INSERT_BATCH = 50;
      for (let i = 0; i < rows.length; i += INSERT_BATCH) {
        const { error: insertError } = await serviceSupabase.from("document_chunks").insert(rows.slice(i, i + INSERT_BATCH));
        if (insertError) {
          return json({ error: `Failed to store embeddings: ${insertError.message}` }, 500);
        }
      }

      await serviceSupabase.from("documents").update({ status: "ready" }).eq("id", doc.id);
      return json({ chunks: rows.length }, 200);
    }

    return json({ error: "Unknown action" }, 400);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Unexpected error" }, 500);
  }
});
