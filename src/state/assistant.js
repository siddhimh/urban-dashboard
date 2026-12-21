// Assistant — translation layer between language and the ops engine.
//
// The model's ONLY output is a JSON envelope: an ordered list of ops
// plus a single short sentence describing what changed. It never
// decides which buildings are old and never computes FAR — filters are
// evaluated deterministically in ops-engine against PLUTO fields.
//
// Three sources produce identical envelopes, in priority order:
//
//   1. The Cloudflare Worker proxy (REACT_APP_ASSISTANT_URL). The LLM
//      key lives THERE, never in this bundle — in a client bundle it's
//      a bearer token on the billing account.
//   2. A deterministic local parser for the demo-critical phrasings.
//   3. A five-batch demo reel that activates when no endpoint is
//      configured or quota is spent, so the piece still demonstrates
//      itself months from now.
//
// Prose comes AFTER the geometry moves, never instead of it.

import {
  applyEnvelope,
  answerQuestionWithBBL,
  getOpsState,
  undo,
  CANDIDATE_COLORS,
  COLOR_WORDS,
} from "./ops-engine";
import { handleIntentUtterance } from "./intent-engine";
import {
  getEvidenceSummary,
  maybeCaptureConstraint,
} from "./evidence-store";

const ENDPOINT = process.env.REACT_APP_ASSISTANT_URL;

// ── Demo reel ─────────────────────────────────────────────────────
// Five hard-coded operation batches, written against filters (not
// BBLs) so they land on any Manhattan block.

export const DEMO_BATCHES = [
  {
    ops: [
      {
        op: "highlight",
        filter: { field: "yearbuilt", op: "lt", value: 1940 },
        color: "#f59e0b",
        label: "Pre-war",
      },
    ],
    say: "The amber buildings were all built before 1940.",
  },
  {
    ops: [
      { op: "dim", filter: { field: "capacity", op: "gt", value: 1.5 } },
      {
        op: "highlight",
        filter: { field: "capacity", op: "gt", value: 1.5 },
        color: "#14b8a6",
        label: "Unused capacity",
      },
    ],
    say: "The teal lots still have unused development capacity under current zoning.",
  },
  {
    ops: [
      {
        op: "ghost",
        target: { filter: { field: "capacity", op: "gt", value: 1.5 } },
        floors: { add: 3 },
      },
      { op: "camera", pose: "orbit" },
    ],
    say: "Three added floors on the under-built lots, shown as glass massing.",
  },
  {
    ops: [
      {
        op: "preserve",
        target: { filter: { field: "yearbuilt", op: "lt", value: 1920 } },
      },
      { op: "camera", pose: "street" },
    ],
    say: "The oldest buildings are now locked and won't be changed.",
  },
  {
    ops: [{ op: "revert", scope: "all" }, { op: "camera", pose: "overhead" }],
    say: "Back to the street as it exists today.",
  },
];

let demoStep = 0;
let quotaSpent = false;

// ── Worker client ─────────────────────────────────────────────────

// Compact context: enough for the model to resolve descriptors and
// pick BBLs, small enough to send on every turn.
function buildContext() {
  const s = getOpsState();
  if (!s.twin) return null;
  const buildings = s.twin.buildings.slice(0, 180).map((b) => ({
    bbl: b.bbl,
    address: b.address,
    yearbuilt: b.yearbuilt,
    floors: b.numfloors,
    class: b.bldgclass,
    capacity: b.capacityFar != null ? +b.capacityFar.toFixed(2) : null,
    heightM: Math.round(b.heightM),
    ...(s.selection === b.bbl ? { selected: true } : null),
    ...(s.preserved.has(b.bbl) ? { preserved: true } : null),
    ...(s.highlights.has(b.bbl)
      ? { highlightColor: s.highlights.get(b.bbl).color }
      : null),
    ...(s.ghosts.has(b.bbl)
      ? { ghostToFloors: s.ghosts.get(b.bbl).toFloors }
      : null),
  }));
  return {
    buildings,
    selection: s.selection,
    question: s.question
      ? { text: s.question.text, candidates: s.question.candidates }
      : null,
    candidateColors: CANDIDATE_COLORS,
    // Session memory rides along on every turn: rules taught through
    // gesture, corrections, constraints stated in passing, attention
    // patterns. Remembered context surfacing unprompted is the
    // strongest intelligence signal available.
    sessionMemory: getEvidenceSummary(),
  };
}

async function askWorker(text) {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, context: buildContext() }),
  });
  if (res.status === 429 || res.status === 402 || res.status === 403) {
    quotaSpent = true;
    throw new Error(`assistant quota ${res.status}`);
  }
  if (!res.ok) throw new Error(`assistant ${res.status}`);
  const envelope = await res.json();
  if (!envelope || (!Array.isArray(envelope.ops) && !envelope.question)) {
    throw new Error("assistant returned no envelope");
  }
  return envelope;
}

