// Photorealistic street view — page two's desktop viewer.
//
// Two registered layers, one fact driving the whole architecture:
// Google's Photorealistic 3D Tiles are a single undifferentiated mesh
// with no building objects, IDs or attributes — nothing in them can be
// selected or modified. So:
//
//   CONTEXT layer  Google tiles. Beautiful, immersive, entirely
//                  non-interactive.
//   TWIN layer     DOITT footprints (real roof heights) joined to
//                  MapPLUTO on BBL, extruded in meters, invisible at
//                  rest but raycastable — the thing every operation
//                  actually touches. (vector-twin.js)
//
// The camera is cinematic, not free-floating: after a search it flies
// in over ~2.2 s with a cubic ease-out and rests at 150–250 m, pitched
// 60–70°, heading aligned to the street axis — close enough that
// Google serves sharp tiles and individual windows read. Assistant
// camera ops (street / opposite / overhead / orbit) run through the
// same controller. No raw coordinates appear anywhere.
//
// Frame convention (ReorientationPlugin): origin at the block center,
// Y up, X facing WEST, Z facing NORTH → x = −east·m, z = +north·m.

import { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { TilesRenderer } from "3d-tiles-renderer";
import {
  GoogleCloudAuthPlugin,
  GLTFExtensionsPlugin,
  TileCompressionPlugin,
  ReorientationPlugin,
} from "3d-tiles-renderer/plugins";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader";
import { useAppStore } from "../../state/app-store";
import {
  useOpsStore,
  setTwin,
  selectByBBL,
  clearSelection,
} from "../../state/ops-engine";
import { answerQuestionByTap } from "../../state/assistant";
import { loadTwin } from "../../utils/twin-data";
import VectorTwin from "./vector-twin";

const METERS_PER_DEG_LAT = 111320;

// Projector into the tiles frame: x = −east, z = +north (meters).
function makeTilesProjector(lat0, lng0) {
  const mPerDegLng =
    METERS_PER_DEG_LAT * Math.cos(lat0 * THREE.MathUtils.DEG2RAD);
  return (lng, lat) => ({
    x: -(lng - lng0) * mPerDegLng,
    z: (lat - lat0) * METERS_PER_DEG_LAT,
  });
}

// ── Google tiles: the context layer ───────────────────────────────

function GoogleTilesLayer({ apiKey, lat, lng, onStatus }) {
  const { camera, gl, scene } = useThree();
  const tilesRef = useRef(null);

  useEffect(() => {
    let tiles;
    let draco;
    try {
      tiles = new TilesRenderer();
      tiles.registerPlugin(
        new GoogleCloudAuthPlugin({ apiToken: apiKey, autoRefreshToken: true })
      );
      draco = new DRACOLoader();
      draco.setDecoderPath(
        "https://www.gstatic.com/draco/versioned/decoders/1.5.7/"
      );
      tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: draco }));
      tiles.registerPlugin(new TileCompressionPlugin());
      tiles.registerPlugin(
        new ReorientationPlugin({
          lat: lat * THREE.MathUtils.DEG2RAD,
          lon: lng * THREE.MathUtils.DEG2RAD,
        })
      );
      tiles.setCamera(camera);
      tiles.setResolutionFromRenderer(camera, gl);
      tiles.errorTarget = 12;
      scene.add(tiles.group);
      tilesRef.current = tiles;

      const onLoad = () => onStatus?.("ready");
      tiles.addEventListener("load-tile-set", onLoad);
      tiles.addEventListener("load-model", onLoad);
      const readyTimer = setTimeout(onLoad, 8000);
      tiles._readyTimer = readyTimer;
      onStatus?.("loading");
    } catch (err) {
      console.warn("Photoreal tiles failed to initialize", err);
      onStatus?.("error");
    }

    return () => {
      if (tiles) {
        clearTimeout(tiles._readyTimer);
        scene.remove(tiles.group);
        tiles.dispose();
      }
      draco?.dispose();
      tilesRef.current = null;
    };
  }, [apiKey, lat, lng, camera, gl, scene, onStatus]);

  useFrame(() => {
    const tiles = tilesRef.current;
    if (!tiles) return;
    camera.updateMatrixWorld();
    tiles.update();
  });

  return null;
}

// ── Picking: raycast the TWIN, never the tiles ────────────────────

