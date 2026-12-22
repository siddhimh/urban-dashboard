import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { XR, useXR } from "@react-three/xr";
import SpatialBuildingLayer from "./spatial-building-layer";
import FootprintBuildingLayer from "./footprint-building-layer";
import BuildingTooltip from "./building-tooltip";
import {
  buildCluster,
  ClusterHalo,
  ClusterLabel,
} from "./cluster-controller";
import HumanScaleMode from "./human-scale-mode";
import { HeightProbeOverlay } from "./xr-tools";
import ScenarioGhostLayer from "./scenario-ghost-layer";
import {
  AR_MODEL_ROTATION_Y,
  AR_POSITION_INITIAL,
  AR_SCALE_INITIAL,
  AR_SCALE_MAX,
  AR_SCALE_MIN,
  HitTestReticle,
  XRDebugHUD,
  useXRButtonShortcuts,
  useXRGrabMove,
  useXRThumbstickScale,
  useXRThumbstickRotate,
  useXRThumbstickLocomotion,
  useXRTwoHandPinchScale,
} from "./xr-interactions";
import { ARDashboard, ARInfoCard } from "./ar-ui";
import {
  ARWipePlane,
  HoverLift,
  SoftContactShadow,
  useXRTwoHandPinchRotate,
} from "./ar-street";
import { useScenarioStore } from "./scenario-store";
import FlyToController from "./fly-to-controller";
import HandPushController from "./hand-push";
import GazeDwellTracker from "./gaze-tracker";
import {
  IntentReadingOverlay,
  ARIntentPanel,
  IntentAudioCue,
} from "./intent-overlay";
import {
  chooseReadingById,
  intentOwnsId,
  setResolvedEntries,
} from "../../state/intent-engine";
import { askAssistant } from "../../state/assistant";

// Photoreal diorama: lazy so 3d-tiles-renderer (a heavy vendors chunk)
// downloads only when the mode actually activates in a session.
const ARPhotorealDiorama = lazy(() => import("./ar-photoreal-diorama"));
import {
  createProjection,
  derivePlatformSize,
  getGeoExtent,
  NYC_EXTENT,
} from "../../utils/projection";
import {
  fetchFootprintsForRecords,
  getCachedFootprint,
} from "../../utils/footprints";
import { buildLayerStats } from "../../utils/layer-stats";
import { buildMetricNormalizer } from "../../utils/spatial-colors";

// Visual size of the model on the desktop scene. WebXR shrinks the
// entire outer group to scale * WORLD_SIZE on its long axis, putting
// Manhattan on the user's tabletop (~0.3 m -> 1.5 m via gestures).
const WORLD_SIZE = 12;
const SPATIAL_MAX_BUILDINGS = 5000;

// Initial cluster brush radius in world units. The PDF wants a
// "cluster of nearby buildings" -- ~6% of WORLD_SIZE picks up a
// neighborhood-sized swath without overwhelming the platform.
export const DEFAULT_CLUSTER_RADIUS = 0.7;
export const CLUSTER_RADIUS_MIN = 0.2;
export const CLUSTER_RADIUS_MAX = 3.0;

function getRecordId(d, index) {
  return d.bbl || d.bin || d.id || index;
}

function speakLine(text) {
  try {
    if (!text || typeof window === "undefined" || !window.speechSynthesis) {
      return;
    }
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.05;
    window.speechSynthesis.speak(u);
  } catch {
    // Voice output is a nicety.
  }
}

// Canned AR prompts, cycled after each ask. Quest Browser has no
// SpeechRecognition and no keyboard inside a session, so these buttons
// ARE the in-headset language channel. Every one is understood by the
// deterministic local parser, so they work with zero quota.
const AR_PROMPT_SETS = [
  [
    "Highlight the pre-war buildings",
    "Where could this street grow?",
    "Add three floors where there is room",
  ],
  [
    "Preserve the pre-war buildings",
    "Dim everything else",
    "Start over",
  ],
];

function BasePlatform({ width, depth }) {
  const outerW = width + 0.4;
  const outerD = depth + 0.4;
  return (
    <group position={[0, -0.08, 0]}>
      {/* Portfolio re-skin: white architectural model on a black plinth
          — the site's black/white contrast, in 3D. */}
      <mesh receiveShadow>
        <boxGeometry args={[outerW, 0.18, outerD]} />
        <meshStandardMaterial
          color="#111827"
          roughness={0.82}
          metalness={0.12}
          transparent
          opacity={0.98}
        />
      </mesh>

      <mesh position={[0, 0.095, 0]} receiveShadow>
        <boxGeometry args={[width, 0.02, depth]} />
        <meshStandardMaterial
          color="#ffffff"
          roughness={0.94}
          metalness={0.02}
        />
      </mesh>

      <mesh position={[0, 0.112, 0]}>
        <boxGeometry args={[width + 0.3, 0.01, depth + 0.3]} />
        <meshBasicMaterial color="#000000" transparent opacity={0.08} />
      </mesh>
    </group>
  );
}