// ── Local parser (fallback + tool-free demo path) ─────────────────

function parseCount(text, fallback) {
  const m = text.match(/(\d+)\s*(more\s+)?(floors?|stories|storeys)/);
  if (m) return Math.max(1, parseInt(m[1], 10));
  const words = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
  const lone = text.match(/\b(one|two|three|four|five|six|\d+)\b/);
  if (lone) return words[lone[1]] ?? Math.max(1, parseInt(lone[1], 10) || fallback);
  return fallback;
}

// "this building" with nothing selected has no referent: return zero
// ops, light two candidates, ask the way a person would.
function disambiguation(intentText) {
  const s = getOpsState();
  const twin = s.twin;
  if (!twin || twin.buildings.length < 2) return null;
  const scored = twin.buildings
    .map((b) => ({
      b,
      d:
        (b.centroid.lat - twin.center.lat) ** 2 +
        (b.centroid.lng - twin.center.lng) ** 2,
    }))
    .sort((x, y) => x.d - y.d)
    .slice(0, 2)
    .map((x) => x.b);
  const describe = (b) => {
    const bits = [];
    if (b.numfloors) bits.push(`${Math.round(b.numfloors)}-story`);
    const name = (b.address ?? "building").toLowerCase();
    bits.push(`one at ${name}`);
    return bits.join(" ");
  };
  return {
    ops: [],
    say: `Which one — the ${describe(scored[0])} in amber, or the ${describe(
      scored[1]
    )} in blue? Tap it or say the color.`,
    question: {
      text: "Which building do you mean?",
      candidates: scored.map((b) => ({ bbl: b.bbl })),
      intent: intentText,
    },
  };
}

// Deterministic envelopes for the demo-critical phrasings. Returns
// null when the sentence needs a real model.
export function parseLocal(rawText, { forcedBBL = null } = {}) {
  const text = String(rawText ?? "").trim().toLowerCase();
  if (!text) return null;
  const s = getOpsState();

  // Answering a pending question by color word.
  if (s.question && !forcedBBL) {
    for (const [word, idx] of Object.entries(COLOR_WORDS)) {
      if (text.includes(word) && s.question.candidates[idx]) {
        const bbl = s.question.candidates[idx].bbl;
        const intent = s.question.intent;
        answerQuestionWithBBL(bbl);
        return parseLocal(intent, { forcedBBL: bbl });
      }
    }
  }

  const selection = forcedBBL ?? s.selection;
  const target = forcedBBL
    ? { bbl: forcedBBL }
    : s.selection
    ? { selection: true }
    : null;

  if (/\b(undo|go back|take that back)\b/.test(text)) {
    return { ops: [{ op: "revert", scope: "last" }], say: "Undone." };
  }
  if (/\b(start over|clear everything|reset everything|revert all)\b/.test(text)) {
    return { ops: [{ op: "revert", scope: "all" }], say: "Everything is back to how the street exists today." };
  }
  if (/opposite|other side|across the street/.test(text)) {
    return { ops: [{ op: "camera", pose: "opposite" }], say: "Same block, from the opposite sidewalk." };
  }
  if (/\b(street level|from the street|eye level|sidewalk)\b/.test(text)) {
    return { ops: [{ op: "camera", pose: "street" }], say: "Down at street level." };
  }
  if (/\b(overhead|top down|from above|bird)\b/.test(text)) {
    return { ops: [{ op: "camera", pose: "overhead" }], say: "The block from above." };
  }
  if (/\b(orbit|around the block|spin)\b/.test(text)) {
    return { ops: [{ op: "camera", pose: "orbit" }], say: "Circling the block." };
  }
  if (/\b(older|oldest|prewar|pre-war|historic)\b/.test(text) && /\b(highlight|show|which|find|mark)\b/.test(text)) {
    return {
      ops: [
        {
          op: "highlight",
          filter: { field: "yearbuilt", op: "lt", value: 1940 },
          color: "#f59e0b",
          label: "Pre-war",
        },
      ],
      say: "The amber buildings were built before 1940.",
    };
  }
  if (/\b(grow|capacity|underbuilt|under-built|develop|development|potential|add height|where could)\b/.test(text)) {
    return {
      ops: [
        {
          op: "highlight",
          filter: { field: "capacity", op: "gt", value: 1 },
          color: "#14b8a6",
          label: "Unused capacity",
        },
      ],
      say: "The teal lots have unused development capacity under current zoning.",
    };
  }
  if (/\b(dim|fade|mute)\b/.test(text)) {
    return {
      ops: [{ op: "dim", filter: { field: "yearbuilt", op: "lt", value: 1940 } }],
      say: "Everything but the pre-war buildings is dimmed.",
    };
  }
  if (/\b(preserve|protect|keep|lock)\b/.test(text)) {
    if (/\bold(er|est)?|prewar|pre-war|historic\b/.test(text)) {
      return {
        ops: [
          {
            op: "preserve",
            target: { filter: { field: "yearbuilt", op: "lt", value: 1940 } },
          },
        ],
        say: "The pre-war buildings are locked and won't be changed.",
      };
    }
    if (!target) return disambiguation(rawText);
    return { ops: [{ op: "preserve", target }], say: "Locked — it won't be changed." };
  }
  if (/\b(reduce|lower|shrink|shorter|smaller)\b/.test(text)) {
    if (!target) return disambiguation(rawText);
    const n = parseCount(text, 2);
    const b = selection ? s.twin?.byBBL.get(selection) : null;
    const from = Math.max(1, Math.round(b?.numfloors ?? 2));
    return {
      ops: [{ op: "ghost", target, floors: { absolute: Math.max(1, from - n) } }],
      say: `Brought it down by ${n} floor${n > 1 ? "s" : ""}.`,
    };
  }
  if (/\b(add|test|raise|taller|extra|more)\b/.test(text) && /\b(floors?|stories|storeys|height|massing)\b/.test(text)) {
    const n = parseCount(text, 3);
    const t =
      target ??
      (s.highlights.size
        ? { bbls: [...s.highlights.keys()] }
        : { filter: { field: "capacity", op: "gt", value: 1 } });
    return {
      ops: [{ op: "ghost", target: t, floors: { add: n } }],
      say: `Testing ${n} added floor${n > 1 ? "s" : ""} as glass massing — drag the scrub to compare.`,
    };
  }
  if (/\b(this|that|it)\b/.test(text) && !selection) {
    // Referent-free command we couldn't otherwise parse.
    return disambiguation(rawText);
  }
  return null;
}