function TwinPicker({ twinGroupRef }) {
  const { camera, gl } = useThree();
  const { question } = useOpsStore();
  const questionRef = useRef(question);
  questionRef.current = question;

  useEffect(() => {
    const el = gl.domElement;
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const onDown = (e) => {
      downX = e.clientX;
      downY = e.clientY;
    };

    const onUp = (e) => {
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
      const group = twinGroupRef.current;
      if (!group) return;
      const rect = el.getBoundingClientRect();
      pointer.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObject(group, true);
      const bbl = hits.find((h) => h.object.userData?.bbl)?.object.userData.bbl;
      if (!bbl) {
        clearSelection();
        return;
      }
      // Pointing at a lit candidate answers the pending question.
      const q = questionRef.current;
      if (q?.candidates?.some((c) => c.bbl === bbl)) {
        answerQuestionByTap(bbl);
      } else {
        selectByBBL(bbl);
      }
    };

    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointerup", onUp);
    return () => {
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointerup", onUp);
    };
  }, [gl, camera, twinGroupRef]);

  return null;
}

// ── Cinematic camera ──────────────────────────────────────────────
//
// One controller owns arrival and all assistant camera poses. Every
// move is a timed cubic ease-out — 2.2 s for the arrival, ~1.4 s for
// pose changes. Orbit runs until the user touches the view.

const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

function CinematicCamera({ twin, project }) {
  const { flyTo } = useAppStore();
  const { camera: cameraOp } = useOpsStore();
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls);
  const gl = useThree((s) => s.gl);

  const anim = useRef(null); // { t0, dur, fromPos, fromTgt, toPos, toTgt }
  const orbit = useRef(false);
  const lastFlyKey = useRef(0);
  const lastCamKey = useRef(0);

  // Bearing (deg cw from north) → unit direction in the tiles frame.
  const bearingDir = (deg) => {
    const r = (deg * Math.PI) / 180;
    return new THREE.Vector3(-Math.sin(r), 0, Math.cos(r));
  };

  const startMove = (toTgt, toPos, dur) => {
    if (!controls) return;
    orbit.current = false;
    anim.current = {
      t0: performance.now(),
      dur,
      fromPos: camera.position.clone(),
      fromTgt: controls.target.clone(),
      toPos,
      toTgt,
    };
  };

  // Compose a pose: target point + altitude + pitch + bearing.
  const poseFor = (kind, tgt) => {
    const streetAxis = twin?.streetAxisDeg ?? 30;
    const spec =
      kind === "street"
        ? { alt: 22, pitch: 20 }
        : kind === "overhead"
        ? { alt: 380, pitch: 76 }
        : { alt: 180, pitch: 65 }; // arrival default
    const horiz = spec.alt / Math.tan((spec.pitch * Math.PI) / 180);
    const dir = bearingDir(streetAxis);
    const pos = tgt
      .clone()
      .addScaledVector(dir, -horiz)
      .setY(spec.alt);
    return pos;
  };

  // Arrival: fly in over ~2.2 s, rest 150–250 m up, pitched 60–70°,
  // heading on the street axis, framed on about two block faces.
  useEffect(() => {
    if (!flyTo || flyTo.key === lastFlyKey.current || !controls) return;
    lastFlyKey.current = flyTo.key;
    const { x, z } = project(flyTo.lng, flyTo.lat);
    const tgt = new THREE.Vector3(x, 6, z);
    startMove(tgt, poseFor("arrival", tgt), 2200);
  }, [flyTo, controls, twin]);

  // Assistant camera ops.
  useEffect(() => {
    if (!cameraOp || cameraOp.key === lastCamKey.current || !controls) return;
    lastCamKey.current = cameraOp.key;

    let tgt = controls.target.clone();
    if (cameraOp.targetBBL && twin?.byBBL.has(cameraOp.targetBBL)) {
      const b = twin.byBBL.get(cameraOp.targetBBL);
      const { x, z } = project(b.centroid.lng, b.centroid.lat);
      tgt = new THREE.Vector3(x, Math.min(20, b.heightM * 0.4), z);
    }

    if (cameraOp.pose === "orbit") {
      orbit.current = true;
      anim.current = null;
      return;
    }
    if (cameraOp.pose === "opposite") {
      // Reflect the camera azimuth through the target — same block,
      // other sidewalk — keeping a street-ish altitude.
      const dx = camera.position.x - tgt.x;
      const dz = camera.position.z - tgt.z;
      const len = Math.max(Math.hypot(dx, dz), 1e-4);
      const dist = Math.max(90, Math.min(len, 260));
      const pos = new THREE.Vector3(
        tgt.x - (dx / len) * dist,
        Math.max(45, Math.min(camera.position.y, 140)),
        tgt.z - (dz / len) * dist
      );
      startMove(tgt, pos, 1400);
      return;
    }
    startMove(tgt, poseFor(cameraOp.pose, tgt), 1400);
  }, [cameraOp, controls, twin]);

  // A hand on the view always wins over the orbit.
  useEffect(() => {
    const el = gl.domElement;
    const stop = () => {
      orbit.current = false;
    };
    el.addEventListener("pointerdown", stop);
    el.addEventListener("wheel", stop, { passive: true });
    return () => {
      el.removeEventListener("pointerdown", stop);
      el.removeEventListener("wheel", stop);
    };
  }, [gl]);

  useFrame((_, delta) => {
    if (!controls) return;
    const a = anim.current;
    if (a) {
      const t = Math.min(1, (performance.now() - a.t0) / a.dur);
      const k = easeOutCubic(t);
      camera.position.lerpVectors(a.fromPos, a.toPos, k);
      controls.target.lerpVectors(a.fromTgt, a.toTgt, k);
      controls.update();
      if (t >= 1) anim.current = null;
      return;
    }
    if (orbit.current) {
      const tgt = controls.target;
      const dx = camera.position.x - tgt.x;
      const dz = camera.position.z - tgt.z;
      const ang = Math.atan2(dz, dx) + delta * 0.12;
      const r = Math.hypot(dx, dz);
      camera.position.set(
        tgt.x + Math.cos(ang) * r,
        camera.position.y,
        tgt.z + Math.sin(ang) * r
      );
      controls.update();
    }
  });

  return null;
}

