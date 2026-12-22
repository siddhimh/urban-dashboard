// Intent engine — induces the design principle behind a physical
// gesture, states it with calibrated confidence, and generalises it.
//
// The core loop of Spatial Futures:
//
//   1. The hand-push controller writes a gesture into the evidence
//      store. Geometry has ALREADY moved — nothing here is on the
//      critical path of manipulation.
//   2. When the hands leave the model and a quiet beat passes, the
//      completed episode (buildings + PLUTO attributes + order +
//      timing + reversals + standing position + prior gaze) is sent
//      for inference: the Cloudflare Worker when configured, else a
//      deterministic local inducer so the piece demonstrates itself
//      without quota.
//   3. The inference arrives as a separate beat: "you've dropped these
//      three to about six storeys — that reads as protecting the view
//      corridor. Want me to carry it down the block?"
//   4. When two readings are similarly plausible the engine ASKS
//      instead of asserting, lighting each reading's buildings in its
//      own colour — the question is answerable by pointing.
//   5. Acceptance applies ghost massing across lots the engine chose;
//      a correction ("no, it's about the light") revises the rule and
//      reapplies it — visibly differently. Every rule, correction and
//      declination lands in session memory.

import { useSyncExternalStore } from "react";
import { getState as getAppState, getRecordId } from "./app-store";
import {
  setProposedFloors,
  clearProposal,
} from "../components/three/scenario-store";
import {
  subscribeEvidence,
  hasActiveTouches,
  hasPendingEpisode,
  drainEpisode,
  addRule,
  reviseRule,
  noteDeclined,
  noteMemoEvent,
  getEvidenceSummary,
} from "./evidence-store";

const ENDPOINT = process.env.REACT_APP_ASSISTANT_URL;
const QUIET_MS = 1200; // hand out + this long = the gesture is finished
const LOCAL_BEAT_MS = 650; // the "thinking" beat for the local inducer
const MAX_GENERALIZE = 14;

const READING_COLORS = ["#f59e0b", "#3b82f6"]; // amber, blue
const READING_COLOR_WORDS = [
  ["amber", "orange", "yellow", "first"],
  ["blue", "second"],
];

const PRINCIPLES = {
  "view-corridor": {
    label: "the view corridor",
    text: "protecting the view corridor along the street",
  },
  light: {
    label: "the light",
    text: "keeping sun on the block behind",
  },
  scale: {
    label: "neighbourhood scale",
    text: "holding the block to a consistent lower scale",
  },
  capacity: {
    label: "unused capacity",
    text: "adding floors where zoning still has room",
  },
};

// ── Store ─────────────────────────────────────────────────────────

let state = {
  status: "idle", // idle | inferring | proposed | asking | applied
  say: "",
  confidence: null,
  principle: null, // key into PRINCIPLES (or free text from the model)
  principleText: null,
  generalization: null, // { ids, floors }
  readings: null, // [{ key, label, color, say, ids, floors, principleText }]
  focusId: null, // building the AI is "speaking from" (audio cue anchor)
  episode: null,
  ruleId: null,
  version: 0,
};

const listeners = new Set();
let quotaSpent = false;
let resolvedIds = new Set();
let quietTimer = null;

function emit() {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // ignore
    }
  });
}

function set(patch) {
  state = { ...state, ...patch, version: state.version + 1 };
  emit();
}

