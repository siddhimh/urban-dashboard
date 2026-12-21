// Spatial Futures — page two. The AI and the AR are the point.
//
// The 3D view owns ≥85% of the viewport; everything else floats over
// it on transparent scrims:
//
//   top      street name + Change Area + Open in AR
//   bottom   one continuous current→proposed scrub (only once a
//            proposal exists) and the compact assistant pill
//
// There is no side panel, no scrolling menu of canned commands, and
// no building card — a selected building gets a thin leader line to a
// two-line caption inside the scene (vector-twin.js). Every visible
// change is an operation the assistant could also have made; the pill
// and direct gestures share one deterministic ops engine.
//
// Open in AR places the same street as a tabletop model in Quest
// passthrough (the massing canvas — Quest can't stream Google tiles);
// ghosts, highlights and preservation carry across via the ops
// engine's legacy bridge.

import React, {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { createXRStore } from "@react-three/xr";
import LevitatingCityScene, {
  DEFAULT_CLUSTER_RADIUS,
} from "../three/levitating-scene";
import { buildCluster } from "../three/cluster-controller";
import { dispatch, useAppStore } from "../../state/app-store";
import { useOpsStore, setScrub, setTwin } from "../../state/ops-engine";
import { loadTwin, buildLocalTwin } from "../../utils/twin-data";
import { askAssistant } from "../../state/assistant";
import { downloadMemo } from "../../state/session-memo";
import { useEvidence } from "../../state/evidence-store";
import AssistantPill from "./assistant-pill";
import BuildingInfoCard from "./building-info-card";
import IntentLine from "./intent-line";
import "./spatial-twin.css";

// Photoreal mode: lazy so 3d-tiles-renderer stays out of the main
// bundle and loads only on page two.
const PhotorealView = lazy(() => import("../three/photoreal-view"));

// Quest Browser never gets the photoreal viewer: it can't stream Google
// tiles, the chunk is heavy, and a failed vendors-chunk load there used
// to take the whole page down before the user could even enter AR. The
// headset goes straight to the massing scene it will run in AR anyway.
const IS_QUEST_BROWSER =
  typeof navigator !== "undefined" &&
  /OculusBrowser|Quest/i.test(navigator.userAgent);

// ?debugxr shows the in-headset input HUD (controllers, hands, sticks,
// last routed event) — the fastest way to tell "input isn't reaching
// WebXR" apart from "input arrives but the UI doesn't respond".
const DEBUG_XR =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).has("debugxr");
const PHOTOREAL_AVAILABLE =
  !!process.env.REACT_APP_GOOGLE_MAPS_KEY && !IS_QUEST_BROWSER;

// If the lazy photoreal chunk fails to load or crashes at runtime
// (flaky network, stale cached index.html pointing at old hashed
// chunks), degrade to the massing scene instead of a dead page.
class PhotorealBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(err) {
    console.warn("photoreal viewer failed — falling back to massing:", err);
    this.props.onFail?.();
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

const ICON_STROKE = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round",
  strokeLinejoin: "round",
};

const Icon = {
  pin: (
    <svg viewBox="0 0 24 24" width="20" height="20" {...ICON_STROKE}>
      <path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11z" />
      <circle cx="12" cy="10" r="2.6" />
    </svg>
  ),
  map: (
    <svg viewBox="0 0 24 24" width="16" height="16" {...ICON_STROKE}>
      <path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2-6-2zM9 4v14M15 6v14" />
    </svg>
  ),
  headset: (
    <svg viewBox="0 0 24 24" width="16" height="16" {...ICON_STROKE}>
      <path d="M3 10a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a3 3 0 0 1-3 3h-2.2a2 2 0 0 1-1.6-.8l-1-1.3a1.5 1.5 0 0 0-2.4 0l-1 1.3a2 2 0 0 1-1.6.8H6a3 3 0 0 1-3-3v-4z" />
    </svg>
  ),
  memo: (
    <svg viewBox="0 0 24 24" width="16" height="16" {...ICON_STROKE}>
      <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6z" />
      <path d="M14 3v6h6M9 13h6M9 17h6" />
    </svg>
  ),
};