// ── Suggestions: three, rotating contextually after every action ──

export function getSuggestions() {
  const s = getOpsState();
  if (s.question) {
    return ["The amber one", "The blue one", "Never mind"];
  }
  if (s.ghosts.size) {
    return [
      "Show it from the opposite sidewalk",
      "Reduce that by two floors",
      "Preserve the pre-war buildings",
    ];
  }
  if (s.highlights.size) {
    return [
      "Test three added floors on those",
      "Dim everything else",
      "Look at it from the street",
    ];
  }
  return [
    "Highlight the pre-war buildings",
    "Where could this street grow?",
    "Orbit the block",
  ];
}

// ── Entry point ───────────────────────────────────────────────────
// Returns { say } after the geometry has already moved.

export async function askAssistant(rawText) {
  const text = String(rawText ?? "").trim();
  if (!text) return { say: "" };

  // A constraint stated in passing ("nothing taller than the church")
  // is remembered from here on without being repeated.
  maybeCaptureConstraint(text);

  // A pending gesture inference owns the conversation: "yes, carry it
  // on", "no, it's about the light", "the amber one" answer the intent
  // engine, not the ops parser.
  const intentReply = await handleIntentUtterance(text);
  if (intentReply) return intentReply;

  // Endpoint first, when configured and not out of quota.
  if (ENDPOINT && !quotaSpent) {
    try {
      const envelope = await askWorker(text);
      return applyEnvelope(envelope, { sourceText: text });
    } catch (err) {
      console.warn("assistant worker unavailable — local fallback:", err);
    }
  }

  const local = parseLocal(text);
  if (local) return applyEnvelope(local, { sourceText: text });

  // Demo mode: no endpoint (or quota spent) and the sentence isn't one
  // the local parser knows — run the next scripted batch so the piece
  // still demonstrates itself.
  if (!ENDPOINT || quotaSpent) {
    const batch = DEMO_BATCHES[demoStep % DEMO_BATCHES.length];
    demoStep += 1;
    return applyEnvelope(batch, { sourceText: text });
  }

  return {
    say: "Try something like “highlight the pre-war buildings” or “add three floors here”.",
  };
}

// A tap on a lit candidate answers the pending question exactly like
// saying its color would.
export function answerQuestionByTap(bbl) {
  const answer = answerQuestionWithBBL(bbl);
  if (!answer) return null;
  const envelope = parseLocal(answer.intent, { forcedBBL: bbl });
  if (envelope) return applyEnvelope(envelope, { sourceText: answer.intent });
  return applyEnvelope(
    { ops: [{ op: "select", target: { bbl } }], say: "That one." },
    { sourceText: answer.intent }
  );
}

export { undo as undoLast };
