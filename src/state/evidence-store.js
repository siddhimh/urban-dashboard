// Evidence store — physical behaviour as model input.
//
// Spatial Futures treats a gesture as EVIDENCE of design intent, not as
// an edit command. That means the raw edit ("building X now has 6
// floors") is the least interesting part of what happened. This store
// captures the rest:
//
//   - the full gesture record: which buildings, in what order, over what
//     timing, with what hesitation and reversal, from where the user
//     was standing;
//   - gaze / dwell history: what the user has been looking at, sampled
//     continuously and aggregated per building — standing context piped
//     into every model turn, never a trigger;
//   - session memory: every rule the model has inferred, how it was
//     corrected, constraints the user stated in passing, positions the
//     user has occupied.
//
// Nothing in here talks to the model or to Three.js. The hand-push
// controller and gaze tracker write; the intent engine and the session
// memo read. Same hand-rolled useSyncExternalStore idiom as every other
// store in this codebase.

import { useSyncExternalStore } from "react";

const GAZE_CAP = 2400; // ~10 min at 4 Hz
const POSITION_MIN_DIST = 0.35; // world units between kept position samples
const POSITION_MIN_MS = 4000;
const EPISODE_GAZE_WINDOW_MS = 25000; // "what they looked at beforehand"

let state = {
  // Ring buffer of gaze samples: { ts, id|null, head:[x,z], headY }.
  gaze: [],
  // Aggregates. dwellMs: total gaze time per building; visits: distinct
  // returns (re-entries after looking away).
  dwellMs: new Map(),
  visits: new Map(),
  lastGazeId: null,
  lastGazeTs: 0,

  // Standing positions occupied (downsampled), [x, z] model-local.
  positions: [],

  // Gesture capture. activeTouches keyed by hand ("left"/"right").
  activeTouches: new Map(),
  // Touches completed but not yet drained into an episode.
  pendingTouches: [],
  lastTouchEndTs: 0,
  episodeCount: 0,

  // Session memory.
  rules: [], // { id, principle, confidence, say, appliedIds, floors, source, ts, corrections: [{ text, principle, appliedIds, ts }], accepted }
  constraints: [], // { text, ts }
  declined: [], // inferences the user waved off — the memo's "unresolved"
  memoEvents: [], // { ts, label } coarse session timeline
};

const listeners = new Set();
let ruleSeq = 0;

function emit() {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Defensive: a bad listener shouldn't poison the rest.
    }
  });
}

export function subscribeEvidence(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function getSnapshot() {
  return state;
}

export function useEvidence() {
  return useSyncExternalStore(subscribeEvidence, getSnapshot, getSnapshot);
}

export function getEvidenceState() {
  return state;
}

// ── Gaze / dwell / position ───────────────────────────────────────

// Called ~4 Hz by the gaze tracker. `id` is the building the head ray
// rests on (null when gazing at nothing). head is model-local [x, z].
export function recordGazeSample({ id = null, head, headY = 0 }) {
  const ts = Date.now();
  const dt = state.lastGazeTs ? Math.min(ts - state.lastGazeTs, 1500) : 0;

  const gaze = state.gaze.length >= GAZE_CAP ? state.gaze.slice(1) : state.gaze.slice();
  gaze.push({ ts, id, head, headY });

  const dwellMs = state.dwellMs;
  const visits = state.visits;
  if (id != null && dt > 0) {
    dwellMs.set(id, (dwellMs.get(id) ?? 0) + dt);
  }
  if (id != null && id !== state.lastGazeId) {
    visits.set(id, (visits.get(id) ?? 0) + 1);
  }

  // Standing position: keep a sample when the user has actually moved
  // or enough time has passed — walking around the table is evidence.
  let positions = state.positions;
  const last = positions[positions.length - 1];
  const moved =
    !last ||
    Math.hypot(head[0] - last.pos[0], head[1] - last.pos[1]) > POSITION_MIN_DIST;
  if (moved || !last || ts - last.ts > POSITION_MIN_MS) {
    positions = [...positions, { ts, pos: head }].slice(-800);
  }

  state = { ...state, gaze, positions, lastGazeId: id, lastGazeTs: ts };
  // Gaze is high-frequency; no emit. Consumers poll via getEvidenceState
  // or re-render off lower-frequency events.
}

// ── Gesture capture ───────────────────────────────────────────────

export function beginTouch(hand, { id, record, startFloors, headAt }) {
  const activeTouches = new Map(state.activeTouches);
  activeTouches.set(hand, {
    id,
    record,
    startFloors,
    lastFloors: startFloors,
    tStart: Date.now(),
    tFirstChange: null,
    reversals: 0,
    dir: 0,
    headAt: headAt ?? null,
  });
  state = { ...state, activeTouches };
  emit();
}

export function updateTouch(hand, floors) {
  const t = state.activeTouches.get(hand);
  if (!t || floors === t.lastFloors) return;
  const dir = Math.sign(floors - t.lastFloors);
  const activeTouches = new Map(state.activeTouches);
  activeTouches.set(hand, {
    ...t,
    lastFloors: floors,
    tFirstChange: t.tFirstChange ?? Date.now(),
    // A direction change mid-touch is hesitation made visible — the
    // model gets to see it.
    reversals: t.reversals + (t.dir !== 0 && dir !== t.dir ? 1 : 0),
    dir,
  });
  state = { ...state, activeTouches };
  // No emit per floor step — the geometry is the feedback channel.
}

export function endTouch(hand) {
  const t = state.activeTouches.get(hand);
  if (!t) return;
  const activeTouches = new Map(state.activeTouches);
  activeTouches.delete(hand);
  const done = { ...t, tEnd: Date.now() };
  // A touch that never changed anything is a graze, not evidence.
  const pendingTouches =
    done.lastFloors !== done.startFloors
      ? [...state.pendingTouches, done]
      : state.pendingTouches;
  state = {
    ...state,
    activeTouches,
    pendingTouches,
    lastTouchEndTs: Date.now(),
  };
  emit();
}

export function hasActiveTouches() {
  return state.activeTouches.size > 0;
}

export function hasPendingEpisode() {
  return state.pendingTouches.length > 0;
}

// Top-dwell buildings within a window, as [{ id, ms }].
function topDwell(sinceTs, limit) {
  const acc = new Map();
  let prevTs = null;
  for (const s of state.gaze) {
    if (s.ts < sinceTs) continue;
    if (prevTs != null && s.id != null) {
      acc.set(s.id, (acc.get(s.id) ?? 0) + Math.min(s.ts - prevTs, 1500));
    }
    prevTs = s.ts;
  }
  return [...acc.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id, ms]) => ({ id, ms: Math.round(ms) }));
}