// Single module-scope XR store: stable across re-renders, and
// subscribable outside <Canvas>.
const xrRayModel = {
  color: "#ff2d2d",
  opacity: 1,
  maxLength: 5,
  size: 0.016,
};
const xrCursorModel = {
  color: "#ffffff",
  opacity: 1,
  size: 0.06,
};
const xrStore = createXRStore({
  hand: {
    rayPointer: { rayModel: xrRayModel, cursorModel: xrCursorModel },
  },
  controller: {
    rayPointer: { rayModel: xrRayModel, cursorModel: xrCursorModel },
  },
  emulate: false,
});

function useXRMode() {
  const [mode, setMode] = useState(() => xrStore.getState().mode);
  useEffect(() => {
    return xrStore.subscribe((state) => {
      setMode(state.mode);
    });
  }, []);
  return mode;
}

// WebXR only exists on secure origins (HTTPS or localhost).
function useXRCapability() {
  const [capability, setCapability] = useState({
    status: "checking",
    mode: null,
    secure: typeof window !== "undefined" ? window.isSecureContext : false,
  });

  useEffect(() => {
    if (typeof window === "undefined") return;

    const secure = window.isSecureContext;
    if (!secure) {
      setCapability({ status: "insecure", mode: null, secure: false });
      return;
    }

    if (!navigator.xr) {
      setCapability({ status: "unsupported", mode: null, secure: true });
      return;
    }

    let cancelled = false;

    (async () => {
      try {
        const ar = await navigator.xr.isSessionSupported("immersive-ar");
        if (cancelled) return;
        if (ar) {
          setCapability({ status: "ready", mode: "immersive-ar", secure: true });
          return;
        }

        const vr = await navigator.xr.isSessionSupported("immersive-vr");
        if (cancelled) return;
        if (vr) {
          setCapability({ status: "ready", mode: "immersive-vr", secure: true });
          return;
        }

        setCapability({ status: "unsupported", mode: null, secure: true });
      } catch {
        if (!cancelled) {
          setCapability({ status: "unsupported", mode: null, secure: true });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  return capability;
}

function toTitleCase(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

// In-headset voice: the DOM pill isn't composited into an immersive
// session, but the Web Speech API keeps running, so we loop
// recognition for as long as the session lasts. Same pipeline as the
// pill — the reply is spoken back. Recognition pauses while speech
// synthesis plays so the assistant doesn't hear itself.
function ARVoiceLoop({ active }) {
  useEffect(() => {
    if (!active) return undefined;
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Ctor) return undefined;
    let stopped = false;
    let rec = null;

    const start = () => {
      if (stopped) return;
      rec = new Ctor();
      rec.lang = "en-US";
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onresult = async (e) => {
        const transcript = e.results?.[0]?.[0]?.transcript;
        if (!transcript || window.speechSynthesis?.speaking) return;
        try {
          const { say } = await askAssistant(transcript);
          if (say && window.speechSynthesis) {
            const u = new SpeechSynthesisUtterance(say);
            u.rate = 1.05;
            window.speechSynthesis.speak(u);
          }
        } catch {
          // Voice is best-effort in-session.
        }
      };
      rec.onend = () => {
        if (!stopped) setTimeout(start, 400);
      };
      rec.onerror = () => {};
      try {
        rec.start();
      } catch {
        // Restart loop will retry via onend.
      }
    };
    start();

    return () => {
      stopped = true;
      try {
        rec?.stop();
      } catch {
        // Session teardown — nothing to clean.
      }
    };
  }, [active]);
  return null;
}

function SpatialTwinView({ data = [], focusBorough = "Manhattan" }) {
  const {
    projector,
    viewMode,
    layerMode,
    activeTool,
    placementMode,
    selectedId,
    selectedRecord,
    selectedCluster,
    flyTo,
    scenarioView,
    highlightIds,
    preservedIds,
  } = useAppStore();
  const ops = useOpsStore();

  // Open in AR needs the massing-model canvas mounted (Quest can't
  // stream photoreal tiles). xrPrep swaps it in just before the
  // session request and back out when the session ends.
  const [xrPrep, setXrPrep] = useState(false);

  // Set when the photoreal chunk fails to load/run — from then on this
  // session runs on the massing scene, which has no lazy chunks.
  const [photorealFailed, setPhotorealFailed] = useState(false);
  const usePhotoreal = PHOTOREAL_AVAILABLE && !photorealFailed;

  // Where the AI's building data came from: loading | live | local |
  // failed. Shown in the headset so a blocked network is visible
  // instead of reading as "the AI is broken".
  const [twinSource, setTwinSource] = useState("loading");
  const xrCapability = useXRCapability();
  const xrMode = useXRMode();
  const inXR = xrMode != null;
  const canEnterXR = xrCapability.status === "ready" && xrCapability.mode;

  // ── Street bootstrap: frame a block around the searched building ──
  useEffect(() => {
    if (selectedCluster || !projector || !data.length) return;

    let centerRecord = selectedRecord;
    let centerIndex = centerRecord ? data.indexOf(centerRecord) : -1;

    if (!centerRecord) {
      let best = Infinity;
      for (let i = 0; i < data.length; i++) {
        const { x, z } = projector(+data[i].longitude, +data[i].latitude);
        const d2 = x * x + z * z;
        if (d2 < best) {
          best = d2;
          centerRecord = data[i];
          centerIndex = i;
        }
      }
    }
    if (!centerRecord) return;

    const cluster = buildCluster({
      data,
      project: projector,
      centerRecord,
      centerIndex,
      radius: 0.4,
    });
    if (!cluster) return;
    dispatch({ type: "SET_CLUSTER", payload: { cluster } }, { silent: true });

    if (!flyTo) {
      dispatch(
        {
          type: "FLY_TO",
          payload: {
            lat: cluster.centerLngLat[1],
            lng: cluster.centerLngLat[0],
            label: centerRecord.address ?? "",
            distance: 3,
          },
        },
        { silent: true }
      );
    }
  }, [selectedCluster, projector, data, selectedRecord, flyTo]);

  // ── Twin bootstrap for the AI ───────────────────────────────────
  // The ops engine (every assistant command: highlight, ghost,
  // preserve, dim) executes against the DOITT+PLUTO twin, which used
  // to be loaded only by the photoreal viewer. On Quest — where
  // photoreal never mounts — that left the AI with no buildings to
  // reason over: every command was a silent no-op. Load it here,
  // keyed to the framed block, whichever renderer is active.
  useEffect(() => {
    if (ops.twin || !selectedCluster?.centerLngLat) return;
    const [lng, lat] = selectedCluster.centerLngLat;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    const controller = new AbortController();
    let cancelled = false;
    // 8 s cap: on networks that silently drop the NYC data hosts the
    // fetch would otherwise hang forever and the AI would stay dead.
    const timer = setTimeout(() => controller.abort(), 8000);
    setTwinSource("loading");
    loadTwin({ lat, lng, signal: controller.signal })
      .then((t) => {
        if (cancelled) return;
        setTwin(t);
        setTwinSource("live");
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn("live twin unavailable — offline fallback:", err);
        const local = buildLocalTwin({
          records: selectedCluster.records,
          ids: selectedCluster.ids,
          centerLat: lat,
          centerLng: lng,
        });
        if (local.buildings.length) {
          setTwin(local);
          setTwinSource("local");
        } else {
          setTwinSource("failed");
        }
      })
      .finally(() => clearTimeout(timer));
    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [ops.twin, selectedCluster]);

  useEffect(() => {
    if (!inXR && placementMode) {
      dispatch(
        { type: "SET_PLACEMENT", payload: { placementMode: false } },
        { silent: true }
      );
    }
  }, [inXR, placementMode]);

  useEffect(() => {
    if (viewMode === "human" && !selectedCluster && !selectedRecord) {
      dispatch(
        { type: "SET_VIEW_MODE", payload: { viewMode: "tabletop" } },
        { silent: true }
      );
    }
  }, [viewMode, selectedCluster, selectedRecord]);

  // Set-ified emphasis for the massing/AR renderer.
  const highlightSet = useMemo(
    () => (highlightIds.length ? new Set(highlightIds) : null),
    [highlightIds]
  );
  const preservedSet = useMemo(
    () => (preservedIds.length ? new Set(preservedIds) : null),
    [preservedIds]
  );

  // Street name only — never raw coordinates.
  const locationName = useMemo(() => {
    const raw = flyTo?.label || selectedCluster?.summary?.tallest?.address;
    return raw ? toTitleCase(raw) : "Selected Street";
  }, [flyTo, selectedCluster]);

  // ── Handlers ────────────────────────────────────────────────────
  const handleSelect = useCallback((record, id) => {
    dispatch({ type: "SELECT_BUILDING", payload: { record, id } });
  }, []);

  const handleClearSelection = useCallback(() => {
    dispatch({ type: "CLEAR_SELECTION" }, { silent: true });
  }, []);

  const handleClusterChange = useCallback((cluster) => {
    dispatch({ type: "SET_CLUSTER", payload: { cluster } });
  }, []);

  const handleClearCluster = useCallback(() => {
    dispatch({ type: "CLEAR_CLUSTER" });
  }, []);

  const handlePlaced = useCallback(() => {
    dispatch(
      { type: "SET_PLACEMENT", payload: { placementMode: false } },
      { silent: true }
    );
  }, []);

  const handleTogglePlacement = useCallback(() => {
    dispatch({
      type: "SET_PLACEMENT",
      payload: { placementMode: !placementMode },
    });
  }, [placementMode]);

  const handleLayerChange = useCallback((layer) => {
    dispatch({ type: "SET_LAYER", payload: { layerMode: layer } });
  }, []);

  const handleToolChange = useCallback((tool) => {
    dispatch({ type: "SET_TOOL", payload: { tool } });
  }, []);

  const handleEnterXR = useCallback(() => {
    const enter = () => {
      try {
        if (xrCapability.mode === "immersive-vr") {
          xrStore.enterVR();
        } else {
          xrStore.enterAR();
        }
      } catch (err) {
        console.warn("enterXR failed", err);
      }
    };
    if (usePhotoreal) {
      // Mount the model canvas first so the XR session has a renderer
      // to bind to, then request the session on the next frames.
      setXrPrep(true);
      setTimeout(enter, 400);
      // If the user cancels the permission prompt, fall back.
      setTimeout(() => {
        if (!xrStore.getState().session) setXrPrep(false);
      }, 6000);
    } else {
      enter();
    }
  }, [xrCapability.mode, usePhotoreal]);

  // Session over → return to the photoreal viewer.
  useEffect(() => {
    if (inXR) return;
    if (xrPrep && !xrStore.getState().session) {
      const t = setTimeout(() => setXrPrep(false), 800);
      return () => clearTimeout(t);
    }
  }, [inXR, xrPrep]);

  const handleExitAR = useCallback(() => {
    const session = xrStore.getState().session;
    if (session) session.end().catch(() => {});
  }, []);

  const canEnterScale = !!(selectedCluster || selectedRecord);

  const handleEnterScale = useCallback(() => {
    if (!canEnterScale) return;
    dispatch({ type: "SET_VIEW_MODE", payload: { viewMode: "human" } });
  }, [canEnterScale]);

  const handleReturnTabletop = useCallback(() => {
    dispatch({ type: "SET_VIEW_MODE", payload: { viewMode: "tabletop" } });
  }, []);

  const handleBrushClusterFromSelection = useCallback(() => {
    if (!selectedRecord || !projector) return;
    let centerIndex = data.indexOf(selectedRecord);
    const cluster = buildCluster({
      data,
      project: projector,
      centerRecord: selectedRecord,
      centerIndex,
      radius: selectedCluster?.radius ?? DEFAULT_CLUSTER_RADIUS,
    });
    if (cluster) dispatch({ type: "SET_CLUSTER", payload: { cluster } });
  }, [selectedRecord, selectedCluster, projector, data]);

  const handleChangeArea = useCallback(() => {
    dispatch({ type: "SET_BOROUGH", payload: { borough: null } });
  }, []);

  const hasProposal = ops.ghosts.size > 0;

  // Memo is offered once the session has produced anything worth
  // accounting for: a gesture episode, a taught rule, or a constraint.
  const evidence = useEvidence();
  const sessionHasContent =
    evidence.episodeCount > 0 ||
    evidence.rules.length > 0 ||
    evidence.constraints.length > 0;

  const arFlowHint = useMemo(() => {
    if (!inXR) return "";
    if (placementMode) {
      return "Aim at a table or floor, then pinch / trigger to place the street.";
    }
    if (viewMode === "human") {
      return "Walk the street. Pinch a building to inspect. Use Return for tabletop.";
    }
    if (hasProposal) {
      return "Push the wipe plane through the model to sweep current → proposed.";
    }
    return "Walk around the street model. Pinch a building to select it.";
  }, [inXR, placementMode, viewMode, hasProposal]);

  return (
    <div className="street-shell">
      {/* ── Header scrim ───────────────────────────────────────── */}
      {!inXR && (
        <header className="street-header">
          <div className="street-header-loc">
            <span className="street-pin">{Icon.pin}</span>
            <div>
              <div className="street-location-name">{locationName}</div>
              <div className="street-location-sub">{focusBorough}</div>
            </div>
          </div>
          <div className="street-actions">
            <button
              type="button"
              onClick={() => downloadMemo()}
              title="Download a one-page account of this session — what changed, what you taught it, where you stood"
              disabled={!sessionHasContent}
            >
              {Icon.memo}
              Memo
            </button>
            <button type="button" onClick={handleChangeArea}>
              {Icon.map}
              Change Area
            </button>
            <button
              type="button"
              className="street-ar-btn"
              onClick={handleEnterXR}
              disabled={!canEnterXR}
              title={
                canEnterXR
                  ? "Place this street on your table in passthrough"
                  : "Open on Quest Browser (HTTPS) to use AR"
              }
            >
              {Icon.headset}
              Open in AR
            </button>
          </div>
        </header>
      )}

      <div className="street-canvas">
        {(() => {
          const massingScene = (
            <LevitatingCityScene
              xrStore={xrStore}
              data={data}
              selectedId={selectedId}
              selectedRecord={selectedRecord}
              selectedCluster={selectedCluster}
              onSelect={handleSelect}
              onClearSelection={handleClearSelection}
              onClusterChange={handleClusterChange}
              onClearCluster={handleClearCluster}
              viewMode={viewMode}
              layerMode={layerMode}
              activeTool={activeTool}
              focusBorough={focusBorough}
              placementMode={placementMode}
              onPlaced={handlePlaced}
              onReturnTabletop={handleReturnTabletop}
              onEnterScale={handleEnterScale}
              onLayerChange={handleLayerChange}
              onToolChange={handleToolChange}
              onBrushCluster={handleBrushClusterFromSelection}
              onExitAR={handleExitAR}
              scenarioView={scenarioView}
              highlightIds={highlightSet}
              preservedIds={preservedSet}
              debugXR={DEBUG_XR}
              twinSource={twinSource}
            />
          );
          if (usePhotoreal && !inXR && !xrPrep) {
            return (
              <PhotorealBoundary
                fallback={massingScene}
                onFail={() => setPhotorealFailed(true)}
              >
                <Suspense
                  fallback={
                    <div className="photoreal-status">
                      Loading photorealistic viewer…
                    </div>
                  }
                >
                  <PhotorealView />
                </Suspense>
              </PhotorealBoundary>
            );
          }
          return massingScene;
        })()}

        {/* ── Floating chrome (desktop only) ─────────────────────── */}
        {!inXR && (
          <>
            {/* One continuous current → proposed scrub. Appears only
                once a proposal exists; replaces the old 3-state toggle. */}
            {hasProposal && (
              <div className="street-scrub">
                <span className="street-scrub-label">Current</span>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  value={ops.scrub}
                  onChange={(e) => setScrub(+e.target.value)}
                  aria-label="Scrub between the current street and the proposal"
                />
                <span className="street-scrub-label">Proposed</span>
              </div>
            )}

            {viewMode === "human" && (
              <button
                type="button"
                className="spatial-return-tabletop-btn"
                onClick={handleReturnTabletop}
              >
                Return to Street Model
              </button>
            )}

            <BuildingInfoCard />
            <IntentLine />
            <AssistantPill />
          </>
        )}

        <ARVoiceLoop active={inXR} />

        {/* ── AR session banner ──────────────────────────────────── */}
        {inXR && (
          <div className="spatial-ar-banner spatial-ar-banner-expanded">
            <div className="spatial-ar-banner-row">
              <span className="spatial-ar-badge">AR</span>
              <span className="spatial-ar-hint">{arFlowHint}</span>
            </div>

            <div className="spatial-ar-banner-actions">
              <button
                type="button"
                className={placementMode ? "active" : ""}
                onClick={handleTogglePlacement}
              >
                {placementMode ? "Cancel" : "Place"}
              </button>
              {selectedRecord && !selectedCluster && viewMode === "tabletop" && (
                <button type="button" onClick={handleBrushClusterFromSelection}>
                  Brush area
                </button>
              )}
              {canEnterScale && viewMode === "tabletop" && (
                <button
                  type="button"
                  className="spatial-ar-action-primary"
                  onClick={handleEnterScale}
                >
                  Enter Scale
                </button>
              )}
              {viewMode === "human" && (
                <button type="button" onClick={handleReturnTabletop}>
                  Return
                </button>
              )}
              <button type="button" onClick={handleExitAR}>
                Exit AR
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default SpatialTwinView;
