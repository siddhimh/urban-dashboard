// Deterministic operation engine — the ONLY thing that changes the scene.
//
// The AI's job is translation, not calculation: it never decides which
// buildings are old and never computes FAR. It emits a JSON envelope
//
//   { ops: [...], say: "one short sentence", question?: {...} }
//
// and this engine executes the ops deterministically against the PLUTO
// attributes carried on the vector twin. The same envelopes come from
// the local fallback parser, the demo reel, and direct user gestures
// (clicking a building emits a `select` op) — one pipeline, no private
// channels.
//
// Operations (exactly these):
//   highlight  { filter, color?, label? }         PLUTO-field filter + style
//   ghost      { target, floors: {add}|{absolute} }  translucent massing
//   select     { target }                         by BBL / proximity / descriptor
//   preserve   { target }                         locks from further change
//   camera     { pose: street|opposite|overhead|orbit, target? }
//   dim        { filter }                         desaturate everything OUTSIDE
//   revert     { scope: 'all'|'last' } | { target }
//   annotate   { target, text }
//
// Undo is mandatory and exact: applied envelopes form a stack, and the
// visible state is a pure fold over that stack — undo pops and refolds,
// so it can never drift from what applying did.

import { useSyncExternalStore } from "react";
import { dispatch as appDispatch, getState as getAppState } from "./app-store";
import {
  setProposedFloors,
  clearAllProposals,
} from "../components/three/scenario-store";

export const CANDIDATE_COLORS = ["#f59e0b", "#3b82f6"]; // amber, blue
export const COLOR_WORDS = { amber: 0, orange: 0, yellow: 0, blue: 1, glass: 1 };

const FILTER_FIELDS = new Set([
  "yearbuilt",
  "numfloors",
  "bldgclass",
  "bldgarea",
  "lotarea",
  "builtfar",
  "residfar",
  "commfar",
  "capacity", // virtual: residfar − builtfar (capacityFar)
  "landuse",
  "unitsres",
  "heightM",
]);

const initial = {
  twin: null, // { buildings, byBBL, streetAxisDeg, center, radiusM }
  stack: [], // applied envelopes: [{ envelope, sourceText, ts }]
  redo: [], // undone envelopes, newest first — cleared by any new apply
  // Folded visual state (recomputed from stack):
  highlights: new Map(), // bbl -> { color, label }
  ghosts: new Map(), // bbl -> { fromFloors, toFloors }
  preserved: new Set(), // bbl
  dimmed: new Set(), // bbl (outside the dim filter)
  annotations: new Map(), // bbl -> text
  selection: null, // bbl
  // Transient disambiguation: zero ops were returned, two candidates
  // are lit in different colors, and the assistant asked a question.
  question: null, // { text, candidates: [{ bbl, color }], intent }
  // Camera command for the cinematic controller. key increments so the
  // same pose can be re-triggered.
  camera: null, // { pose, targetBBL, key }
  // One continuous current→proposed scrub (0..1). Desktop drives it
  // with a slider; AR drives it with the wipe plane.
  scrub: 1,
  lastSay: "",
};

let state = initial;
const listeners = new Set();

function emit() {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // A bad listener shouldn't poison the rest.
    }
  });
}

export function getOpsState() {
  return state;
}

export function useOpsStore() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getOpsState,
    getOpsState
  );
}

// ── Filters ───────────────────────────────────────────────────────

function fieldValue(building, field) {
  if (field === "capacity") return building.capacityFar;
  return building[field];
}

// filter: { field, op, value } | { and: [...] } | { or: [...] } | { all: true }
export function matchesFilter(building, filter) {
  if (!filter) return false;
  if (filter.all) return true;
  if (Array.isArray(filter.and)) {
    return filter.and.every((f) => matchesFilter(building, f));
  }
  if (Array.isArray(filter.or)) {
    return filter.or.some((f) => matchesFilter(building, f));
  }
  if (!FILTER_FIELDS.has(filter.field)) return false;
  const v = fieldValue(building, filter.field);
  const t = filter.value;
  switch (filter.op) {
    case "lt":
      return v != null && v < t;
    case "lte":
      return v != null && v <= t;
    case "gt":
      return v != null && v > t;
    case "gte":
      return v != null && v >= t;
    case "eq":
      return typeof v === "string"
        ? String(v).toUpperCase().startsWith(String(t).toUpperCase())
        : v === t;
    case "neq":
      return v !== t;
    case "between":
      return (
        v != null && Array.isArray(t) && v >= t[0] && v <= t[1]
      );
    case "in":
      return Array.isArray(t) && t.includes(v);
    default:
      return false;
  }
}