// Assemble the completed episode — the full gesture record the model
// reasons over — and clear the pending buffer.
export function drainEpisode() {
  if (state.pendingTouches.length === 0) return null;
  const touches = state.pendingTouches;
  const t0 = touches[0].tStart;

  // Dedup by building, keeping the LAST touch (the settled height) but
  // the FIRST start floors, and summing reversals.
  const byId = new Map();
  for (const t of touches) {
    const prev = byId.get(t.id);
    byId.set(t.id, {
      ...t,
      startFloors: prev ? prev.startFloors : t.startFloors,
      reversals: (prev?.reversals ?? 0) + t.reversals,
      revisits: (prev?.revisits ?? 0) + (prev ? 1 : 0),
    });
  }

  const ordered = [...byId.values()].sort((a, b) => a.tStart - b.tStart);
  const gapsMs = [];
  for (let i = 1; i < ordered.length; i++) {
    gapsMs.push(Math.max(0, ordered[i].tStart - ordered[i - 1].tEnd));
  }

  const episode = {
    seq: state.episodeCount + 1,
    ts: t0,
    durationMs: Date.now() - t0,
    touches: ordered,
    gapsMs,
    standing: ordered[0]?.headAt ?? state.positions[state.positions.length - 1]?.pos ?? null,
    gazeBefore: topDwell(t0 - EPISODE_GAZE_WINDOW_MS, 5),
    dwellSession: topDwell(0, 5),
  };

  state = {
    ...state,
    pendingTouches: [],
    episodeCount: state.episodeCount + 1,
  };
  emit();
  return episode;
}

// ── Session memory ────────────────────────────────────────────────

export function addRule({ principle, confidence, say, appliedIds, floors, source }) {
  const rule = {
    id: `rule-${++ruleSeq}`,
    principle,
    confidence,
    say,
    appliedIds: appliedIds ?? [],
    floors: floors ?? null,
    source: source ?? "model",
    ts: Date.now(),
    corrections: [],
    accepted: true,
  };
  state = { ...state, rules: [...state.rules, rule] };
  emit();
  return rule;
}

export function reviseRule(ruleId, { text, principle, appliedIds, floors }) {
  const rules = state.rules.map((r) =>
    r.id === ruleId
      ? {
          ...r,
          principle: principle ?? r.principle,
          appliedIds: appliedIds ?? r.appliedIds,
          floors: floors ?? r.floors,
          corrections: [
            ...r.corrections,
            { text, principle, appliedIds: appliedIds ?? [], ts: Date.now() },
          ],
        }
      : r
  );
  state = { ...state, rules };
  emit();
}

export function noteDeclined({ principle, say }) {
  state = {
    ...state,
    declined: [...state.declined, { principle, say, ts: Date.now() }],
  };
  emit();
}

export function noteMemoEvent(label) {
  state = {
    ...state,
    memoEvents: [...state.memoEvents, { ts: Date.now(), label }].slice(-120),
  };
  emit();
}

// Constraints stated in passing ("nothing taller than the church",
// "leave the corner alone") are remembered without being repeated.
const CONSTRAINT_RE =
  /\b(no taller than|nothing (taller|higher) than|not above|keep .* (open|low|clear)|don'?t touch|leave .* alone|never (touch|change)|must stay|stay under|avoid)\b/i;

export function maybeCaptureConstraint(text) {
  const t = String(text ?? "").trim();
  if (!t || !CONSTRAINT_RE.test(t)) return false;
  if (state.constraints.some((c) => c.text.toLowerCase() === t.toLowerCase())) {
    return false;
  }
  state = { ...state, constraints: [...state.constraints, { text: t, ts: Date.now() }] };
  emit();
  return true;
}

// ── Model-facing summary ──────────────────────────────────────────
// Compact; sent on every turn so remembered context shows up in the
// model's answers unprompted.

export function getEvidenceSummary(resolveLabel = (id) => id) {
  const dwellTop = topDwell(0, 5).map((d) => ({
    building: resolveLabel(d.id),
    seconds: Math.round(d.ms / 1000),
    visits: state.visits.get(d.id) ?? 1,
  }));
  return {
    rulesTaught: state.rules.map((r) => ({
      principle: r.principle,
      confidence: r.confidence,
      corrected: r.corrections.map((c) => c.text),
      buildings: r.appliedIds.length,
    })),
    constraints: state.constraints.map((c) => c.text),
    attention: dwellTop,
    positionsOccupied: state.positions.length,
    episodes: state.episodeCount,
  };
}

export function getLastTouchEndTs() {
  return state.lastTouchEndTs;
}
