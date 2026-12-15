const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const SARVAM_BASE = "https://api.sarvam.ai";

// Only these actions are allowed; each maps to a real Sarvam endpoint.
const ACTION_ROUTES: Record<string, { path: string }> = {
  "chat": { path: "/v2/chat/completions" },
  "tts": { path: "/text-to-speech" },
  "translate": { path: "/translate" },
  "doc-ai-parse": { path: "/doc-ai/v1/job/parse" },
  "doc-ai-status": { path: "/doc-ai/v1/job/status" },
  "doc-ai-results": { path: "/doc-ai/v1/job/results" },
};

function json(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    if (req.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }

    const apiKey = Deno.env.get("SARVAM_API_KEY");
    if (!apiKey) {
      return json({ error: "Sarvam API key is not configured on the server" }, 503);
    }

    const authHeader = req.headers.get("Authorization") ?? "";
    if (!authHeader.startsWith("Bearer ") || authHeader.length < 20) {
      return json({ error: "Not authenticated" }, 401);
    }

    const { action, payload } = await req.json();
    const route = ACTION_ROUTES[action];
    if (!route) {
      return json({ error: "Unknown action" }, 400);
    }

    const upstream = await fetch(`${SARVAM_BASE}${route.path}`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "api-subscription-key": apiKey,
        "Content-Type": "application/json",
        "Accept": "application/json",
      },
      body: JSON.stringify(payload ?? {}),
    });

    const text = await upstream.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }

    if (!upstream.ok) {
      return json(
        { error: "Sarvam API request failed", status: upstream.status, detail: data },
        upstream.status
      );
    }

    return json(data, 200);
  } catch (err) {
    return json(
      { error: err instanceof Error ? err.message : "Unexpected error" },
      500
    );
  }
});