export function filterBuildings(twin, filter) {
  if (!twin) return [];
  return twin.buildings.filter((b) => matchesFilter(b, filter));
}

// ── Target resolution ─────────────────────────────────────────────

function distM(a, b) {
  const cosLat = Math.cos((a.lat * Math.PI) / 180);
  const dx = (a.lng - b.lng) * cosLat;
  const dy = a.lat - b.lat;
  return Math.hypot(dx, dy) * 111320;
}

// Deterministic descriptor resolver for the few forms that need no
// model: superlatives, disambiguation color words, address fragments.
// Anything richer ("the corner one") is the LLM's job — it has the
// full attribute list and returns BBLs.
function resolveDescriptor(text, draft, twin) {
  const t = String(text).toLowerCase();
  for (const [word, idx] of Object.entries(COLOR_WORDS)) {
    if (t.includes(word) && state.question?.candidates?.[idx]) {
      return [state.question.candidates[idx].bbl];
    }
  }
  const pick = (score) => {
    let best = null;
    let bestV = -Infinity;
    for (const b of twin.buildings) {
      const v = score(b);
      if (v != null && v > bestV) {
        bestV = v;
        best = b;
      }
    }
    return best ? [best.bbl] : [];
  };
  if (/tallest|highest/.test(t)) return pick((b) => b.heightM);
  if (/oldest/.test(t)) return pick((b) => (b.yearbuilt ? -b.yearbuilt : null));
  if (/newest/.test(t)) return pick((b) => b.yearbuilt);
  if (/biggest|largest/.test(t)) return pick((b) => b.bldgarea);
  if (/smallest|shortest/.test(t)) return pick((b) => -b.heightM);
  const frag = t.replace(/[^a-z0-9 ]/g, "").trim();
  if (frag.length >= 4) {
    const hit = twin.buildings.find((b) =>
      (b.address ?? "").toLowerCase().includes(frag)
    );
    if (hit) return [hit.bbl];
  }
  return [];
}

// target: { bbl } | { bbls } | { selection: true } | { filter } |
//         { descriptor } | { near: { radiusM } }
function resolveTarget(target, draft, twin) {
  if (!target || !twin) return [];
  if (target.bbl) return twin.byBBL.has(String(target.bbl)) ? [String(target.bbl)] : [];
  if (Array.isArray(target.bbls)) {
    return target.bbls.map(String).filter((b) => twin.byBBL.has(b));
  }
  if (target.selection) return draft.selection ? [draft.selection] : [];
  if (target.filter) {
    return filterBuildings(twin, target.filter).map((b) => b.bbl);
  }
  if (target.descriptor) return resolveDescriptor(target.descriptor, draft, twin);
  if (target.near) {
    const anchor = draft.selection
      ? twin.byBBL.get(draft.selection)?.centroid
      : twin.center;
    if (!anchor) return [];
    const r = Number(target.near.radiusM) || 50;
    return twin.buildings
      .filter((b) => distM(b.centroid, anchor) <= r)
      .map((b) => b.bbl);
  }
  return [];
}

// ── The fold: stack → visual state ────────────────────────────────

function applyOpToDraft(op, draft, twin) {
  switch (op.op) {
    case "highlight": {
      const color = op.color || "#14b8a6";
      for (const b of filterBuildings(twin, op.filter)) {
        draft.highlights.set(b.bbl, { color, label: op.label ?? null });
      }
      break;
    }
    case "ghost": {
      const bbls = resolveTarget(op.target, draft, twin);
      for (const bbl of bbls) {
        if (draft.preserved.has(bbl)) continue; // preserve = locked
        const b = twin.byBBL.get(bbl);
        const from = Math.max(1, Math.round(b.numfloors ?? 1));
        let to = from;
        if (op.floors?.add != null) to = from + Math.round(op.floors.add);
        else if (op.floors?.absolute != null) to = Math.round(op.floors.absolute);
        to = Math.max(1, to);
        if (to !== from) draft.ghosts.set(bbl, { fromFloors: from, toFloors: to });
        else draft.ghosts.delete(bbl);
      }
      break;
    }
    case "select": {
      const bbls = resolveTarget(op.target, draft, twin);
      draft.selection = bbls[0] ?? null;
      break;
    }
    case "preserve": {
      for (const bbl of resolveTarget(op.target, draft, twin)) {
        draft.preserved.add(bbl);
        draft.ghosts.delete(bbl); // locking also clears pending change
      }
      break;
    }
    case "dim": {
      draft.dimmed = new Set(
        twin.buildings
          .filter((b) => !matchesFilter(b, op.filter))
          .map((b) => b.bbl)
      );
      break;
    }
    case "revert": {
      if (op.scope === "all") {
        draft.highlights.clear();
        draft.ghosts.clear();
        draft.preserved.clear();
        draft.dimmed = new Set();
        draft.annotations.clear();
      } else if (op.target) {
        for (const bbl of resolveTarget(op.target, draft, twin)) {
          draft.highlights.delete(bbl);
          draft.ghosts.delete(bbl);
          draft.preserved.delete(bbl);
          draft.annotations.delete(bbl);
        }
      }
      break;
    }
    case "annotate": {
      for (const bbl of resolveTarget(op.target, draft, twin)) {
        draft.annotations.set(bbl, String(op.text ?? ""));
      }
      break;
    }
    case "camera":
      // Executed at apply time (side effect), not part of the fold.
      break;
    default:
      break;
  }
}