function subscribe(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function getSnapshot() {
  return state;
}

export function useIntentStore() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function getIntentState() {
  return state;
}

// The scene reports which building ids have resolved footprints —
// generalisation only targets lots whose massing can actually render.
export function setResolvedEntries(entries) {
  resolvedIds = new Set(entries.map((e) => e.id));
}

export function intentOwnsId(id) {
  if (state.status !== "asking" || !state.readings) return false;
  return state.readings.some((r) => r.ids.includes(id));
}

function speak(text) {
  try {
    if (!text || typeof window === "undefined" || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.04;
    window.speechSynthesis.speak(u);
  } catch {
    // Voice is a nicety.
  }
}

// ── Data access ───────────────────────────────────────────────────

let recordCache = { data: null, byId: null };

function recordsById() {
  const app = getAppState();
  if (recordCache.data !== app.boroughData) {
    const byId = new Map();
    app.boroughData.forEach((r, i) => byId.set(getRecordId(r, i), r));
    recordCache = { data: app.boroughData, byId };
  }
  return recordCache.byId;
}

function shortAddress(record) {
  const a = String(record?.address ?? "").toLowerCase();
  return a ? a.replace(/\b\w/g, (c) => c.toUpperCase()) : "that building";
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function std(xs) {
  if (xs.length < 2) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / xs.length);
}

// Candidate pool around the touched buildings: nearby, footprint-
// resolved, not touched, not preserved, restricted to the framed
// cluster when one exists.
function buildPool(episode) {
  const app = getAppState();
  const project = app.projector;
  if (!project) return { pool: [], centroid: null, touchPts: [] };

  const touchPts = episode.touches
    .map((t) => {
      const lng = +t.record.longitude;
      const lat = +t.record.latitude;
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
      const { x, z } = project(lng, lat);
      return { id: t.id, x, z };
    })
    .filter(Boolean);
  if (!touchPts.length) return { pool: [], centroid: null, touchPts: [] };

  const cx = touchPts.reduce((a, p) => a + p.x, 0) / touchPts.length;
  const cz = touchPts.reduce((a, p) => a + p.z, 0) / touchPts.length;
  const spread = Math.max(
    ...touchPts.map((p) => Math.hypot(p.x - cx, p.z - cz)),
    0
  );
  const radius = Math.max(0.9, spread * 2.4);
  const r2 = radius * radius;

  const touched = new Set(episode.touches.map((t) => t.id));
  const preserved = new Set(app.preservedIds ?? []);
  const clusterIds = app.selectedCluster?.ids?.length
    ? new Set(app.selectedCluster.ids)
    : null;

  const pool = [];
  app.boroughData.forEach((rec, i) => {
    const id = getRecordId(rec, i);
    if (touched.has(id) || preserved.has(id)) return;
    if (!resolvedIds.has(id)) return;
    if (clusterIds && !clusterIds.has(id)) return;
    const lng = +rec.longitude;
    const lat = +rec.latitude;
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;
    const { x, z } = project(lng, lat);
    const dx = x - cx;
    const dz = z - cz;
    if (dx * dx + dz * dz > r2) return;
    pool.push({
      id,
      record: rec,
      x,
      z,
      floors: Math.max(1, Math.round(+rec.numfloors || 1)),
    });
  });

  return { pool, centroid: { x: cx, z: cz }, touchPts, radius };
}

// ── Local inducer (demo mode / worker fallback) ───────────────────
// Deterministic: the same gesture always reads the same way, so the
// piece demonstrates itself when quota is gone. The heuristics are
// simple on purpose — the intelligence the user feels comes from the
// SHAPE of the behaviour (stated inference, calibrated hedging,
// asking when underdetermined), which this reproduces faithfully.

function localInfer(episode, { forcedPrinciple = null } = {}) {
  const { pool, touchPts } = buildPool(episode);
  const touches = episode.touches;
  const endFloors = touches.map((t) => t.lastFloors);
  const netDelta = touches.reduce(
    (a, t) => a + (t.lastFloors - t.startFloors),
    0
  );
  const lowering = netDelta < 0;
  const target = Math.max(1, Math.round(median(endFloors)));
  const n = touches.length;
  const firstAddr = shortAddress(touches[0]?.record);
  const focusId = touches[touches.length - 1]?.id ?? null;

  // Raising is read as capacity-seeking; one reading, moderate
  // confidence.
  if (!lowering) {
    const ids = pool
      .filter((c) => {
        const built = +c.record.builtfar || 0;
        const resid = +c.record.residfar || 0;
        return resid > built + 0.3 && c.floors < target;
      })
      .slice(0, MAX_GENERALIZE)
      .map((c) => c.id);
    return {
      principle: "capacity",
      principleText: PRINCIPLES.capacity.text,
      confidence: 0.6,
      say:
        `You've pulled ${n > 1 ? "these up" : `${firstAddr} up`} to about ` +
        `${target} storeys — that reads as testing where the block can take ` +
        `more. Want me to raise the other under-built lots the same way?`,
      generalization: { ids, floors: { absolute: target } },
      readings: null,
      focusId,
    };
  }

  // Lowering. Two candidate readings:
  //   view-corridor — continue along the street axis of the touched row
  //   light         — the south-side band whose shadow falls on the block
  let axis = null;
  if (touchPts.length >= 2) {
    let a = touchPts[0];
    let b = touchPts[touchPts.length - 1];
    let bestD = -1;
    for (const p of touchPts) {
      for (const q of touchPts) {
        const d = Math.hypot(p.x - q.x, p.z - q.z);
        if (d > bestD) {
          bestD = d;
          a = p;
          b = q;
        }
      }
    }
    const len = Math.max(bestD, 1e-6);
    axis = { ox: a.x, oz: a.z, dx: (b.x - a.x) / len, dz: (b.z - a.z) / len };
  }

  const cz =
    touchPts.reduce((acc, p) => acc + p.z, 0) / Math.max(touchPts.length, 1);

  const overTarget = pool.filter((c) => c.floors > target);
  const corridorW = 0.42;
  const viewIds = (axis
    ? overTarget.filter((c) => {
        const rx = c.x - axis.ox;
        const rz = c.z - axis.oz;
        const perp = Math.abs(rx * axis.dz - rz * axis.dx);
        return perp < corridorW;
      })
    : overTarget
  )
    .slice(0, MAX_GENERALIZE)
    .map((c) => c.id);

  // North = −z in this projection, so the sun side is +z: buildings
  // south of the touched row are the ones shading it.
  const lightIds = overTarget
    .filter((c) => c.z > cz - 0.05)
    .slice(0, MAX_GENERALIZE)
    .map((c) => c.id);

  const heightsConsistent = std(endFloors) <= 1.2;
  const overlap =
    viewIds.filter((id) => lightIds.includes(id)).length /
    Math.max(1, Math.min(viewIds.length, lightIds.length));

  const makeReading = (key, ids) => ({
    key,
    label: PRINCIPLES[key].label,
    principleText: PRINCIPLES[key].text,
    color: null, // assigned at ask time
    ids,
    floors: { absolute: target },
    say: `Read it as ${PRINCIPLES[key].text}.`,
  });

  if (forcedPrinciple && PRINCIPLES[forcedPrinciple]) {
    const ids =
      forcedPrinciple === "light"
        ? lightIds
        : forcedPrinciple === "view-corridor"
        ? viewIds
        : overTarget.slice(0, MAX_GENERALIZE).map((c) => c.id);
    return {
      principle: forcedPrinciple,
      principleText: PRINCIPLES[forcedPrinciple].text,
      confidence: 0.78,
      say: "",
      generalization: { ids, floors: { absolute: target } },
      readings: null,
      focusId,
    };
  }

  // Underdetermined: two or more touches, both readings viable and
  // visibly different → ask, don't assert. This is designed behaviour,
  // not failure: a gesture genuinely underdetermines its principle.
  if (
    n >= 2 &&
    viewIds.length >= 2 &&
    lightIds.length >= 2 &&
    overlap < 0.75 &&
    !(n >= 3 && heightsConsistent)
  ) {
    return {
      principle: null,
      principleText: null,
      confidence: 0.5,
      say:
        `You've dropped these ${n} to about ${target} storeys. That could ` +
        `be about ${PRINCIPLES["view-corridor"].label} down the street, or ` +
        `about ${PRINCIPLES.light.label} on the block behind — which? ` +
        `Amber shows the corridor reading, blue the light reading. ` +
        `Tap either set, or say the colour.`,
      generalization: null,
      readings: [
        makeReading("view-corridor", viewIds),
        makeReading("light", lightIds),
      ],
      focusId,
    };
  }

  // Confident-enough single reading.
  const principle =
    n >= 2 && viewIds.length >= 1 ? "view-corridor" : "scale";
  const ids = principle === "view-corridor" ? viewIds : lightIds.length ? lightIds : viewIds;
  const confidence =
    n >= 3 && heightsConsistent ? 0.82 : n >= 2 ? 0.68 : 0.45;

  const opener =
    n === 1
      ? `You've brought ${firstAddr} down to ${target} storeys — one move is ` +
        `thin evidence, but it could be about ${PRINCIPLES[principle].label}.`
      : confidence >= 0.75
      ? `You've dropped these ${n} to about ${target} storeys — that reads ` +
        `as ${PRINCIPLES[principle].text}.`
      : `You've dropped these ${n} to about ${target} storeys — I think ` +
        `that's about ${PRINCIPLES[principle].label}.`;

  return {
    principle,
    principleText: PRINCIPLES[principle].text,
    confidence,
    say:
      ids.length > 0
        ? `${opener} Want me to carry it down the block?`
        : `${opener} Nothing else nearby stands taller than that, so there's nothing to carry it to.`,
    generalization: { ids, floors: { absolute: target } },
    readings: null,
    focusId,
  };
}

// ── Worker path ───────────────────────────────────────────────────

function gesturePayload(episode) {
  const { pool, centroid } = buildPool(episode);
  const rel = (x, z) => ({
    dx: +(x - (centroid?.x ?? 0)).toFixed(3),
    dz: +(z - (centroid?.z ?? 0)).toFixed(3),
  });
  const app = getAppState();
  const project = app.projector;

  return {
    gesture: {
      touches: episode.touches.map((t) => {
        const p = project
          ? project(+t.record.longitude, +t.record.latitude)
          : { x: 0, z: 0 };
        return {
          id: String(t.id),
          address: t.record.address ?? null,
          yearbuilt: +t.record.yearbuilt || null,
          bldgclass: t.record.bldgclass ?? null,
          landuse: t.record.landuse ?? null,
          floorsFrom: t.startFloors,
          floorsTo: t.lastFloors,
          reversals: t.reversals,
          touchMs: Math.max(0, (t.tEnd ?? t.tStart) - t.tStart),
          hesitationMs: t.tFirstChange ? t.tFirstChange - t.tStart : null,
          ...rel(p.x, p.z),
        };
      }),
      orderGapsMs: episode.gapsMs,
      durationMs: episode.durationMs,
      standing: episode.standing
        ? rel(episode.standing[0], episode.standing[1])
        : null,
      gazeBeforeTop: episode.gazeBefore.map((g) => ({
        id: String(g.id),
        ms: g.ms,
      })),
    },
    candidates: pool.slice(0, 140).map((c) => ({
      id: String(c.id),
      address: c.record.address ?? null,
      yearbuilt: +c.record.yearbuilt || null,
      floors: c.floors,
      bldgclass: c.record.bldgclass ?? null,
      capacity:
        +(Math.max(0, (+c.record.residfar || 0) - (+c.record.builtfar || 0))).toFixed(2),
      ...rel(c.x, c.z),
    })),
    sessionMemory: getEvidenceSummary((id) => {
      const rec = recordsById().get(id);
      return rec ? shortAddress(rec) : String(id);
    }),
  };
}

function sanitizeInference(raw, episode) {
  if (!raw || typeof raw.say !== "string") return null;
  const { pool } = buildPool(episode);
  const known = new Set(pool.map((c) => String(c.id)));
  const idOf = new Map(pool.map((c) => [String(c.id), c.id]));
  const cleanIds = (ids) =>
    (Array.isArray(ids) ? ids : [])
      .map((id) => idOf.get(String(id)))
      .filter((id) => id != null && known.has(String(id)))
      .slice(0, MAX_GENERALIZE);
  const cleanFloors = (f) => {
    const abs = Math.round(+f?.absolute);
    return Number.isFinite(abs)
      ? { absolute: Math.min(100, Math.max(1, abs)) }
      : null;
  };

  const readings = Array.isArray(raw.readings)
    ? raw.readings
        .slice(0, 2)
        .map((r, i) => ({
          key: `model-${i}`,
          label: String(r.label ?? `reading ${i + 1}`),
          principleText: String(r.principle ?? r.label ?? ""),
          color: null,
          ids: cleanIds(r.ids),
          floors: cleanFloors(r.floors) ?? { absolute: 6 },
          say: String(r.say ?? ""),
        }))
        .filter((r) => r.ids.length > 0)
    : null;

  const generalization = raw.generalization
    ? {
        ids: cleanIds(raw.generalization.ids),
        floors: cleanFloors(raw.generalization.floors),
      }
    : null;

  const confidence = Number.isFinite(+raw.confidence)
    ? Math.min(1, Math.max(0, +raw.confidence))
    : 0.5;

  if (readings && readings.length === 2) {
    return {
      principle: null,
      principleText: null,
      confidence,
      say: raw.say,
      generalization: null,
      readings,
      focusId: episode.touches[episode.touches.length - 1]?.id ?? null,
    };
  }
  if (generalization?.ids?.length && generalization.floors) {
    return {
      principle: String(raw.principle ?? "model"),
      principleText: String(raw.principle ?? ""),
      confidence,
      say: raw.say,
      generalization,
      readings: null,
      focusId: generalization.ids[0],
    };
  }
  return null;
}

async function askWorkerInfer(episode, correction = null) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "infer",
        ...(correction ? { correction } : null),
        ...gesturePayload(episode),
      }),
      signal: controller.signal,
    });
    if (res.status === 429 || res.status === 402 || res.status === 403) {
      quotaSpent = true;
      throw new Error(`intent quota ${res.status}`);
    }
    if (!res.ok) throw new Error(`intent ${res.status}`);
    return sanitizeInference(await res.json(), episode);
  } finally {
    clearTimeout(timeout);
  }
}

