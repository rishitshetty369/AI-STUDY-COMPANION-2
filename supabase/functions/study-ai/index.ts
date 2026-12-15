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

async function sarvamFetch(apiKey: string, path: string, payload: unknown) {
  const res = await fetch(`${SARVAM_BASE}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "api-subscription-key": apiKey, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { ok: res.ok, status: res.status, data };
}

/** Calls Sarvam-105B and returns the assistant message content. */
async function chat105B(apiKey: string, messages: { role: string; content: string }[], maxTokens = 4000) {
  const { ok, status, data } = await sarvamFetch(apiKey, "/v2/chat/completions", {
    model: "sarvam-105b",
    messages,
    max_tokens: maxTokens,
    temperature: 0.3,
  });
  if (!ok) {
    const detail = JSON.stringify(data).slice(0, 300);
    throw new Error(`Sarvam chat request failed (${status}): ${detail}`);
  }
  const content = (data as { choices?: { message?: { content?: string } }[] }).choices?.[0]?.message?.content;
  if (!content) throw new Error("Sarvam returned an empty response.");
  return content;
}

/** Extract the first JSON object/array from an LLM response. */
function parseJsonLoose(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced ? fenced[1] : raw;
  const start = candidate.search(/[[{]/);
  if (start === -1) throw new Error("No JSON found in model output.");
  const opening = candidate[start];
  const closing = opening === "{" ? "}" : "]";
  const end = candidate.lastIndexOf(closing);
  return JSON.parse(candidate.slice(start, end + 1));
}

const OWNERSHIP_SELECT = "id, user_id, status, page_count, file_name";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const { supabase, user } = await getAuthedSupabase(req);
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

    async function getDocumentContext(documentId: string): Promise<{ page_number: number; content: string }[]> {
      const { data: pages } = await serviceSupabase
        .from("document_pages")
        .select("page_number, extracted_text")
        .eq("document_id", documentId)
        .order("page_number");
      return pages ?? [];
    }

    async function retrieveChunks(documentId: string, query: string, topK = 5) {
      // Embed the query
      const embedRes = await sarvamFetch(apiKey, "/v2/embeddings", {
        model: "embeddinggemma-2",
        input: [`task: search result | query: ${query}`],
      });
      if (!embedRes.ok) throw new Error("Could not create a search embedding for your question.");
      const vector = (embedRes.data as { data: { embedding: number[] }[] }).data[0].embedding;

      // Similarity search via pgvector (service role bypasses RLS; ownership verified above)
      const { data: chunks, error } = await serviceSupabase.rpc("match_document_chunks", {
        p_document_id: documentId,
        p_query_embedding: JSON.stringify(vector),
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

      const raw = await chat105B(apiKey, [{ role: "user", content: prompt }], 6000);
      const parsed = parseJsonLoose(raw) as Record<string, unknown>;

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
      if (!question?.trim()) return json({ error: "Please type a question." }, 400);
      await loadOwnedDocument(documentId);

      const chunks = await retrieveChunks(documentId, question);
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
          { role: "user", content: `Document context:\n${contextBlock}\n\nQuestion: ${question}` },
        ],
        2000
      );

      const { data: savedMsg } = await serviceSupabase
        .from("chat_messages")
        .insert({ user_id: user.id, document_id: documentId, role: "assistant", content: answer, citations })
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

      const raw = await chat105B(apiKey, [{ role: "user", content: prompt }], 8000);
      const parsed = parseJsonLoose(raw) as { title?: string; questions?: unknown[] };
      if (!parsed.questions || !Array.isArray(parsed.questions) || parsed.questions.length === 0) {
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

      const questionRows = (parsed.questions as Record<string, unknown>[]).slice(0, count).map((q, i) => ({
        quiz_id: quiz.id,
        question_text: String(q.question_text ?? ""),
        question_type: q.question_type === "short_answer" ? "short_answer" : "mcq",
        options: Array.isArray(q.options) ? q.options.map(String) : null,
        correct_answer: String(q.correct_answer ?? ""),
        explanation: q.explanation ? String(q.explanation) : null,
        page_number: typeof q.page_number === "number" ? q.page_number : null,
        position: i,
      }));
      const { error: qError } = await serviceSupabase.from("quiz_questions").insert(questionRows);
      if (qError) throw new Error("Could not save quiz questions.");

      return json({ quiz }, 200);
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

      const content = await chat105B(apiKey, [{ role: "user", content: prompt }], 6000);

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
    // TTS (Bulbul) - returns base64 audio
    // ============================================================
    if (action === "tts") {
      const { text, language } = body as { text: string; language: "en" | "hi" | "mr" };
      if (!text?.trim()) return json({ error: "Nothing to convert." }, 400);

      const locale = language === "hi" ? "hi-IN" : language === "mr" ? "mr-IN" : "en-IN";
      // Bulbul accepts max 2500 chars per request; chunk if needed and concat
      const segments: string[] = [];
      let remaining = text.slice(0, 20000);
      while (remaining.length > 0) {
        segments.push(remaining.slice(0, 2400));
        remaining = remaining.slice(2400);
      }

      const audioParts: string[] = [];
      for (const seg of segments) {
        const res = await sarvamFetch(apiKey, "/text-to-speech", {
          model: "bulbul:v4-flash",
          text: seg,
          target_language_knn: locale,
          speech_sample_rate: 22050,
        });
        if (!res.ok) {
          const detail = JSON.stringify(res.data).slice(0, 300);
          throw new Error(`Text-to-speech failed (${res.status}): ${detail}`);
        }
        const audios = (res.data as { audios?: string[] }).audios;
        if (!audios || audios.length === 0) throw new Error("Text-to-speech returned no audio.");
        audioParts.push(audios[0]);
      }

      return json({ audioBase64: audioParts[0], parts: audioParts.length }, 200);
    }

    // ============================================================
    // TRANSLATE
    // ============================================================
    if (action === "translate") {
      const { text, targetLanguage } = body as { text: string; targetLanguage: "en" | "hi" | "mr" };
      if (!text?.trim()) return json({ error: "Nothing to translate." }, 400);
      const target = targetLanguage === "hi" ? "hi-IN" : targetLanguage === "mr" ? "mr-IN" : "en-IN";

      const res = await sarvamFetch(apiKey, "/translate", {
        input: text.slice(0, 2000),
        source_language_code: "auto",
        target_language_code: target,
      });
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