function foldStack(stack, twin, prev) {
  const draft = {
    highlights: new Map(),
    ghosts: new Map(),
    preserved: new Set(),
    dimmed: new Set(),
    annotations: new Map(),
    selection: prev.selection,
  };
  if (twin) {
    for (const item of stack) {
      for (const op of item.envelope.ops ?? []) {
        applyOpToDraft(op, draft, twin);
      }
    }
  }
  return draft;
}

// ── Legacy bridge: mirror twin state into the massing-model stores ─
//
// The AR tabletop (Quest can't stream Google tiles) renders from the
// bundled PLUTO sample keyed by cluster ids. Mirroring ghosts /
// highlights / preservation by nearest-record match means what you
// build on the desktop is what materializes on the table.

let bridgeCache = { twin: null, map: null };

function legacyIdForBBL(bbl) {
  const app = getAppState();
  const cluster = app.selectedCluster;
  const twin = state.twin;
  if (!cluster?.records?.length || !twin) return null;

  if (bridgeCache.twin !== twin) bridgeCache = { twin, map: new Map() };
  if (bridgeCache.map.has(bbl)) return bridgeCache.map.get(bbl);

  const b = twin.byBBL.get(bbl);
  let bestId = null;
  let bestD = 40; // meters — beyond that it's a different building
  if (b) {
    for (let i = 0; i < cluster.records.length; i++) {
      const r = cluster.records[i];
      const d = distM(b.centroid, { lat: +r.latitude, lng: +r.longitude });
      if (d < bestD) {
        bestD = d;
        bestId = cluster.ids[i];
      }
    }
  }
  bridgeCache.map.set(bbl, bestId);
  return bestId;
}

function syncLegacyStores(prevDraft) {
  const meta = { silent: true };
  clearAllProposals();
  for (const [bbl, g] of state.ghosts) {
    const id = legacyIdForBBL(bbl);
    if (id != null) setProposedFloors(id, g.toFloors);
  }
  const hl = [...state.highlights.keys()]
    .map(legacyIdForBBL)
    .filter((id) => id != null);
  appDispatch({ type: "SET_HIGHLIGHT", payload: { ids: hl } }, meta);
  const pres = [...state.preserved]
    .map(legacyIdForBBL)
    .filter((id) => id != null);
  appDispatch({ type: "SET_PRESERVED", payload: { ids: pres } }, meta);

  if (state.selection !== prevDraft?.selection) {
    const id = state.selection ? legacyIdForBBL(state.selection) : null;
    const app = getAppState();
    if (id != null && app.selectedCluster) {
      const i = app.selectedCluster.ids.indexOf(id);
      if (i >= 0) {
        appDispatch(
          {
            type: "SELECT_BUILDING",
            payload: { record: app.selectedCluster.records[i], id },
          },
          meta
        );
      }
    } else if (!state.selection) {
      appDispatch({ type: "CLEAR_SELECTION" }, meta);
    }
  }
}

// ── Public API ────────────────────────────────────────────────────

export function setTwin(twin) {
  state = {
    ...initial,
    twin,
    scrub: state.scrub,
  };
  bridgeCache = { twin: null, map: null };
  emit();
}

function recompute(extra = {}) {
  const prevDraft = { selection: state.selection };
  const folded = foldStack(state.stack, state.twin, state);
  state = { ...state, ...folded, ...extra };
  syncLegacyStores(prevDraft);
  emit();
}

