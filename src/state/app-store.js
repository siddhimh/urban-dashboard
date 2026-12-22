// Central command bus + app store for "Ask the City" (Phase 1).
//
// Design (the Phase-1 structural decision from docs/spatial-twin-agent-plan.md):
//
//   - Same hand-rolled useSyncExternalStore pattern as scenario-store.js —
//     proven in this codebase, no new dependency.
//   - ONE dispatch({type, payload}, meta) entry point for scene + UI state.
//     Toolbars, the debug console, and (Phase 4) the AI agent all go through
//     it — there is no private channel, so every agent action is mirrored in
//     visible UI state and is manually reversible (plan §8).
//   - Every dispatch appends to a capped activity log, which drives the
//     visible "⚡ set_layer → height" activity line and the debug console.
//   - The dataset + derived borough slice / projector live here (not in
//     React state) so command handlers — and later agent tools — can build
//     clusters, resolve addresses, and compute fly-to targets without
//     needing a React component to hand them context.
//
// The 3D scene itself never reads this module; SpatialTwinView subscribes
// and passes plain props down, exactly as before the refactor.

import { useSyncExternalStore } from "react";
import {
  createProjection,
  getGeoExtent,
  NYC_EXTENT,
} from "../utils/projection";

// Must match WORLD_SIZE in levitating-scene.js so store-computed world
// coordinates (fly-to, cluster centers) line up with rendered buildings.
export const WORLD_SIZE = 12;

export const BOROUGHS = [
  { code: "MN", label: "Manhattan" },
  { code: "BK", label: "Brooklyn" },
  { code: "QN", label: "Queens" },
  { code: "BX", label: "The Bronx" },
  { code: "SI", label: "Staten Island" },
];

export function boroughLabel(code) {
  return BOROUGHS.find((b) => b.code === code)?.label ?? code ?? "";
}

function normalizeBorough(value) {
  if (!value) return "";
  return String(value).trim().toUpperCase();
}

// Mirrors getRecordId in levitating-scene.js: PLUTO sample rows carry no
// bbl/bin/id column, so a building's id is its index in the borough slice.
export function getRecordId(record, index) {
  return record.bbl || record.bin || record.id || index;
}

const ACTIVITY_CAP = 50;

function initialBoroughFromURL() {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("borough");
  const code = normalizeBorough(raw);
  return BOROUGHS.some((b) => b.code === code) ? code : null;
}

const initialState = {
  // Data
  data: [], // full 25k-row PLUTO sample
  dataReady: false,
  borough: initialBoroughFromURL(), // null → borough landing screen
  boroughData: [], // slice of `data` for the active borough
  extent: null, // geo extent of boroughData
  projector: null, // (lng, lat) -> {x, z} in scene world units

  // Scene state
  viewMode: "tabletop", // 'tabletop' | 'human'
  layerMode: "neutral", // 'neutral' | 'age' | 'height' | 'landuse' | 'open' | 'density'
  activeTool: "none",
  placementMode: false,

  // Guided planning workflow (the studio page's five-step spine).
  stage: "observe", // 'observe' | 'define' | 'generate' | 'compare' | 'inspect'

  // Scenario comparison view: current (hide proposals), proposed
  // (solid new massing), overlay (ghost + proposed, default).
  scenarioView: "overlay",

  // Assistant-driven emphasis. Arrays of building ids (Set-ified at
  // the render boundary): highlighted = teal, preserved = green-kept.
  highlightIds: [],
  preservedIds: [],

  // Selection
  selectedId: null,
  selectedRecord: null,
  selectedCluster: null,

  // Camera fly-to. `key` increments so the in-canvas controller can
  // re-trigger on every request, CameraRig-presetKey style.
  flyTo: null, // { x, z, distance, label, key }

  // Activity log: [{ ts, source, label }] newest LAST, capped.
  activity: [],
};

function deriveBoroughSlice(state, data, borough) {
  const boroughData = borough
    ? data.filter(
        (d) => normalizeBorough(d.borough) === normalizeBorough(borough)
      )
    : [];
  const extent = boroughData.length ? getGeoExtent(boroughData) : null;
  const projector = extent
    ? createProjection(extent, { worldSize: WORLD_SIZE })
    : null;
  return { ...state, boroughData, extent, projector };
}

// Selection/cluster/camera state is meaningless across a borough swap.
function resetSceneState(state) {
  return {
    ...state,
    viewMode: "tabletop",
    activeTool: "none",
    placementMode: false,
    stage: "observe",
    scenarioView: "overlay",
    highlightIds: [],
    preservedIds: [],
    selectedId: null,
    selectedRecord: null,
    selectedCluster: null,
    flyTo: null,
  };
}