// ── Episode lifecycle ─────────────────────────────────────────────

async function onEpisode(episode) {
  // A new gesture supersedes any unanswered inference.
  set({
    status: "inferring",
    say: "",
    episode,
    readings: null,
    generalization: null,
    ruleId: null,
  });

  let inference = null;
  if (ENDPOINT && !quotaSpent) {
    try {
      inference = await askWorkerInfer(episode);
    } catch (err) {
      console.warn("intent worker unavailable — local inducer:", err);
    }
  }
  if (!inference) {
    // The beat between push and interpretation is part of the design:
    // instant geometry, then a distinct moment of consideration.
    await new Promise((r) => setTimeout(r, LOCAL_BEAT_MS));
    inference = localInfer(episode);
  }

  if (inference.readings) {
    inference.readings.forEach((r, i) => {
      r.color = READING_COLORS[i % READING_COLORS.length];
    });
    set({
      status: "asking",
      say: inference.say,
      confidence: inference.confidence,
      principle: null,
      principleText: null,
      readings: inference.readings,
      generalization: null,
      focusId: inference.focusId,
    });
  } else {
    set({
      status: "proposed",
      say: inference.say,
      confidence: inference.confidence,
      principle: inference.principle,
      principleText: inference.principleText,
      generalization: inference.generalization,
      readings: null,
      focusId: inference.focusId,
    });
  }
  noteMemoEvent(
    inference.readings
      ? "asked which of two readings a gesture meant"
      : `inferred: ${inference.principleText || inference.principle || "a rule"}`
  );
  speak(inference.say);
  return { say: inference.say };
}

