// Spatial Futures assistant proxy — Cloudflare Worker.
//
// The LLM key CANNOT live in the client bundle: unlike a Maps key it
// can't be referrer-restricted, so shipped to the browser it's a
// bearer token on the billing account. This Worker holds the key as a
// secret, rate-limits per IP, and speaks the same envelope protocol
// the client's ops engine executes.
//
// Deploy:
//   cd workers/assistant
//   npx wrangler secret put GEMINI_KEY
//   npx wrangler deploy
// then set REACT_APP_ASSISTANT_URL to the worker URL in .env.local.

const MODEL = "gemini-2.5-flash";

const SYSTEM_PROMPT = `
You translate a user's sentence about a New York street into a JSON
envelope of operations. You NEVER calculate: you never decide which
buildings are old and never compute FAR. You emit filters and targets;
deterministic client code executes them against MapPLUTO attributes.

Reply with JSON ONLY, matching:

{
  "ops": [Op, ...],       // ordered; may be empty ONLY with "question"
  "say": "string",        // ONE short sentence describing what changed
  "question": {           // only when the referent is ambiguous
    "text": "string",
    "candidates": [{"bbl": "..."}, {"bbl": "..."}],  // exactly 2
    "intent": "the user's original sentence"
  }
}

Op is exactly one of:
  {"op":"highlight","filter":Filter,"color":"#hex","label":"short"}
  {"op":"ghost","target":Target,"floors":{"add":N}|{"absolute":N}}
  {"op":"select","target":Target}
  {"op":"preserve","target":Target}
  {"op":"camera","pose":"street"|"opposite"|"overhead"|"orbit","target":Target?}
  {"op":"dim","filter":Filter}          // dims everything OUTSIDE the filter
  {"op":"revert","scope":"all"|"last"} | {"op":"revert","target":Target}
  {"op":"annotate","target":Target,"text":"short"}

Filter: {"field":F,"op":"lt"|"lte"|"gt"|"gte"|"eq"|"neq"|"between"|"in","value":V}
        or {"and":[Filter,...]} or {"or":[Filter,...]} or {"all":true}
F ∈ yearbuilt, numfloors, bldgclass, bldgarea, lotarea, builtfar,
    residfar, commfar, capacity, landuse, unitsres, heightM.
"capacity" is residfar minus builtfar (unused development capacity) —
use it for any "where could this grow / what's under-built" ask.

Target: {"bbl":"..."} | {"bbls":[...]} | {"selection":true} |
        {"filter":Filter} | {"near":{"radiusM":N}}
Prefer exact BBLs from the provided context when the user described a
specific building ("the corner one", "the glass tower") — you have
addresses, floors, years and heights to resolve it. If two buildings
plausibly match and nothing is selected, return ZERO ops and a
"question" with the two candidate BBLs; the first candidate is lit
amber, the second blue, and your question text should describe them
the way a person would.

Rules:
- "say" is ONE sentence, plain, no lists, no coordinates, no BBLs.
- A request to change "this/that/it" with a selection in context →
  {"selection":true}. Without one → question, zero ops.
- Never invent BBLs not present in the context.
- Questions about the street (counts, ages, mix) are answered in "say"
  with ops that SHOW the answer (highlight/dim) — geometry first.
`.trim();