// Apply one envelope. Returns { say } for the pill / voice reply.
export function applyEnvelope(envelope, { sourceText = "" } = {}) {
  if (!envelope || !state.twin) return { say: envelope?.say ?? "" };
  const ops = Array.isArray(envelope.ops) ? envelope.ops : [];

  // Disambiguation: zero ops + a question. Light the candidates in
  // their answer colors and wait — the user can point or say "the
  // amber one".
  if (envelope.question?.candidates?.length) {
    const candidates = envelope.question.candidates
      .slice(0, 2)
      .map((c, i) => ({
        bbl: String(c.bbl ?? c),
        color: CANDIDATE_COLORS[i],
      }))
      .filter((c) => state.twin.byBBL.has(c.bbl));
    state = {
      ...state,
      question: {
        text: envelope.question.text ?? envelope.say ?? "",
        candidates,
        intent: envelope.question.intent ?? sourceText,
      },
      lastSay: envelope.say ?? envelope.question.text ?? "",
    };
    emit();
    return { say: state.lastSay };
  }

  // A bare `revert last` is an undo, not a new stack entry.
  if (ops.length === 1 && ops[0].op === "revert" && ops[0].scope === "last") {
    undo();
    return { say: envelope.say ?? "Undone." };
  }

  const cameraOp = ops.find((o) => o.op === "camera");
  const stack = [...state.stack, { envelope, sourceText, ts: Date.now() }];
  state = {
    ...state,
    stack,
    redo: [], // a new action forks history — the redo branch is gone
    question: null, // any applied envelope resolves the pending question
    lastSay: envelope.say ?? "",
    camera: cameraOp
      ? {
          pose: cameraOp.pose,
          targetBBL:
            (cameraOp.target &&
              resolveTarget(cameraOp.target, state, state.twin)[0]) ??
            state.selection ??
            null,
          key: (state.camera?.key ?? 0) + 1,
        }
      : state.camera,
  };
  recompute();
  return { say: state.lastSay };
}

export function undo() {
  if (!state.stack.length) return false;
  const popped = state.stack[state.stack.length - 1];
  state = {
    ...state,
    stack: state.stack.slice(0, -1),
    redo: [popped, ...state.redo],
    question: null,
  };
  recompute();
  return true;
}

export function redo() {
  if (!state.redo.length) return false;
  const [next, ...rest] = state.redo;
  state = {
    ...state,
    stack: [...state.stack, next],
    redo: rest,
    question: null,
  };
  recompute();
  return true;
}

export function canUndo() {
  return state.stack.length > 0;
}

export function canRedo() {
  return state.redo.length > 0;
}

// What the next undo/redo would act on — shown in button tooltips so
// undo is never a mystery ("Undo 'add three floors'").
export function undoLabel() {
  const top = state.stack[state.stack.length - 1];
  return top ? top.sourceText || top.envelope.say || "" : "";
}

export function redoLabel() {
  const top = state.redo[0];
  return top ? top.sourceText || top.envelope.say || "" : "";
}

// Pointing at a candidate answers the question the same way saying
// "the amber one" would; the caller then re-runs the stored intent.
export function answerQuestionWithBBL(bbl) {
  const q = state.question;
  if (!q) return null;
  const hit = q.candidates.find((c) => c.bbl === bbl);
  if (!hit) return null;
  state = { ...state, question: null };
  emit();
  return { intent: q.intent, bbl };
}

export function clearQuestion() {
  if (!state.question) return;
  state = { ...state, question: null };
  emit();
}

export function setScrub(value) {
  const scrub = Math.min(1, Math.max(0, Number(value) || 0));
  if (scrub === state.scrub) return;
  state = { ...state, scrub };
  // Keep the AR massing scene's three-state view roughly in step.
  const view = scrub < 0.15 ? "current" : scrub > 0.85 ? "proposed" : "overlay";
  if (getAppState().scenarioView !== view) {
    appDispatch({ type: "SET_SCENARIO_VIEW", payload: { view } }, { silent: true });
  }
  emit();
}

// Direct user gesture → the same pipeline as the assistant.
export function selectByBBL(bbl, { say = "" } = {}) {
  return applyEnvelope(
    { ops: [{ op: "select", target: bbl ? { bbl } : null }], say },
    { sourceText: "(tap)" }
  );
}

export function clearSelection() {
  if (!state.selection) return;
  const prev = { selection: state.selection };
  // No refold: a refold would replay the stack's select ops and
  // resurrect the selection we're clearing.
  state = { ...state, selection: null };
  syncLegacyStores(prev);
  emit();
}