function scheduleQuietCheck() {
  clearTimeout(quietTimer);
  if (!hasPendingEpisode() || hasActiveTouches()) return;
  quietTimer = setTimeout(() => {
    if (hasPendingEpisode() && !hasActiveTouches()) {
      const ep = drainEpisode();
      if (ep) onEpisode(ep);
    }
  }, QUIET_MS);
}

subscribeEvidence(scheduleQuietCheck);

// ── User responses ────────────────────────────────────────────────

function applyFloors(ids, floors) {
  for (const id of ids) setProposedFloors(id, floors.absolute);
}

export function acceptGeneralization() {
  if (state.status !== "proposed" || !state.generalization?.ids?.length) {
    return null;
  }
  const { ids, floors } = state.generalization;
  applyFloors(ids, floors);
  const rule = addRule({
    principle: state.principleText || state.principle,
    confidence: state.confidence,
    say: state.say,
    appliedIds: ids,
    floors,
    source: ENDPOINT && !quotaSpent ? "model" : "demo",
  });
  const say = `Carried down the block — ${ids.length} more lots held to about ${floors.absolute} storeys.`;
  set({ status: "applied", say, ruleId: rule.id, focusId: ids[0] });
  noteMemoEvent(`generalised a rule across ${ids.length} lots`);
  speak(say);
  return { say };
}