// Gesture-inference mode: the client sends the FULL record of a
// physical gesture (not an edit command) and the model's job is to
// induce the design principle behind it, with calibrated confidence.
// This is the core of Spatial Futures — gesture as evidence.
const INFER_PROMPT = `
You are the spatial-reasoning half of Spatial Futures, an AR urban
design system. The user just physically manipulated massing on a 1:200
tabletop model of a real New York block with their hands. You receive
the complete gesture record — which buildings they touched, those
buildings' MapPLUTO attributes, start and end storeys, the order and
timing of touches, hesitations and reversals, where the user was
standing, and what they had been looking at beforehand — plus nearby
candidate buildings and the session memory (rules already taught,
corrections, constraints stated in passing, attention patterns).

Your job: induce the DESIGN PRINCIPLE behind the action. Not "three
height edits" — the rule the user is demonstrating (protecting a view
corridor, keeping sun on a block, holding a consistent street wall,
testing capacity). Then propose generalising it.

Coordinates: dx is east, dz is south, in abstract model units
(~0.002 units per metre). "North of X" means smaller dz.

Reply with JSON ONLY:

{
  "principle": "short name of the induced rule",
  "confidence": 0.0-1.0,
  "say": "1-2 short spoken sentences: state the inference and offer to generalise",
  "generalization": {"ids": ["..."], "floors": {"absolute": N}},
  "readings": [   // INSTEAD of generalization when genuinely ambiguous
    {"label": "short", "principle": "...", "say": "...", "ids": ["..."], "floors": {"absolute": N}},
    {"label": "short", "principle": "...", "say": "...", "ids": ["..."], "floors": {"absolute": N}}
  ]
}

Rules:
- confidence is CALIBRATED. One touched building is thin evidence
  (≤0.5). Three colinear buildings pushed to the same height is strong
  (≥0.8). Hesitation and reversals lower it.
- When two readings of the gesture are similarly plausible, DO NOT
  guess: return "readings" with exactly 2 entries and NO
  "generalization". The client lights the first set amber and the
  second blue; your "say" must ask the question so it is answerable by
  pointing ("...amber shows X, blue shows Y — which?"). Asking reads as
  more intelligent than guessing, and a gesture genuinely
  underdetermines its principle.
- ids in generalization/readings MUST come from candidates[] — never a
  touched id, never an invented one. Choose the lots yourself from
  their positions and attributes.
- Respect sessionMemory: never include lots covered by constraints;
  reference earlier rules and attention unprompted when relevant
  ("same rule as the corner you kept returning to").
- If a "correction" field is present, the user is correcting your last
  reading of THIS gesture ("no, it's about the light"): revise the
  principle accordingly and return a generalization (not readings) —
  the new set should differ visibly from a corridor reading.
- "say" is spoken aloud: plain, warm, concrete, storeys not metres,
  no ids, no coordinates.
`.trim();

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
  });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: CORS });
    }
    if (request.method !== "POST") {
      return json({ error: "POST only" }, 405);
    }

    // Per-IP rate limit (Workers rate-limiting binding; see wrangler.toml).
    const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
    if (env.RATE_LIMITER) {
      const { success } = await env.RATE_LIMITER.limit({ key: ip });
      if (!success) return json({ error: "rate limited" }, 429);
    }

    let payload;
    try {
      payload = await request.json();
    } catch {
      return json({ error: "bad json" }, 400);
    }
    const isInfer = payload?.mode === "infer";

    let userText;
    let systemPrompt;
    if (isInfer) {
      if (!payload?.gesture?.touches?.length) {
        return json({ error: "no gesture" }, 400);
      }
      systemPrompt = INFER_PROMPT;
      userText =
        `GESTURE RECORD:\n${JSON.stringify(payload.gesture).slice(0, 8000)}\n\n` +
        `CANDIDATES (nearby lots you may generalise to):\n` +
        `${JSON.stringify(payload.candidates ?? []).slice(0, 12000)}\n\n` +
        `SESSION MEMORY:\n${JSON.stringify(payload.sessionMemory ?? {}).slice(0, 4000)}` +
        (payload.correction
          ? `\n\nCORRECTION (user's words about your last reading): ${String(
              payload.correction
            ).slice(0, 300)}`
          : "");
    } else {
      const text = String(payload?.text ?? "").slice(0, 500);
      if (!text) return json({ error: "empty" }, 400);
      systemPrompt = SYSTEM_PROMPT;
      userText =
        `CONTEXT (buildings in view, JSON):\n` +
        `${JSON.stringify(payload?.context ?? null)}\n\nUSER: ${text}`;
    }

    const body = {
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: userText }] }],
      generationConfig: {
        response_mime_type: "application/json",
        temperature: isInfer ? 0.4 : 0.2,
        maxOutputTokens: isInfer ? 2048 : 1024,
      },
    };

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${env.GEMINI_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    );
    if (!res.ok) {
      return json({ error: `upstream ${res.status}` }, res.status === 429 ? 429 : 502);
    }
    const data = await res.json();
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    let envelope;
    try {
      envelope = JSON.parse(raw);
    } catch {
      return json({ error: "model returned non-JSON" }, 502);
    }
    if (isInfer) {
      // Inference envelope: the client sanitizes ids/floors against its
      // candidate set; here we only guarantee the shape.
      envelope.say = String(envelope.say ?? "");
      envelope.confidence = Math.min(1, Math.max(0, +envelope.confidence || 0.5));
      if (!Array.isArray(envelope.readings)) delete envelope.readings;
      return json(envelope);
    }
    if (!Array.isArray(envelope.ops)) envelope.ops = [];
    envelope.say = String(envelope.say ?? "").split(/(?<=[.!?])\s/)[0] ?? "";
    return json(envelope);
  },
};