// Rectangular grid sized to the platform. planeGeometry segments give
// us the wireframe; the divisions are tuned to keep cells roughly
// square regardless of the borough's aspect ratio.
function PlatformGrid({ width, depth }) {
  const segX = Math.max(4, Math.round(width * 1.2));
  const segZ = Math.max(4, Math.round(depth * 1.2));
  return (
    <mesh
      position={[0, 0.05, 0]}
      rotation={[-Math.PI / 2, 0, 0]}
      raycast={() => null}
    >
      <planeGeometry args={[width, depth, segX, segZ]} />
      <meshBasicMaterial
        color="#d1d5db"
        wireframe
        transparent
        opacity={0.65}
      />
    </mesh>
  );
}

// Platform text labels removed in the planning-studio redesign — the
// model surface stays clean (the header breadcrumb names the area).

// Exported so FlyToController can map projector coordinates (unscaled
// world units) into the rendered position of the buildings group, which
// is scaled by this factor in tabletop city mode.
export const TABLETOP_MODEL_SCALE = 0.95;

function getModelScale(scaleMode) {
  if (scaleMode === "building") return 1.25;
  if (scaleMode === "borough") return 1.08;
  return TABLETOP_MODEL_SCALE;
}

// Translucent ring on the platform under the selected building. Lives
// in the same local coord system as the building layers, so the model
// group's scale + position transforms it into world space.
function PlatformHaloRing({ position, radius = 0.32 }) {
  if (!position) return null;
  const inner = radius * 0.65;
  const outer = radius * 1.4;
  return (
    <mesh
      position={[position[0], 0.001, position[2]]}
      rotation={[-Math.PI / 2, 0, 0]}
      raycast={() => null}
    >
      <ringGeometry args={[inner, outer, 64]} />
      <meshBasicMaterial
        color="#0f766e"
        transparent
        opacity={0.55}
        side={THREE.DoubleSide}
        depthWrite={false}
      />
    </mesh>
  );
}

function LevitatingCityScene({ xrStore, ...props }) {
  // Canvas + XR live at this outer boundary so that useXR (and all
  // session-aware logic) can run inside SceneContent.
  return (
    <Canvas
      shadows
      camera={{ position: [6.5, 6, 11], fov: 45 }}
      gl={{
        antialias: true,
        toneMapping: THREE.ACESFilmicToneMapping,
        toneMappingExposure: 1.05,
      }}
      style={{ width: "100%", height: "100%" }}
      onPointerMissed={() => props.onClearSelection?.()}
    >
      {xrStore ? (
        <XR store={xrStore}>
          <SceneContent {...props} />
        </XR>
      ) : (
        <SceneContent {...props} />
      )}
    </Canvas>
  );
}

// Resets the camera to the tabletop overview pose when the user
// returns from human scale, so they don't land at PointerLock's last
// position (typically deep inside a tower).
function TabletopCameraReset({ viewMode }) {
  const { camera } = useThree();
  const last = useRef(viewMode);
  useEffect(() => {
    const prev = last.current;
    last.current = viewMode;
    if (viewMode === "tabletop" && prev !== "tabletop") {
      camera.position.set(6.5, 6, 11);
      camera.fov = 45;
      camera.near = 0.1;
      camera.far = 1000;
      camera.updateProjectionMatrix();
      camera.lookAt(0, 0.5, 0);
    }
  }, [viewMode, camera]);
  return null;
}