function applyReading(reading) {
  applyFloors(reading.ids, reading.floors);
  const rule = addRule({
    principle: reading.principleText || reading.label,
    confidence: 0.8, // the user just told us which reading was right
    say: reading.say,
    appliedIds: reading.ids,
    floors: reading.floors,
    source: "user-disambiguated",
  });
  const say = `${reading.label[0].toUpperCase()}${reading.label.slice(1)}, then — carried across ${reading.ids.length} lots.`;
  set({
    status: "applied",
    say,
    principleText: reading.principleText,
    generalization: { ids: reading.ids, floors: reading.floors },
    readings: null,
    ruleId: rule.id,
    focusId: reading.ids[0],
  });
  noteMemoEvent(`user disambiguated: ${reading.label}`);
  speak(say);
  return { say };
}

export function chooseReading(index) {
  if (state.status !== "asking" || !state.readings?.[index]) return null;
  return applyReading(state.readings[index]);
}

export function chooseReadingById(id) {
  if (state.status !== "asking" || !state.readings) return null;
  const reading = state.readings.find((r) => r.ids.includes(id));
  return reading ? applyReading(reading) : null;
}

export function dismissInference() {
  if (state.status !== "proposed" && state.status !== "asking") return null;
  noteDeclined({ principle: state.principleText, say: state.say });
  noteMemoEvent("declined a generalisation — kept the manual edits only");
  const say = "Understood — just those, then.";
  set({
    status: "idle",
    say,
    readings: null,
    generalization: null,
    focusId: null,
  });
  speak(say);
  return { say };
}