function reduce(state, action) {
  const { type, payload = {} } = action;
  switch (type) {
    case "DATA_LOADED": {
      const next = { ...state, data: payload.data ?? [], dataReady: true };
      return deriveBoroughSlice(next, next.data, next.borough);
    }

    case "SET_BOROUGH": {
      const code = normalizeBorough(payload.borough) || null;
      if (code && !BOROUGHS.some((b) => b.code === code)) return state;
      const next = resetSceneState({ ...state, borough: code });
      return deriveBoroughSlice(next, state.data, code);
    }

    case "SET_VIEW_MODE": {
      const viewMode = payload.viewMode === "human" ? "human" : "tabletop";
      if (
        viewMode === "human" &&
        !state.selectedCluster &&
        !state.selectedRecord
      ) {
        return state; // human scale needs an anchor — ignore, don't throw
      }
      const next = { ...state, viewMode };
      if (viewMode === "tabletop") next.activeTool = "none";
      return next;
    }

    case "SET_LAYER":
      return { ...state, layerMode: payload.layerMode };

    case "SET_STAGE": {
      const stages = ["observe", "define", "generate", "compare", "inspect"];
      if (!stages.includes(payload.stage)) return state;
      return { ...state, stage: payload.stage };
    }

    case "SET_SCENARIO_VIEW": {
      const views = ["current", "proposed", "overlay"];
      if (!views.includes(payload.view)) return state;
      return { ...state, scenarioView: payload.view };
    }

    case "SET_HIGHLIGHT":
      return { ...state, highlightIds: payload.ids ?? [] };

    case "CLEAR_HIGHLIGHT":
      return { ...state, highlightIds: [] };

    case "SET_PRESERVED":
      return { ...state, preservedIds: payload.ids ?? [] };

    case "SET_TOOL":
      return { ...state, activeTool: payload.tool ?? "none" };

    case "SET_PLACEMENT":
      return { ...state, placementMode: !!payload.placementMode };

    case "SELECT_BUILDING":
      return {
        ...state,
        selectedId: payload.id,
        selectedRecord: payload.record,
      };

    case "CLEAR_SELECTION":
      return { ...state, selectedId: null, selectedRecord: null };

    case "SET_CLUSTER":
      return { ...state, selectedCluster: payload.cluster ?? null };

    case "CLEAR_CLUSTER":
      return { ...state, selectedCluster: null };

    case "FLY_TO": {
      if (!state.projector) return state;
      const { lng, lat, label, distance, flip } = payload;
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) return state;
      const { x, z } = state.projector(lng, lat);
      return {
        ...state,
        flyTo: {
          x,
          z,
          // Raw coordinates so meter-scale viewers (photoreal tiles)
          // can compute their own target without the world projector.
          lat,
          lng,
          distance: Number.isFinite(distance) ? distance : 4,
          label: label ?? "",
          // flip: approach the target from the opposite side of the
          // current camera azimuth ("show it from the other sidewalk").
          flip: !!flip,
          key: (state.flyTo?.key ?? 0) + 1,
        },
      };
    }

    case "CLEAR_FLY_TO":
      return { ...state, flyTo: null };

    default:
      return state;
  }
}

// Human-readable activity labels, shown in the activity line + console.
function activityLabel(state, action) {
  const p = action.payload ?? {};
  switch (action.type) {
    case "SET_BOROUGH":
      return p.borough ? `borough → ${boroughLabel(p.borough)}` : "borough cleared";
    case "SET_VIEW_MODE":
      return `view → ${p.viewMode}`;
    case "SET_LAYER":
      return `layer → ${p.layerMode}`;
    case "SET_STAGE":
      return `stage → ${p.stage}`;
    case "SET_SCENARIO_VIEW":
      return `view → ${p.view}`;
    case "SET_HIGHLIGHT":
      return p.ids?.length ? `highlight → ${p.ids.length} buildings` : null;
    case "CLEAR_HIGHLIGHT":
      return "highlight cleared";
    case "SET_PRESERVED":
      return p.ids?.length ? `preserved → ${p.ids.length} buildings` : "preserved cleared";
    case "SET_TOOL":
      return `tool → ${p.tool}`;
    case "SET_PLACEMENT":
      return p.placementMode ? "placement mode on" : "placement mode off";
    case "SELECT_BUILDING":
      return `select → ${p.record?.address ?? p.id}`;
    case "CLEAR_SELECTION":
      return "selection cleared";
    case "SET_CLUSTER": {
      const n = p.cluster?.ids?.length;
      return n ? `cluster → ${n} buildings` : "cluster updated";
    }
    case "CLEAR_CLUSTER":
      return "cluster cleared";
    case "FLY_TO":
      return `fly to ${p.label || `${p.lat?.toFixed?.(4)}, ${p.lng?.toFixed?.(4)}`}`;
    default:
      return null;
  }
}

let state = initialState;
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

function subscribe(cb) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function getState() {
  return state;
}

// The one entry point. `meta.source` tags who acted: 'user' (toolbars),
// 'console' (debug console), 'agent' (Phase 4). Silent actions (data
// load, internal mirrors) skip the activity log via meta.silent.
export function dispatch(action, meta = {}) {
  const next = reduce(state, action);
  if (next === state) return false;

  let activity = state.activity;
  const label = meta.silent ? null : activityLabel(state, action);
  if (label) {
    activity = [
      ...activity,
      { ts: Date.now(), source: meta.source ?? "user", label },
    ].slice(-ACTIVITY_CAP);
  }

  state = { ...next, activity };
  emit();
  return true;
}

export function useAppStore() {
  return useSyncExternalStore(subscribe, getState, getState);
}