function SceneContent({
  data = [],
  selectedId,
  selectedRecord,
  selectedCluster = null,
  onSelect,
  onClearSelection,
  onClusterChange,
  onClearCluster,
  viewMode = "tabletop",
  layerMode = "neutral",
  activeTool = "none",
  focusBorough = "Manhattan",
  placementMode = false,
  onPlaced,
  onReturnTabletop,
  onEnterScale,
  onLayerChange,
  onToolChange,
  onBrushCluster,
  onExitAR,
  onStatsChange,
  autoRotate = false,
  scenarioView = "overlay",
  highlightIds = null, // Set of ids the assistant highlighted
  preservedIds = null, // Set of ids marked "preserve"
  debugXR = false,
  twinSource = "loading", // loading | live | local | failed
}) {
  const session = useXR((s) => s.session);
  const inXR = !!session;

  // View-mode flags drive which input behaviours are live: the model-
  // scale gesture only in tabletop, locomotion only in human scale.
  const isTabletop = viewMode !== "human";
  const isHuman = viewMode === "human";

  // AR street mode: with a framed block, the tabletop model is THE
  // STREET (recentered on the cluster, ~1.2 m across when placed) —
  // not the whole borough. Registration with the desktop scene state
  // is what makes "reduce this one" carry across.
  const arStreet = !!(inXR && isTabletop && selectedCluster);

  // Photoreal diorama mode: Google tiles + invisible vector twin on
  // the table, replacing the grey massing when available. ON by
  // default (the concept is photoreal-first); any tiles failure flips
  // back to massing automatically, and the dashboard has a toggle.
  const [dioramaOn, setDioramaOn] = useState(true);
  const [dioramaStatus, setDioramaStatus] = useState("idle");
  const handleDioramaStatus = useCallback((status) => {
    setDioramaStatus(status);
    if (status === "error") {
      console.warn("photoreal diorama failed — falling back to massing");
      setDioramaOn(false);
    }
  }, []);
  const dioramaAvailable = !!(
    process.env.REACT_APP_GOOGLE_MAPS_KEY && arStreet
  );
  const dioramaActive = dioramaAvailable && dioramaOn;

  const streetSize = arStreet ? selectedCluster.radius * 2 * 1.35 : null;
  const streetScaleInitial = arStreet
    ? THREE.MathUtils.clamp(1.2 / streetSize, 0.35, 3)
    : AR_SCALE_INITIAL;
  const arScaleMin = arStreet ? 0.35 : AR_SCALE_MIN;
  const arScaleMax = arStreet ? 3 : AR_SCALE_MAX;
  const proposals = useScenarioStore();

  // Wipe plane position in projector space; null = full proposal.
  const [wipeX, setWipeX] = useState(null);

  // Milestone 1: tabletop is the "city" scale we used to ship; human
  // scale is wired in Milestone 4. Keep the same overall sizing.
  const modelScale = useMemo(
    () => getModelScale(viewMode === "human" ? "building" : "city"),
    [viewMode]
  );

  // Source-of-truth AR scale. Driven by either the thumbstick or a
  // two-hand pinch gesture; both hooks write through the same ref so
  // they compose cleanly. The state mirror exists so React can re-
  // render the group's `scale` prop when the value moves.
  const arScaleRef = useRef(AR_SCALE_INITIAL);
  const [arScale, setArScale] = useState(AR_SCALE_INITIAL);

  // AR placement anchor. Starts in front of the user; `Place` mode +
  // the hit-test reticle move it onto a real surface, and grip-to-move
  // drags it by hand. The ref is the live value the grab hook mutates;
  // the state mirror re-renders the group transform.
  const [arPosition, setArPosition] = useState(AR_POSITION_INITIAL);
  const arPositionRef = useRef(AR_POSITION_INITIAL);

  // User tilt of the model around X (pitch) and Z (roll), driven by the
  // left thumbstick. Ref is the live value; state mirrors it.
  const [arRotation, setArRotation] = useState([0, 0, 0]);
  const arRotationRef = useRef([0, 0, 0]);

  // Camera, for keeping a freshly placed model in front of the viewer.
  const { camera } = useThree();

  // Reset scale + position + tilt every time a new XR session starts.
  // Without this, a user who shrunk the model last session would re-enter
  // at the tiny size and report "AR is broken".
  useEffect(() => {
    if (inXR) {
      arScaleRef.current = streetScaleInitial;
      setArScale(streetScaleInitial);
      setArPosition(AR_POSITION_INITIAL);
      arPositionRef.current = AR_POSITION_INITIAL;
      setArRotation([0, 0, 0]);
      arRotationRef.current = [0, 0, 0];
      setWipeX(null);
    }
  }, [inXR, streetScaleInitial]);

  // Track the last XR pointer event so the debug HUD can show "the
  // ray hit a building" or "the click reached the canvas".
  const [lastXREvent, setLastXREvent] = useState(null);

  // Ask-the-AI state for the in-headset dashboard. The reply is both
  // spoken and shown; prompt sets cycle so the second press offers the
  // natural follow-ups.
  const [askState, setAskState] = useState({ busy: false, say: "", turn: 0 });
  const handleAsk = useCallback(async (text) => {
    setAskState((s) => ({ ...s, busy: true }));
    try {
      const { say } = await askAssistant(text);
      setAskState((s) => ({
        busy: false,
        say: say || "Done.",
        turn: s.turn + 1,
      }));
      speakLine(say);
    } catch (err) {
      console.warn("AR ask failed", err);
      setAskState((s) => ({
        busy: false,
        say: "That didn't work — try another.",
        turn: s.turn + 1,
      }));
    }
  }, []);
  const askSuggestions =
    AR_PROMPT_SETS[askState.turn % AR_PROMPT_SETS.length];

  // Tabletop-only: thumbstick + two-hand pinch resize the whole model.
  // In human scale the thumbstick is repurposed for locomotion below.
  useXRThumbstickScale({
    scaleRef: arScaleRef,
    setScale: setArScale,
    enabled: inXR && isTabletop,
    min: arScaleMin,
    max: arScaleMax,
  });

  useXRTwoHandPinchScale({
    scaleRef: arScaleRef,
    setScale: setArScale,
    enabled: inXR && isTabletop,
    min: arScaleMin,
    max: arScaleMax,
  });

  // Two-hand pinch also rotates — one gesture, scale + turntable
  // together, like handling a physical model.
  useXRTwoHandPinchRotate({
    rotationRef: arRotationRef,
    setRotation: setArRotation,
    enabled: inXR && isTabletop,
  });

  // Grip-to-move: drag the whole floating city by hand. Tabletop only;
  // in human scale the grip is free and the thumbstick walks instead.
  useXRGrabMove({
    positionRef: arPositionRef,
    setPosition: setArPosition,
    enabled: inXR && isTabletop,
  });

  // Left thumbstick tilts the model around X / Z (right stick scales).
  useXRThumbstickRotate({
    rotationRef: arRotationRef,
    setRotation: setArRotation,
    enabled: inXR && isTabletop,
  });

  // Human-scale AR locomotion: a wrapper group we slide opposite to the
  // user's intended motion so they can walk the block beyond the few
  // metres of real floor space. Reset to origin each time human scale
  // begins so re-entering doesn't accumulate drift.
  const humanGroupRef = useRef(null);
  const [humanDepth, setHumanDepth] = useState(0);
  const handleHumanLayout = useCallback((l) => {
    setHumanDepth(l?.depthM ?? 0);
  }, []);
  useXRThumbstickLocomotion({
    groupRef: humanGroupRef,
    enabled: inXR && isHuman,
    speed: 8,
  });
  // On entering human scale, slide the whole block so the user starts at
  // its near (south) edge in open space, ~12 m in front of the buildings
  // -- not inside them. Thumbstick walks them in from there.
  useEffect(() => {
    if (isHuman && humanGroupRef.current) {
      const setback = humanDepth ? humanDepth / 2 + 12 : 0;
      humanGroupRef.current.position.set(0, 0, -setback);
    }
  }, [isHuman, humanDepth]);

  // Hit-test reticle commits a new anchor; the parent toolbar is
  // responsible for exiting placement mode (so the user can chain
  // multiple repositions if they re-enter it).
  const handlePlaced = useCallback(
    (hit) => {
      if (!hit?.position) return;
      // Guard against the model landing behind / beside the viewer (the
      // hit-test follows head gaze, which can resolve to a far wall). If
      // the hit isn't comfortably in front, drop it 0.7 m ahead instead,
      // keeping the surface height.
      let p = hit.position;
      const fwd = new THREE.Vector3();
      camera.getWorldDirection(fwd);
      fwd.y = 0;
      if (fwd.lengthSq() > 1e-6) {
        fwd.normalize();
        const dx = hit.position[0] - camera.position.x;
        const dz = hit.position[2] - camera.position.z;
        if (dx * fwd.x + dz * fwd.z < 0.2) {
          p = [
            camera.position.x + fwd.x * 0.7,
            hit.position[1],
            camera.position.z + fwd.z * 0.7,
          ];
        }
      }
      setArPosition(p);
      arPositionRef.current = p;
      onPlaced?.(hit);
    },
    [onPlaced, camera]
  );

  // Reliable "bring the city to me": snap it ~0.6 m in front at a
  // comfortable tabletop height AND back to tabletop size — the
  // symmetric undo of Room scale. Replaces the gaze hit-test
  // placement, which jumped the model to wherever the head ray
  // happened to land.
  const handleRecenter = useCallback(() => {
    const f = new THREE.Vector3();
    camera.getWorldDirection(f);
    f.y = 0;
    if (f.lengthSq() < 1e-6) return;
    f.normalize();
    const p = [
      camera.position.x + f.x * 0.6,
      Math.max(0.1, camera.position.y - 0.45),
      camera.position.z + f.z * 0.6,
    ];
    setArPosition(p);
    arPositionRef.current = p;
    arScaleRef.current = streetScaleInitial;
    setArScale(streetScaleInitial);
  }, [camera, streetScaleInitial]);

  // Room scale: the model becomes a floor-standing, walk-around piece
  // (~3 m across) resting on the real floor in front of the user —
  // the "evidence room" presentation — instead of a 1.2 m tabletop.
  // local-floor reference space puts y = 0 at the actual floor.
  const handleRoomScale = useCallback(() => {
    const f = new THREE.Vector3();
    camera.getWorldDirection(f);
    f.y = 0;
    if (f.lengthSq() < 1e-6) return;
    f.normalize();
    const targetM = 3.0;
    const sizeUnits = arStreet ? streetSize : WORLD_SIZE;
    const s = THREE.MathUtils.clamp(targetM / sizeUnits, arScaleMin, arScaleMax);
    // Plinth bottom sits at local y ≈ −0.17; lift so it rests ON the
    // floor. The photoreal diorama's ground is already at local 0.
    const y = dioramaActive ? 0.02 : 0.17 * s + 0.01;
    const dist = targetM * 0.55 + 0.4;
    const p = [
      camera.position.x + f.x * dist,
      y,
      camera.position.z + f.z * dist,
    ];
    arScaleRef.current = s;
    setArScale(s);
    setArPosition(p);
    arPositionRef.current = p;
  }, [camera, arStreet, streetSize, arScaleMin, arScaleMax, dioramaActive]);

  // Physical-button escape hatch: B/Y short-press returns from human
  // scale (or recenters the tabletop model), holding it exits AR. The
  // ray-pointer dashboard remains the rich UI, but a session must
  // never depend on it to be leavable.
  useXRButtonShortcuts({
    enabled: inXR,
    isHuman,
    onReturnTabletop,
    onRecenter: handleRecenter,
    onExit: onExitAR,
  });

  // Auto-place on session start: once the headset delivers a real pose
  // (a few frames in), snap the model 0.6 m in front of wherever the
  // user is actually looking. The fixed spawn point sat at the session
  // origin, which on Quest can be behind the user or across the room —
  // "AR shows nothing" was usually this.
  const autoPlaceFrames = useRef(0);
  useEffect(() => {
    if (!inXR) autoPlaceFrames.current = 0;
  }, [inXR]);
  useFrame((state) => {
    if (!inXR || !isTabletop || autoPlaceFrames.current > 12) return;
    if (!state.gl.xr?.isPresenting) return;
    autoPlaceFrames.current += 1;
    if (autoPlaceFrames.current === 12) handleRecenter();
  });

  // Single computation of extent + projector + platform dims. Children
  // all read from this same projector so boxes and footprints share a
  // coordinate system. Declared early because handleSelect closes over
  // `project` -- the useCallback dep array reads it synchronously.
  const { project, dims } = useMemo(() => {
    const extent = getGeoExtent(data) ?? NYC_EXTENT;
    const projector = createProjection(extent, { worldSize: WORLD_SIZE });
    const d = derivePlatformSize(extent, WORLD_SIZE);
    return { project: projector, dims: d };
  }, [data]);

  // Per-dataset layer statistics + active layer normalizer. Computed
  // once per data change; the normalizer changes when layerMode flips.
  const stats = useMemo(() => buildLayerStats(data), [data]);
  const normalizer = useMemo(
    () => buildMetricNormalizer(layerMode, stats),
    [layerMode, stats]
  );
  useEffect(() => {
    onStatsChange?.(stats);
  }, [stats, onStatsChange]);

  // Cluster id set: O(1) "is this building part of the active cluster"
  // lookup for the layer renderers. Lifted into useMemo so the layers
  // can use it as a dependency without recreating Sets on every render.
  const clusterIds = useMemo(() => {
    if (!selectedCluster?.ids?.length) return null;
    return new Set(selectedCluster.ids);
  }, [selectedCluster]);

  // Scene-local hover state. We track full anchor info (record + 3D
  // position) so the tooltip + ring can be placed without round-
  // tripping that data through SpatialTwinView.
  const [hoveredAnchor, setHoveredAnchor] = useState(null);
  const [selectedAnchor, setSelectedAnchor] = useState(null);

  // Layers fire { id, record, pos, base, footprint } -- the layer
  // already has all of that in hand. The scene normalizes the
  // contract for downstream consumers (SpatialTwinView wants the
  // record + id; the tooltip + ring read pos / footprint locally).
  const handleHover = useCallback((anchor) => {
    setHoveredAnchor(anchor ?? null);
  }, []);

  const handleSelect = useCallback(
    (anchor) => {
      if (!anchor) return;

      // While the intent engine is asking which of two readings a
      // gesture meant, tapping a lit building IS the answer — pointing
      // resolves the question before normal selection applies.
      if (intentOwnsId(anchor.id)) {
        chooseReadingById(anchor.id);
        return;
      }

      setSelectedAnchor(anchor);
      setLastXREvent(
        `select ${String(anchor.id).slice(0, 8)} @ ${new Date()
          .toISOString()
          .slice(11, 19)}`
      );

      // Shift-click -> cluster brush pick. Build a new cluster
      // anchored on this building using the active radius (or the
      // default if no cluster exists yet).
      if (anchor.shiftKey && onClusterChange) {
        const prevRadius = selectedCluster?.radius ?? DEFAULT_CLUSTER_RADIUS;
        const next = buildCluster({
          data,
          project,
          centerRecord: anchor.record,
          centerIndex: anchor.index ?? -1,
          radius: prevRadius,
        });
        if (next) {
          onClusterChange(next);
        }
        return;
      }

      onSelect?.(anchor.record, anchor.id);
    },
    [data, project, selectedCluster, onClusterChange, onSelect]
  );

  // SpatialTwinView's "clear selection" button (and the canvas's
  // onPointerMissed handler) both drive the parent's selectedId to
  // null; we mirror that into the scene's local selectedAnchor so the
  // ring and the cyan footprint mesh disappear together.
  useEffect(() => {
    if (selectedId == null) {
      setSelectedAnchor(null);
    }
  }, [selectedId]);

  // Pull hovered/selected ids out of the anchors so the layers know
  // which instance to recolor. The anchor objects also carry the
  // position the tooltip / ring need.
  const hoveredId = hoveredAnchor?.id ?? null;
  const localSelectedId = selectedAnchor?.id ?? selectedId ?? null;

  // Phase 2: stream real building footprints in. Keys are the original
  // index in `data` (per the contract of fetchFootprintsForRecords).
  // We rebuild a partial Map on every batch by walking the fetcher's
  // record cache so the scene shows a gradual box -> footprint flip
  // instead of one big swap when the whole job resolves.
  const [footprintsByIndex, setFootprintsByIndex] = useState(() => new Map());
  const lastProgressRef = useRef(0);

  useEffect(() => {
    setFootprintsByIndex(new Map());
    lastProgressRef.current = 0;
    if (!data || data.length === 0) return undefined;

    const controller = new AbortController();
    let cancelled = false;

    const buildPartialMap = () => {
      const partial = new Map();
      for (let i = 0; i < data.length; i++) {
        const fp = getCachedFootprint(data[i]);
        if (fp) partial.set(i, fp);
      }
      return partial;
    };

    fetchFootprintsForRecords(data, {
      signal: controller.signal,
      onProgress: () => {
        if (cancelled) return;
        // Throttle: rebuilding + re-merging geometry on every batch
        // (~334 batches for 5000 records) would tank the frame rate.
        const now = performance.now();
        if (now - lastProgressRef.current < 250) return;
        lastProgressRef.current = now;
        setFootprintsByIndex(buildPartialMap());
      },
    }).then((results) => {
      if (cancelled) return;
      // Final commit ensures the last batch is reflected even if it
      // landed inside the throttle window.
      setFootprintsByIndex(new Map(results));
    });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [data]);

  // Records whose footprint hasn't (yet) resolved -- those stay on
  // the instant box renderer. Records whose footprint did resolve
  // get upgraded to real extruded polygons.
  const { boxData, footprintEntries } = useMemo(() => {
    const boxes = [];
    const fps = [];
    data.forEach((rec, i) => {
      const fp = footprintsByIndex.get(i);
      if (fp && fp.geometry) {
        fps.push({
          record: rec,
          id: getRecordId(rec, i),
          geometry: fp.geometry,
          heightRoof: fp.heightRoof,
        });
      } else {
        boxes.push(rec);
      }
    });
    return { boxData: boxes, footprintEntries: fps };
  }, [data, footprintsByIndex]);

  // AR street mode: only the framed block goes on the table. Ids stay
  // stable because footprint entries already carry theirs.
  const { arBoxData, arFootprintEntries } = useMemo(() => {
    if (!arStreet) return { arBoxData: boxData, arFootprintEntries: footprintEntries };
    const [cx, cz] = selectedCluster.center;
    const r = selectedCluster.radius * 1.6;
    const r2 = r * r;
    const inside = (rec) => {
      const { x, z } = project(+rec.longitude, +rec.latitude);
      const dx = x - cx;
      const dz = z - cz;
      return dx * dx + dz * dz <= r2;
    };
    return {
      arBoxData: boxData.filter(inside),
      arFootprintEntries: footprintEntries.filter((e) => inside(e.record)),
    };
  }, [arStreet, boxData, footprintEntries, selectedCluster, project]);

  // Hand-ray hover lifts the building out of the block (AR only).
  const hoveredEntry = useMemo(() => {
    if (!inXR || hoveredId == null) return null;
    return arFootprintEntries.find((e) => e.id === hoveredId) ?? null;
  }, [inXR, hoveredId, arFootprintEntries]);

  // The intent engine generalises only across lots whose footprints
  // have resolved (a rule applied to an invisible building would be
  // an inference the user can't see).
  useEffect(() => {
    setResolvedEntries(arFootprintEntries);
  }, [arFootprintEntries]);

  const platformW = arStreet ? streetSize : dims.platformWidth;
  const platformD = arStreet ? streetSize : dims.platformDepth;
  const recenter = arStreet
    ? [-selectedCluster.center[0], 0, -selectedCluster.center[1]]
    : [0, 0, 0];

  // In AR, drop the solid scene background + atmospheric fog so the
  // camera passthrough is visible. On desktop they restore the inky
  // void around the levitating plinth.
  return (
    <>
      {!inXR && isTabletop && <color attach="background" args={["#f4f5f9"]} />}
      {/* Tight fog: with the camera framed on one street, everything
          beyond the immediate neighborhood dissolves into the paper
          background — focused context, not a borough map. */}
      {!inXR && isTabletop && <fog attach="fog" args={["#f4f5f9", 5, 14]} />}

      {isTabletop && (
        <>
          <ambientLight intensity={0.55} />
          <hemisphereLight args={["#ffffff", "#d1d5db", 0.9]} />
          <directionalLight
            position={[6, 10, 5]}
            intensity={1.5}
            castShadow={!inXR}
            shadow-mapSize-width={2048}
            shadow-mapSize-height={2048}
          />
          <pointLight position={[-6, 4, -4]} intensity={0.35} color="#ffffff" />
        </>
      )}

      {/* Surface-placement reticle: lives outside the BoroughTwin
          group so its world-space position is independent of the
          model's transform. The Place button in the AR banner toggles
          `placementMode`; once visible, the reticle tracks the nearest
          plane in front of the user and waits for a select. */}
      {inXR && placementMode && (
        <HitTestReticle visible onPlace={handlePlaced} />
      )}

      {/* Controller help now lives behind the dashboard's "?" toggle,
          so it only appears on demand instead of always-on. The raw
          debug HUD is still available behind `debugXR`. */}
      {inXR && debugXR && (
        <XRDebugHUD scale={arScale} lastEvent={lastXREvent} enabled />
      )}

      {/* The system's side of the core loop, in-headset: inference
          sentence + confidence + ray-clickable answers, floating above
          the model (DOM is not composited into an immersive session). */}
      {inXR && isTabletop && (
        <ARIntentPanel anchor={arPosition} modelScale={arScale} />
      )}

      {/* Building info callout, floating a little above the city. The
          lift tracks the model scale so it always clears the towers. */}
      {inXR && isTabletop && selectedRecord && !selectedCluster && (
        <ARInfoCard
          anchor={arPosition}
          record={selectedRecord}
          modelScale={arScale}
        />
      )}

      {/* The entire AR control surface, as WebGL (the DOM banner is not
          composited into an immersive headset). Anchored beside the
          model in world scale so the buttons are readable + ray-clickable. */}
      {inXR && (
        <ARDashboard
          selectedRecord={selectedRecord}
          selectedCluster={selectedCluster}
          layerMode={layerMode}
          onLayerChange={onLayerChange}
          activeTool={activeTool}
          onToolChange={onToolChange}
          placementMode={placementMode}
          onRecenter={handleRecenter}
          viewMode={viewMode}
          onEnterScale={onEnterScale}
          onReturn={onReturnTabletop}
          onBrushCluster={onBrushCluster}
          onExit={onExitAR}
          onClearSelection={onClearSelection}
          data={data}
          project={project}
          onClusterChange={onClusterChange}
          radiusMin={CLUSTER_RADIUS_MIN}
          radiusMax={CLUSTER_RADIUS_MAX}
          onAsk={handleAsk}
          askSuggestions={askSuggestions}
          askSay={askState.say}
          askBusy={askState.busy}
          askDataStatus={twinSource}
          dioramaAvailable={dioramaAvailable}
          dioramaOn={dioramaActive}
          dioramaStatus={dioramaStatus}
          onToggleDiorama={() => setDioramaOn((v) => !v)}
          onRoomScale={handleRoomScale}
        />
      )}

      {/* AR-aware wrapper: in AR, shrink the whole BoroughTwin onto
          a tabletop, rotate so the long edge reads horizontally, and
          float it in front of the user. */}
      <group
        visible={isTabletop}
        position={inXR ? arPosition : [0, 0, 0]}
        rotation={
          inXR
            ? [arRotation[0], AR_MODEL_ROTATION_Y + arRotation[1], arRotation[2]]
            : [0, 0, 0]
        }
        scale={inXR ? [arScale, arScale, arScale] : [1, 1, 1]}
      >
        {/* Photoreal diorama: the real block, clipped to a slab, with
            the invisible vector twin registered on top — all AI
            operations (highlight / ghost / preserve / dim) render on
            it via vector-twin. The massing subtree below is the
            fallback and the gesture-loop surface. */}
        {dioramaActive && (
          <Suspense fallback={null}>
            <ARPhotorealDiorama
              lat={selectedCluster.centerLngLat[1]}
              lng={selectedCluster.centerLngLat[0]}
              onStatus={handleDioramaStatus}
            />
          </Suspense>
        )}

        {!dioramaActive && (
          <>
        <BasePlatform width={platformW} depth={platformD} />
        <PlatformGrid width={platformW} depth={platformD} />

        {/* Soft contact shadow grounds the placed model on the real
            surface — passthrough lends it no shadow of its own. */}
        {inXR && <SoftContactShadow radius={platformW * 0.75} y={-0.19} />}

        {/* Buildings sit on the platform top surface (y ≈ 0.025) so
            there's no visible air gap between base and plinth. */}
        <group
          position={[0, 0.03, 0]}
          scale={[modelScale, 1, modelScale]}
        >
        <group position={recenter}>
          <SpatialBuildingLayer
            data={arBoxData}
            project={project}
            hoveredId={hoveredId}
            selectedId={localSelectedId}
            onHoverChange={handleHover}
            onSelect={handleSelect}
            maxBuildings={SPATIAL_MAX_BUILDINGS}
            layerMode={layerMode}
            normalizer={normalizer}
            clusterIds={clusterIds}
            highlightIds={highlightIds}
            preservedIds={preservedIds}
          />
          <FootprintBuildingLayer
            entries={arFootprintEntries}
            project={project}
            hoveredId={hoveredId}
            selectedId={localSelectedId}
            onHoverChange={handleHover}
            onSelect={handleSelect}
            layerMode={layerMode}
            normalizer={normalizer}
            clusterIds={clusterIds}
            highlightIds={highlightIds}
            preservedIds={preservedIds}
          />

          {/* Hover tooltip. On desktop the default <Html> overlay
              composites with the page DOM; in XR we switch to
              `transform` mode so the headset compositor renders it
              as a sprite in the scene. */}
          {hoveredAnchor && (
            <BuildingTooltip
              record={hoveredAnchor.record}
              position={hoveredAnchor.pos}
              transform={inXR}
            />
          )}

          {selectedAnchor && !selectedCluster && (
            <PlatformHaloRing
              position={selectedAnchor.base}
              radius={selectedAnchor.footprint}
            />
          )}

          {selectedCluster && (
            <>
              <ClusterHalo cluster={selectedCluster} />
              {/* Desktop keeps the model surface clean — block facts
                  live in the Current Block panel. In AR the floating
                  label is still the primary readout. */}
              {inXR && <ClusterLabel cluster={selectedCluster} detailed />}
            </>
          )}

          {isTabletop && activeTool === "heightProbe" && (
            <HeightProbeOverlay
              active
              anchor={selectedAnchor}
              stats={stats}
              mode="tabletop"
            />
          )}

          {isTabletop && scenarioView !== "current" && (
            <ScenarioGhostLayer
              project={project}
              entries={arFootprintEntries}
              variant={scenarioView}
              wipeX={arStreet ? wipeX : null}
            />
          )}

          {/* Hand-ray hover lifts + labels the building (the tooltip
              names it); pinch selects — the unambiguous referent. */}
          {hoveredEntry && <HoverLift entry={hoveredEntry} project={project} />}

          {/* The core loop, physical half: open-hand push lowers a
              building instantly (pull raises it), and the full gesture
              record — order, timing, reversal, standing position —
              lands in the evidence store for the intent engine. Never
              blocked on any model call. */}
          <HandPushController
            entries={arFootprintEntries}
            project={project}
            enabled={inXR && isTabletop && !placementMode}
          />

          {/* Standing context: head position + which building the view
              axis rests on, sampled continuously, piped into every
              model turn — never used as a trigger. */}
          <GazeDwellTracker
            entries={arFootprintEntries}
            project={project}
            enabled={isTabletop}
          />

          {/* Inference made visible: teal preview of a proposed
              generalisation; amber/blue sets while the engine asks
              which of two readings the gesture meant. */}
          <IntentReadingOverlay entries={arFootprintEntries} project={project} />

          {/* The AI's voice cue originates AT the building under
              discussion — spatial audio does more for presence than
              any visual effect. */}
          <IntentAudioCue entries={arFootprintEntries} project={project} />

          {/* The physical scrub: push the plane through the model and
              the proposal materializes across the block behind it. */}
          {arStreet && proposals.size > 0 && (
            <ARWipePlane
              halfWidth={streetSize / 2}
              depth={platformD}
              height={0.9}
              x={
                wipeX != null
                  ? wipeX - selectedCluster.center[0]
                  : streetSize / 2
              }
              onWipe={(nx) => setWipeX(nx + selectedCluster.center[0])}
            />
          )}

          {/* Note: AR building info is rendered by <ARInfoCard> above
              the city (WebGL); the old <Html> card was invisible in an
              immersive session, so it was removed. */}
        </group>
        </group>
          </>
        )}
      </group>

      <TabletopCameraReset viewMode={viewMode} />

      {/* Search / agent fly-to: desktop tabletop only. In XR the camera
          is the headset pose; in human scale PointerLock owns it. */}
      {!inXR && isTabletop && <FlyToController modelScale={modelScale} />}

      {isHuman && (
        // Locomotion wrapper: in AR this group is slid under the user's
        // feet by the thumbstick so they can walk the full-scale block.
        // On desktop it stays at the origin (PointerLock + WASD move the
        // camera instead) so the group transform is a harmless no-op.
        <group ref={humanGroupRef}>
          <HumanScaleMode
            cluster={selectedCluster}
            layerMode={layerMode}
            normalizer={normalizer}
            footprintEntries={footprintEntries}
            enabled={isHuman}
            inXR={inXR}
            groupRef={humanGroupRef}
            onLayout={handleHumanLayout}
            hoveredId={hoveredId}
            selectedId={localSelectedId}
            onHoverBuilding={handleHover}
            onSelectBuilding={(anchor) => handleSelect(anchor)}
          />
          {activeTool === "heightProbe" && (
            <HeightProbeOverlay
              active
              anchor={selectedAnchor}
              stats={stats}
              mode="human"
            />
          )}
        </group>
      )}

      {/* Camera control is owned by OrbitControls on desktop and by
          the headset / device pose in AR. We unmount OrbitControls in
          human mode so PointerLockControls (registered by
          HumanScaleMode via makeDefault) can take over without two
          rigs fighting for the camera. */}
      {isTabletop && (
        <OrbitControls
          makeDefault
          enabled={!inXR}
          enableDamping
          dampingFactor={0.08}
          minDistance={1.2}
          maxDistance={28}
          maxPolarAngle={Math.PI * 0.48}
          target={[0, 0.5, 0]}
          autoRotate={!inXR && autoRotate}
          autoRotateSpeed={0.9}
        />
      )}
    </>
  );
}

export default LevitatingCityScene;