// "No, it's about the light" — revise the rule and reapply. The result
// must be VISIBLY different: the previous generalisation is cleared
// before the revised one lands.
export async function correctInference(text, forcedPrinciple) {
  if (!state.episode) return null;
  const prevApplied =
    state.status === "applied" && state.generalization?.ids?.length
      ? state.generalization.ids
      : [];

  let inference = null;
  if (ENDPOINT && !quotaSpent) {
    try {
      inference = await askWorkerInfer(state.episode, text);
      if (inference?.readings) inference = null; // a correction expects an answer, not another question
    } catch (err) {
      console.warn("intent correction worker failed — local:", err);
    }
  }
  if (!inference) {
    inference = localInfer(state.episode, { forcedPrinciple });
  }
  if (!inference.generalization?.ids?.length) {
    const say = "I hear the correction, but nothing nearby fits that reading.";
    set({ status: "idle", say, readings: null });
    speak(say);
    return { say };
  }

  for (const id of prevApplied) clearProposal(id);
  applyFloors(inference.generalization.ids, inference.generalization.floors);

  const principleText =
    inference.principleText || PRINCIPLES[forcedPrinciple]?.text || text;
  if (state.ruleId) {
    reviseRule(state.ruleId, {
      text,
      principle: principleText,
      appliedIds: inference.generalization.ids,
      floors: inference.generalization.floors,
    });
  } else {
    const rule = addRule({
      principle: principleText,
      confidence: 0.8,
      say: text,
      appliedIds: inference.generalization.ids,
      floors: inference.generalization.floors,
      source: "user-corrected",
    });
    state = { ...state, ruleId: rule.id };
  }

  const say = `Revised — it's ${principleText}: ${inference.generalization.ids.length} lots now follow that instead.`;
  set({
    status: "applied",
    say,
    principle: inference.principle,
    principleText,
    generalization: inference.generalization,
    readings: null,
    focusId: inference.generalization.ids[0],
  });
  noteMemoEvent(`corrected the rule: ${principleText}`);
  speak(say);
  return { say };
}