// ── Root ──────────────────────────────────────────────────────────

function PhotorealView() {
  const [status, setStatus] = useState("loading");
  const { selectedCluster } = useAppStore();
  const twinGroupRef = useRef(null);
  const [twin, setTwinLocal] = useState(null);
  const apiKey = process.env.REACT_APP_GOOGLE_MAPS_KEY;

  const lat = selectedCluster?.centerLngLat?.[1] ?? 40.758;
  const lng = selectedCluster?.centerLngLat?.[0] ?? -73.985;

  // Load the vector twin for ~200 m around the searched address and
  // hand it to the ops engine — from here on, IT is the street.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setTwinLocal(null);
    loadTwin({ lat, lng, signal: controller.signal })
      .then((t) => {
        if (cancelled) return;
        setTwinLocal(t);
        setTwin(t);
        // Highlight the searched building itself: select the twin
        // building nearest the search point so it arrives already
        // outlined, with its leader-line caption naming it.
        const cosLat = Math.cos((lat * Math.PI) / 180);
        let best = null;
        let bestD = Infinity;
        for (const b of t.buildings) {
          const dx = (b.centroid.lng - lng) * cosLat;
          const dy = b.centroid.lat - lat;
          const d = (dx * dx + dy * dy) * METERS_PER_DEG_LAT ** 2;
          if (d < bestD) {
            bestD = d;
            best = b;
          }
        }
        // Within ~60 m counts as "the address you searched".
        if (best && bestD < 60 * 60) selectByBBL(best.bbl);
      })
      .catch((err) => {
        if (!cancelled) console.warn("twin unavailable", err);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [lat, lng]);

  const project = useMemo(() => makeTilesProjector(lat, lng), [lat, lng]);

  if (!apiKey) return null;

  return (
    <div className="photoreal-wrap">
      <Canvas
        camera={{ position: [420, 520, -640], fov: 45, near: 1, far: 100000 }}
        gl={{ antialias: true }}
        style={{ width: "100%", height: "100%" }}
      >
        <color attach="background" args={["#eef1f5"]} />
        <GoogleTilesLayer
          apiKey={apiKey}
          lat={lat}
          lng={lng}
          onStatus={setStatus}
        />
        <VectorTwin twin={twin} project={project} twinGroupRef={twinGroupRef} />
        <TwinPicker twinGroupRef={twinGroupRef} />
        <CinematicCamera twin={twin} project={project} />
        <OrbitControls
          makeDefault
          target={[0, 0, 0]}
          enableDamping
          dampingFactor={0.08}
          minDistance={40}
          maxDistance={5000}
          maxPolarAngle={Math.PI * 0.49}
        />
      </Canvas>

      {status !== "ready" && (
        <div className="photoreal-status">
          {status === "error"
            ? "Photorealistic tiles unavailable — check the API key, Map Tiles API and billing."
            : "Loading photorealistic tiles…"}
        </div>
      )}
      <div className="photoreal-attrib">Photorealistic 3D Tiles © Google</div>
    </div>
  );
}

export default PhotorealView;
