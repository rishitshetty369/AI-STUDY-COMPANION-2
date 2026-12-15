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

async function getAuthedSupabase(req: Request) {
  const authHeader = req.headers.get("Authorization") ?? "";
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_ANON_KEY") ?? "",
    { global: { headers: { Authorization: authHeader } } }
  );
  const { data: { user } } = await supabase.auth.getUser();
  return { supabase, user };
}

async function sarvamFetch(
  apiKey: string,
  path: string,
  payload: unknown,
  options: { timeoutMs?: number; maxRetries?: number } = {}
) {
  const timeoutMs = options.timeoutMs ?? 55000;
  const maxRetries = options.maxRetries ?? 2;

  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(`${SARVAM_BASE}${path}`, {
        method: "POST",
        headers: {
          "api-subscription-key": apiKey,
          "Content-Type": "application/json",
          "Accept": "application/json",
        },
        body: JSON.stringify(payload),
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
        return { ok: true, status: res.status, data };
      }

      if (RETRYABLE_STATUSES.has(res.status) && attempt < maxRetries) {
        await sleep(getRetryDelayMs(res, attempt));
        continue;
      }

      return { ok: false, status: res.status, data };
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

interface Chat105BOptions {
  maxTokens?: number;
  temperature?: number;
  reasoningEffort?: "low" | "medium" | "high" | null;
}

/** Calls Sarvam-105B and retries on empty/whitespace content (e.g. reasoning exhaustion). */
async function chat105B(
  apiKey: string,
  messages: { role: string; content: string }[],
  maxTokensOrOptions: number | Chat105BOptions = 4000
) {
  const opts: Chat105BOptions = typeof maxTokensOrOptions === "number"
    ? { maxTokens: maxTokensOrOptions }
    : maxTokensOrOptions;
  const maxTokens = opts.maxTokens ?? 4000;
  const temperature = opts.temperature ?? 0.3;

  // On sarvam-105b, reasoning_content shares max_tokens; fall back to reasoning_effort: null on retry if content is empty.
  const effortPlan: ("low" | "medium" | "high" | null)[] = [
    opts.reasoningEffort === undefined ? "low" : opts.reasoningEffort,
    null,
    null,
  ];

  let lastDetail = "";
  for (let attempt = 0; attempt < effortPlan.length; attempt++) {
    const body: Record<string, unknown> = {
      model: "sarvam-105b",
      messages,
      max_tokens: maxTokens,
      temperature,
      reasoning_effort: effortPlan[attempt],
    };

    const { ok, status, data } = await sarvamFetch(apiKey, "/v2/chat/completions", body, {
      timeoutMs: 60000,
      maxRetries: 2,
    });

    if (!ok) {
      const detail = JSON.stringify(data).slice(0, 300);
      throw new Error(`Sarvam chat request failed (${status}): ${detail}`);
    }

    const choice = (data as {
      choices?: { message?: { content?: string | null; reasoning_content?: string | null }; finish_reason?: string }[];
    }).choices?.[0];
    const content = choice?.message?.content;
    if (typeof content === "string" && content.trim().length > 0) {
      return content;
    }

    lastDetail = choice?.finish_reason ? `finish_reason=${choice.finish_reason}` : "empty content";
    if (attempt < effortPlan.length - 1) {
      await sleep(700 * (attempt + 1));
    }
  }

  throw new Error(`Sarvam returned an empty response (${lastDetail}).`);
}

function stripMarkdownFences(raw: string): string {
  const closed = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (closed) return closed[1];
  const unclosed = raw.match(/```(?:json)?\s*([\s\S]*)$/i);
  if (unclosed) return unclosed[1];
  return raw;
}

function findBalancedJsonEnd(text: string): number {
  let inString = false;
  let escaped = false;
  const stack: string[] = [];

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{" || ch === "[") {
      stack.push(ch);
    } else if (ch === "}" || ch === "]") {
      const top = stack[stack.length - 1];
      if ((ch === "}" && top === "{") || (ch === "]" && top === "[")) {
        stack.pop();
        if (stack.length === 0) return i;
      }
    }
  }
  return -1;
}

function scanJsonState(text: string) {
  let inString = false;
  let escaped = false;
  const stack: string[] = [];

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{" || ch === "[") {
      stack.push(ch);
    } else if (ch === "}" || ch === "]") {
      const top = stack[stack.length - 1];
      if ((ch === "}" && top === "{") || (ch === "]" && top === "[")) {
        stack.pop();
      }
    }
  }
  return { inString, escaped, stack };
}

function cleanTruncatedTail(fragment: string): string {
  let s = fragment.trimEnd();
  const state = scanJsonState(s);

  if (state.inString) {
    if (state.escaped) s = s.slice(0, -1);
    s += '"';
  }

  for (let pass = 0; pass < 6; pass++) {
    const prev = s;
    s = s.trimEnd().replace(/,\s*$/, "");

    // Trailing incomplete object property with missing value: `"key":`
    if (/:\s*$/.test(s)) {
      s = s.replace(/,?\s*"(?:[^"\\]|\\.)*"\s*:\s*$/, "");
    }

    // Trailing incomplete primitive literal after `:` or `[` or `,` (e.g. `tru`, `fal`, `nul`, `-`)
    s = s.replace(/([:[,]\s*)(?:true|false|null|-?\d+(?:\.\d*)?(?:[eE][+-]?\d*)?)?([A-Za-z_-]+)$/, (m, prefix, word) => {
      if (word === "true" || word === "false" || word === "null") return m;
      return prefix;
    });
    s = s.replace(/([:[,]\s*)-$/, "$1");

    // If inside an object and the tail is a dangling `"key"` with no `:`, remove it
    const curState = scanJsonState(s);
    if (curState.stack[curState.stack.length - 1] === "{") {
      const danglingKey = s.match(/(?:^|[{,])\s*"(?:[^"\\]|\\.)*"\s*$/);
      if (danglingKey) {
        s = s.slice(0, s.length - danglingKey[0].length + (danglingKey[0].startsWith("{") ? 1 : 0));
      }
    }

    s = s.trimEnd().replace(/,\s*$/, "");
    if (s === prev) break;
  }

  const finalState = scanJsonState(s);
  while (finalState.stack.length > 0) {
    const open = finalState.stack.pop();
    s += open === "{" ? "}" : "]";
  }
  return s;
}

function findTopLevelCommas(text: string): number[] {
  const commas: number[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === ",") commas.push(i);
  }
  return commas;
}

/** Extract and salvage JSON from an LLM response, including truncated outputs. */
function parseJsonLoose(raw: string): unknown {
  const candidate = stripMarkdownFences(raw);
  const start = candidate.search(/[[{]/);
  if (start === -1) throw new Error("No JSON found in model output.");
  const slice = candidate.slice(start);

  const balancedEnd = findBalancedJsonEnd(slice);
  if (balancedEnd !== -1) {
    const exact = slice.slice(0, balancedEnd + 1);
    try {
      return JSON.parse(exact);
    } catch {
      // Remove trailing commas before closing brackets/braces and retry
      const cleaned = exact.replace(/,\s*([}\]])/g, "$1");
      try {
        return JSON.parse(cleaned);
      } catch {
        // Fall through to truncation repair
      }
    }
  }

  // Attempt direct salvage of truncated JSON
  const repaired = cleanTruncatedTail(slice);
  try {
    return JSON.parse(repaired);
  } catch {
    // Roll back comma-by-comma from the end until a valid prefix can be closed cleanly
    const commas = findTopLevelCommas(slice);
    for (let i = commas.length - 1; i >= 0 && commas.length - i <= 25; i--) {
      const prefix = slice.slice(0, commas[i]);
      try {
        return JSON.parse(cleanTruncatedTail(prefix));
      } catch {
        continue;
      }
    }
  }

  throw new Error("Could not parse JSON from model output.");
}

function concatWavBase64(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";

  const decoded: Uint8Array[] = [];
  for (const p of parts) {
    const bin = atob(p);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    decoded.push(bytes);
  }

  const findDataChunk = (wav: Uint8Array): { dataOffset: number; dataSize: number } | null => {
    if (wav.length < 44) return null;
    const riff = String.fromCharCode(wav[0], wav[1], wav[2], wav[3]);
    const wave = String.fromCharCode(wav[8], wav[9], wav[10], wav[11]);
    if (riff !== "RIFF" || wave !== "WAVE") return null;

    let offset = 12;
    while (offset + 8 <= wav.length) {
      const id = String.fromCharCode(wav[offset], wav[offset + 1], wav[offset + 2], wav[offset + 3]);
      const size = wav[offset + 4] | (wav[offset + 5] << 8) | (wav[offset + 6] << 16) | (wav[offset + 7] << 24);
      if (id === "data") {
        return { dataOffset: offset + 8, dataSize: Math.min(size >>> 0, wav.length - (offset + 8)) };
      }
      offset += 8 + (size >>> 0) + ((size & 1) === 1 ? 1 : 0);
    }
    return null;
  };

  const firstInfo = findDataChunk(decoded[0]);
  if (!firstInfo) return parts[0];

  const header = decoded[0].slice(0, firstInfo.dataOffset);
  const pcmChunks: Uint8Array[] = [decoded[0].slice(firstInfo.dataOffset, firstInfo.dataOffset + firstInfo.dataSize)];
  let totalPcm = pcmChunks[0].length;

  for (let i = 1; i < decoded.length; i++) {
    const info = findDataChunk(decoded[i]);
    if (!info) return parts[0];
    const pcm = decoded[i].slice(info.dataOffset, info.dataOffset + info.dataSize);
    pcmChunks.push(pcm);
    totalPcm += pcm.length;
  }

  const combined = new Uint8Array(header.length + totalPcm);
  combined.set(header, 0);
  let cursor = header.length;
  for (const pcm of pcmChunks) {
    combined.set(pcm, cursor);
    cursor += pcm.length;
  }

  // Update RIFF chunk size (offset 4) and data subchunk size (header.length - 4)
  const view = new DataView(combined.buffer);
  view.setUint32(4, combined.length - 8, true);
  view.setUint32(header.length - 4, totalPcm, true);

  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < combined.length; i += CHUNK) {
    binary += String.fromCharCode(...combined.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function splitTtsSegments(text: string, maxLen = 2400): string[] {
  const segments: string[] = [];
  let remaining = text.slice(0, 20000).trim();
  while (remaining.length > 0) {
    if (remaining.length <= maxLen) {
      segments.push(remaining);
      break;
    }
    let cut = remaining.lastIndexOf(". ", maxLen);
    if (cut < maxLen * 0.5) cut = remaining.lastIndexOf(" ", maxLen);
    if (cut <= 0) cut = maxLen;
    else cut += 1;
    segments.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  return segments;
}

const OWNERSHIP_SELECT = "id, user_id, status, page_count, file_name";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const { user } = await getAuthedSupabase(req);
    if (!user) return json({ error: "Not authenticated" }, 401);

    const apiKey = Deno.env.get("SARVAM_API_KEY");
    if (!apiKey) {
      return json({ error: "Sarvam API key is not configured on the server" }, 503);
    }

    const serviceSupabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
    );

    const body = await req.json();
    const action = body.action as string;

    // ---------- helpers needing serviceSupabase ----------
    async function loadOwnedDocument(documentId: string) {
      const { data: doc } = await serviceSupabase
        .from("documents")
        .select(OWNERSHIP_SELECT)
        .eq("id", documentId)
        .maybeSingle();
      if (!doc || doc.user_id !== user.id) throw new Error("Document not found");
      if (doc.status !== "ready") throw new Error("This document is still being processed or failed. Check My Documents.");
      return doc;
    }

    async function getDocumentContext(documentId: string): Promise<{ page_number: number; extracted_text: string }[]> {
      const { data: pages } = await serviceSupabase
        .from("document_pages")
        .select("page_number, extracted_text")
        .eq("document_id", documentId)
        .order("page_number");
      return pages ?? [];
    }

    async function retrieveChunks(documentId: string, query: string, topK = 5) {
      // Embed the query
      const embedRes = await sarvamFetch(apiKey!, "/v2/embeddings", {
        model: "embeddinggemma-2",
        input: [`task: search result | query: ${query}`],
      }, { timeoutMs: 30000, maxRetries: 2 });
      if (!embedRes.ok) throw new Error("Could not create a search embedding for your question.");
      const vector = (embedRes.data as { data: { embedding: number[] }[] }).data[0].embedding;

      // Pass numeric array directly so jsonb receives a JSON array (no extra string-quoting)
      const { data: chunks, error } = await serviceSupabase.rpc("match_document_chunks", {
        p_document_id: documentId,
        p_query_embedding: vector,
        p_match_count: topK,
      });
      if (error) throw new Error(`Retrieval failed: ${error.message}`);
      return (chunks ?? []) as { page_number: number; content: string; similarity: number }[];
    }

    // ============================================================
    // NOTES
    // ============================================================
    if (action === "generate-notes") {
      const { documentId, length, language } = body as { documentId: string; length: "short" | "medium" | "detailed"; language: string };
      const doc = await loadOwnedDocument(documentId);
      const pages = await getDocumentContext(documentId);
      if (pages.length === 0) throw new Error("No extracted text found for this document.");

      const fullText = pages.map((p) => `[Page ${p.page_number}]\n${p.extracted_text}`).join("\n\n").slice(0, 90000);

      const lengthGuide = {
        short: "Keep each section very brief (1-2 line entries, max 5 points per section).",
        medium: "Use moderate detail (2-4 sentences per point, max 8 points per section).",
        detailed: "Be thorough and detailed (4-6 sentences per point, up to 12 points per section, include examples where helpful).",
      }[length];

      const langGuide = language === "en"
        ? "Write everything in English."
        : language === "hi"
          ? "Write everything in Hindi (Devanagari script)."
          : "Write everything in Marathi (Devanagari script).";

      const prompt = `You are a study-notes generator for students. Based ONLY on the study material below, produce notes as JSON with exactly these keys:
{
  "summary": "a chapter summary as flowing text",
  "short_notes": [{ "heading": "...", "text": "..." }],
  "definitions": [{ "term": "...", "definition": "..." }],
  "important_points": ["..."],
  "formulas": [{ "formula": "...", "explanation": "..." }]
}
Rules: ${lengthGuide} ${langGuide} Only include content that appears in the material. If there are no formulas, return an empty array for "formulas". Output ONLY the JSON object, no surrounding text.

STUDY MATERIAL:
${fullText}`;

      const raw = await chat105B(apiKey, [{ role: "user", content: prompt }], { maxTokens: 6000, reasoningEffort: "low" });
      const parsedRaw = parseJsonLoose(raw) as Record<string, unknown>;
      const parsed = {
        summary: typeof parsedRaw.summary === "string" ? parsedRaw.summary : "",
        short_notes: Array.isArray(parsedRaw.short_notes) ? parsedRaw.short_notes : [],
        definitions: Array.isArray(parsedRaw.definitions) ? parsedRaw.definitions : [],
        important_points: Array.isArray(parsedRaw.important_points) ? parsedRaw.important_points : [],
        formulas: Array.isArray(parsedRaw.formulas) ? parsedRaw.formulas : [],
      };

      const { data: saved, error: saveError } = await serviceSupabase
        .from("notes")
        .insert({
          user_id: user.id,
          document_id: documentId,
          length,
          title: `${doc.file_name} (${length})`,
          content: parsed,
        })
        .select()
        .maybeSingle();
      if (saveError) throw new Error(`Could not save notes: ${saveError.message}`);
      return json({ note: saved }, 200);
    }

    // ============================================================
    // CHAT (RAG)
    // ============================================================
    if (action === "chat") {
      const { documentId, question, language } = body as { documentId: string; question: string; language: string };
      const trimmedQuestion = question?.trim();
      if (!trimmedQuestion) return json({ error: "Please type a question." }, 400);
      await loadOwnedDocument(documentId);

      let chunks: { page_number: number; content: string; similarity: number }[] = [];
      try {
        chunks = await retrieveChunks(documentId, trimmedQuestion);
      } catch (retrievalErr) {
        console.error("Vector retrieval failed, falling back to document pages:", retrievalErr);
      }

      const langGuide = language === "en"
        ? "Answer in English."
        : language === "hi"
          ? "Answer in Hindi (Devanagari script)."
          : "Answer in Marathi (Devanagari script).";

      let contextBlock = "";
      let citations: number[] = [];

      if (chunks.length > 0) {
        contextBlock = chunks
          .map((c, i) => `[Context ${i + 1} | Page ${c.page_number}]\n${c.content}`)
          .join("\n\n");
        citations = [...new Set(chunks.map((c) => c.page_number))].sort((a, b) => a - b);
      } else {
        // Fallback: use the first pages as context so chat still works
        const pages = await getDocumentContext(documentId);
        if (pages.length === 0) throw new Error("This document has no extractable text to chat with.");
        contextBlock = pages
          .slice(0, 8)
          .map((p) => `[Context from Page ${p.page_number}]\n${p.extracted_text.slice(0, 2000)}`)
          .join("\n\n");
        citations = pages.slice(0, 8).map((p) => p.page_number);
      }

      const system = `You are a helpful study assistant. Answer the student's question using ONLY the provided document context. ${langGuide} Always cite the page numbers you used like (Page 3). If the answer is not contained in the context, say clearly: "This is not covered in your uploaded document." and do not invent information.`;

      const answer = await chat105B(
        apiKey,
        [
          { role: "system", content: system },
          { role: "user", content: `Document context:\n${contextBlock}\n\nQuestion: ${trimmedQuestion}` },
        ],
        { maxTokens: 3000, reasoningEffort: "low" }
      );

      // Persist both user and assistant messages in chronological order
      const userCreatedAt = new Date().toISOString();
      const assistantCreatedAt = new Date(Date.now() + 1).toISOString();

      await serviceSupabase
        .from("chat_messages")
        .insert({
          user_id: user.id,
          document_id: documentId,
          role: "user",
          content: trimmedQuestion,
          citations: null,
          created_at: userCreatedAt,
        });

      const { data: savedMsg } = await serviceSupabase
        .from("chat_messages")
        .insert({
          user_id: user.id,
          document_id: documentId,
          role: "assistant",
          content: answer,
          citations,
          created_at: assistantCreatedAt,
        })
        .select()
        .maybeSingle();

      return json({ answer, citations, message: savedMsg }, 200);
    }

    // ============================================================
    // QUIZ
    // ============================================================
    if (action === "generate-quiz") {
      const { documentId, questionType, count, language } = body as {
        documentId: string; questionType: "mcq" | "short_answer" | "mixed"; count: number; language: string;
      };
      const doc = await loadOwnedDocument(documentId);
      const pages = await getDocumentContext(documentId);
      if (pages.length === 0) throw new Error("No extracted text found for this document.");
      const fullText = pages.map((p) => `[Page ${p.page_number}]\n${p.extracted_text}`).join("\n\n").slice(0, 80000);

      const langGuide = language === "en" ? "English" : language === "hi" ? "Hindi (Devanagari)" : "Marathi (Devanagari)";
      const typeGuide = questionType === "mcq"
        ? 'All questions must be "mcq" with exactly 4 options.'
        : questionType === "short_answer"
          ? 'All questions must be "short_answer" with options: null.'
          : 'Mix of "mcq" (with 4 options) and "short_answer" (options: null) questions.';

      const prompt = `You are an exam paper setter. Create a quiz of exactly ${count} questions based ONLY on the study material below. Output JSON:
{
  "title": "short quiz title",
  "questions": [
    { "question_text": "...", "question_type": "mcq" | "short_answer", "options": ["A","B","C","D"] or null, "correct_answer": "...", "explanation": "why this is correct", "page_number": 1 }
  ]
}
Rules: ${typeGuide} Write questions in ${langGuide}. "page_number" must be the page in the material the question came from. Output ONLY the JSON object.

STUDY MATERIAL:
${fullText}`;

      const raw = await chat105B(apiKey, [{ role: "user", content: prompt }], { maxTokens: 8000, reasoningEffort: "low" });
      const parsed = parseJsonLoose(raw) as { title?: string; questions?: Record<string, unknown>[] };
      const validQuestions = Array.isArray(parsed.questions)
        ? parsed.questions.filter((q) => q && typeof q.question_text === "string" && q.question_text.trim() && typeof q.correct_answer === "string" && q.correct_answer.trim())
        : [];
      if (validQuestions.length === 0) {
        throw new Error("The AI could not generate questions from this document.");
      }

      const { data: quiz, error: quizError } = await serviceSupabase
        .from("quizzes")
        .insert({
          user_id: user.id,
          document_id: documentId,
          title: parsed.title ?? `${doc.file_name} quiz`,
          question_type: questionType,
          status: "ready",
        })
        .select()
        .maybeSingle();
      if (quizError || !quiz) throw new Error("Could not save the quiz.");

      const questionRows = validQuestions.slice(0, count).map((q, i) => ({
        quiz_id: quiz.id,
        question_text: String(q.question_text ?? ""),
        question_type: q.question_type === "short_answer" ? "short_answer" : "mcq",
        options: Array.isArray(q.options) ? q.options.map(String) : null,
        correct_answer: String(q.correct_answer ?? ""),
        explanation: q.explanation ? String(q.explanation) : null,
        page_number: typeof q.page_number === "number" ? q.page_number : null,
        position: i,
      }));
      const { data: insertedQuestions, error: qError } = await serviceSupabase
        .from("quiz_questions")
        .insert(questionRows)
        .select()
        .order("position");
      if (qError) throw new Error("Could not save quiz questions.");

      return json({ quiz: { ...quiz, quiz_questions: insertedQuestions ?? [] } }, 200);
    }

    // ============================================================
    // EXAM PREP
    // ============================================================
    if (action === "exam-prep") {
      const { documentId, prepType, language } = body as {
        documentId: string; prepType: "two_mark" | "five_mark" | "important_questions" | "formula_sheet" | "quick_revision"; language: string;
      };
      const doc = await loadOwnedDocument(documentId);
      const pages = await getDocumentContext(documentId);
      if (pages.length === 0) throw new Error("No extracted text found for this document.");
      const fullText = pages.map((p) => `[Page ${p.page_number}]\n${p.extracted_text}`).join("\n\n").slice(0, 90000);

      const langGuide = language === "en" ? "English" : language === "hi" ? "Hindi (Devanagari)" : "Marathi (Devanagari)";
      const prompts: Record<string, string> = {
        two_mark: "Generate 8 likely 2-mark exam questions with concise, easy-to-remember answers (2-3 sentences each).",
        five_mark: "Generate 5 likely 5-mark exam questions with structured answers: a brief intro, 3-4 key points with explanation, and a short conclusion.",
        important_questions: "List the 10 most important exam questions from this material, ranked by likelihood of appearing in an exam, each with a brief hint on what to include in the answer.",
        formula_sheet: "Extract ALL formulas, theorems and key equations from the material. For each: the formula itself, what each variable means, and when to use it. If there are no formulas, say so explicitly.",
        quick_revision: "Create a rapid revision sheet: the absolute essentials in bullet form, organized by topic, that a student can read in 10 minutes before an exam.",
      };

      const prompt = `${prompts[prepType]} Write in ${langGuide}. Base everything ONLY on the study material below, citing page numbers like (Page 2) where used. Use clear markdown formatting with ## section headings and bullet points.

STUDY MATERIAL:
${fullText}`;

      const content = await chat105B(apiKey, [{ role: "user", content: prompt }], { maxTokens: 6000, reasoningEffort: "low" });

      const { data: saved, error: saveError } = await serviceSupabase
        .from("exam_prep")
        .insert({
          user_id: user.id,
          document_id: documentId,
          prep_type: prepType,
          title: `${doc.file_name} — ${prepType.replace("_", " ")}`,
          content,
        })
        .select()
        .maybeSingle();
      if (saveError) throw new Error(`Could not save: ${saveError.message}`);
      return json({ prep: saved }, 200);
    }

    // ============================================================
    // TTS (Bulbul) - returns combined base64 audio + all chunk parts
    // ============================================================
    if (action === "tts") {
      const { text, language } = body as { text: string; language: "en" | "hi" | "mr" };
      if (!text?.trim()) return json({ error: "Nothing to convert." }, 400);

      const locale = language === "hi" ? "hi-IN" : language === "mr" ? "mr-IN" : "en-IN";
      const segments = splitTtsSegments(text, 2400);

      const audioParts: string[] = [];
      for (const seg of segments) {
        const res = await sarvamFetch(apiKey, "/text-to-speech", {
          model: "bulbul:v3",
          text: seg,
          target_language_code: locale,
          speaker: "priya",
          speech_sample_rate: 22050,
          output_audio_codec: "wav",
        }, { timeoutMs: 30000, maxRetries: 2 });
        if (!res.ok) {
          const detail = JSON.stringify(res.data).slice(0, 300);
          throw new Error(`Text-to-speech failed (${res.status}): ${detail}`);
        }
        const audios = (res.data as { audios?: string[] }).audios;
        if (!audios || audios.length === 0) throw new Error("Text-to-speech returned no audio.");
        audioParts.push(audios[0]);
      }

      const audioBase64 = concatWavBase64(audioParts);
      return json({ audioBase64, audioParts, parts: audioParts.length }, 200);
    }

    // ============================================================
    // TRANSLATE
    // ============================================================
    if (action === "translate") {
      const { text, targetLanguage, sourceLanguage } = body as {
        text: string;
        targetLanguage: "en" | "hi" | "mr";
        sourceLanguage?: "en" | "hi" | "mr" | "auto";
      };
      if (!text?.trim()) return json({ error: "Nothing to translate." }, 400);
      const toLocale = (lang: string) => (lang === "hi" ? "hi-IN" : lang === "mr" ? "mr-IN" : "en-IN");
      const target = toLocale(targetLanguage);
      const source = !sourceLanguage || sourceLanguage === "auto" ? "auto" : toLocale(sourceLanguage);

      const res = await sarvamFetch(apiKey, "/translate", {
        model: "mayura:v1",
        input: text.slice(0, 2000),
        source_language_code: source,
        target_language_code: target,
      }, { timeoutMs: 30000, maxRetries: 2 });
      if (!res.ok) {
        const detail = JSON.stringify(res.data).slice(0, 300);
        throw new Error(`Translation failed (${res.status}): ${detail}`);
      }
      const translated = (res.data as { translated_text?: string }).translated_text;
      return json({ translatedText: translated ?? "" }, 200);
    }

    return json({ error: "Unknown action" }, 400);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Unexpected error" }, 500);
  }
});