// ── Utterance routing ─────────────────────────────────────────────
// Called by the assistant entry point BEFORE the ops pipeline, so
// "yes, carry it on" answers the pending inference instead of being
// parsed as a street command. Returns null when the utterance isn't
// for the intent engine.

const CORRECTION_KEYS = [
  { re: /\b(light|sun|shadow|shade|morning)\b/i, principle: "light" },
  { re: /\b(view|corridor|sight|vista|park)\b/i, principle: "view-corridor" },
  { re: /\b(scale|character|context|neighbou?rhood|fabric)\b/i, principle: "scale" },
];

export async function handleIntentUtterance(rawText) {
  const text = String(rawText ?? "").trim().toLowerCase();
  if (!text) return null;
  const s = state;
  if (s.status === "idle" || s.status === "inferring") return null;

  if (s.status === "asking") {
    for (let i = 0; i < READING_COLOR_WORDS.length; i++) {
      if (READING_COLOR_WORDS[i].some((w) => text.includes(w))) {
        return chooseReading(i);
      }
    }
  }

  // Correction beats plain yes/no: "no, it's about the light" is a
  // correction even though it starts with "no".
  const soundsCorrective =
    /\b(no|not|actually|it'?s about|its about|about the|because|i meant|rather)\b/i.test(
      text
    );
  for (const { re, principle } of CORRECTION_KEYS) {
    if (re.test(text) && (soundsCorrective || s.status !== "applied")) {
      return correctInference(rawText, principle);
    }
  }

  if (s.status === "proposed") {
    if (
      /\b(yes|yeah|yep|sure|ok(ay)?|go ahead|do it|carry|extend|apply|please)\b/.test(
        text
      )
    ) {
      return acceptGeneralization();
    }
    if (/\b(no|nope|never mind|just these|just those|leave it|don'?t)\b/.test(text)) {
      return dismissInference();
    }
  }
  return null;
}

// ── Desktop / dev harness ─────────────────────────────────────────
// The push gesture needs a headset; this fabricates an episode from
// building ids so the whole loop can be exercised from the console:
//   __intent.simulate(["1008900021", …], 6)

export function simulatePushEpisode(ids, floorsTo = 6) {
  const byId = recordsById();
  const now = Date.now();
  const touches = ids
    .map((id, i) => {
      const record = byId.get(id) ?? byId.get(String(id));
      if (!record) return null;
      const startFloors = Math.max(1, Math.round(+record.numfloors || 1));
      setProposedFloors(id, floorsTo);
      return {
        id,
        record,
        startFloors,
        lastFloors: floorsTo,
        tStart: now + i * 900,
        tEnd: now + i * 900 + 700,
        tFirstChange: now + i * 900 + 150,
        reversals: 0,
        revisits: 0,
        headAt: null,
      };
    })
    .filter(Boolean);
  if (!touches.length) return null;
  return onEpisode({
    seq: -1,
    ts: now,
    durationMs: touches.length * 900,
    touches,
    gapsMs: touches.slice(1).map(() => 200),
    standing: [0, 4],
    gazeBefore: [],
    dwellSession: [],
  });
}

if (typeof window !== "undefined" && process.env.NODE_ENV !== "production") {
  window.__intent = {
    simulate: simulatePushEpisode,
    state: getIntentState,
    accept: acceptGeneralization,
    correct: correctInference,
    dismiss: dismissInference,
  };
}
