// Human-Scale Inspection Mode -- the PDF's signature feature.
//
// When the user selects an area on the tabletop and presses
// "Enter Scale", we don't unmount the Canvas; we mount this subtree
// instead of the tabletop building groups. It computes a NEW
// projector from the selected cluster's lng/lat bbox at a much
// smaller worldSize so that buildings end up at meter scale, then
// re-extrudes those buildings at ~3 m/floor and drops the viewer
// inside the bbox with PointerLock walk controls.
//
// One Canvas + one XR session means transitions stay smooth and we
// don't have to re-enter AR / re-place / re-load footprints.

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { useFrame, useThree } from "@react-three/fiber";
import { PointerLockControls, Text } from "@react-three/drei";
import { createMeterProjection } from "../../utils/projection";
import {
  makeShapeFromRings,
  pickPrimaryRings,
} from "./footprint-building-layer";
import { resolveBuildingColor } from "../../utils/spatial-colors";
import ScenarioGhostLayer from "./scenario-ghost-layer";
import StreetMapGround from "./street-map-ground";
import StreetLabels from "./street-labels";
import StreetMinimap from "./street-minimap";
import { getBuildingTexture } from "./building-texture";

// Cluster-local world size, in meters. ~120 m wide gives us a "block"
// view rather than a postcard view; the viewer at 1.7 m feels small
// relative to a 50-story tower (~150 m).
const HUMAN_WORLD_SIZE = 120;

// Realistic floor heights: 3 m per floor. Combined with HUMAN_WORLD_SIZE,
// a 12-story building reads as 36 m tall, the viewer is at 1.7 m, and
// the enclosure / scale ratio matches reality.
const HUMAN_HEIGHT_PER_FLOOR = 3;
const HUMAN_MIN_HEIGHT = 6;
const HUMAN_EYE = 1.7;

// Use a 1:1 polygon footprint (no inflation), so block widths match
// reality. The tabletop layer inflates by ~5x because at platform
// scale each polygon is sub-mm; here at meter scale they're already
// large enough.
const HUMAN_FOOTPRINT_SCALE = 1;

function hashId(id) {
  const str = String(id);
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = (h * 16777619) >>> 0;
  }
  return (h >>> 0) / 4294967295;
}

function clusterExtent(cluster) {
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const r of cluster.records) {
    const lng = +r.longitude;
    const lat = +r.latitude;
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  if (!Number.isFinite(minLng)) {
    // Fallback: tiny extent around the cluster center.
    const [lng, lat] = cluster.centerLngLat;
    minLng = lng - 0.001;
    maxLng = lng + 0.001;
    minLat = lat - 0.001;
    maxLat = lat + 0.001;
  }
  return {
    minLng,
    maxLng,
    minLat,
    maxLat,
    centerLng: (minLng + maxLng) / 2,
    centerLat: (minLat + maxLat) / 2,
  };
}

// One-time camera + control rig setup whenever the user enters human
// scale. Puts the camera at eye height in the middle of the cluster,
// looking toward the tallest nearby tower if possible.
function HumanCameraRig({ enabled, lookTarget }) {
  const { camera } = useThree();
  const initialized = useRef(false);
  useEffect(() => {
    if (!enabled) {
      initialized.current = false;
      return;
    }
    if (initialized.current) return;
    initialized.current = true;
    camera.position.set(0, HUMAN_EYE, 0);
    camera.fov = 70;
    camera.near = 0.1;
    camera.far = 600;
    camera.updateProjectionMatrix();
    if (lookTarget) {
      const t = new THREE.Vector3(lookTarget[0], HUMAN_EYE, lookTarget[2]);
      camera.lookAt(t);
    }
  }, [enabled, camera, lookTarget]);
  return null;
}

// Simple WASD / arrow-key movement. Composes with PointerLockControls
// (or any other camera control rig) by translating the camera in its
// local horizontal plane.
function WalkControls({ enabled, speed = 4 }) {
  const { camera } = useThree();
  const keys = useRef({});

  useEffect(() => {
    if (!enabled) return;
    const down = (e) => {
      keys.current[e.code] = true;
    };
    const up = (e) => {
      keys.current[e.code] = false;
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      keys.current = {};
    };
  }, [enabled]);

  const fwd = useRef(new THREE.Vector3());
  const right = useRef(new THREE.Vector3());

  useFrame((state, dt) => {
    if (!enabled) return;
    const k = keys.current;
    const moveZ =
      (k.KeyS || k.ArrowDown ? 1 : 0) - (k.KeyW || k.ArrowUp ? 1 : 0);
    const moveX =
      (k.KeyD || k.ArrowRight ? 1 : 0) - (k.KeyA || k.ArrowLeft ? 1 : 0);
    if (moveZ === 0 && moveX === 0) return;

    camera.getWorldDirection(fwd.current);
    fwd.current.y = 0;
    fwd.current.normalize();
    right.current.crossVectors(fwd.current, camera.up).normalize();

    const step = speed * Math.min(dt, 0.05);
    camera.position.addScaledVector(fwd.current, -moveZ * step);
    camera.position.addScaledVector(right.current, moveX * step);
    camera.position.y = HUMAN_EYE;
  });

  return null;
}

// A gradient sky dome sized to sit INSIDE the headset's far clip plane
// (drei <Sky> defaults to radius 450000, which gets culled in XR, so the
// passthrough never gets hidden). Opaque + BackSide so it surrounds the
// user and reads as a real sky, turning the AR session into a VR-like
// street. fog disabled so the gradient stays clean.
function SkyDome({ radius = 480 }) {
  const ref = useRef();
  // Follow the viewer (full position) so the sky is always centred on the
  // head -- walk as far as you like and you never reach its edge. The dome
  // lives under the locomotion group, so convert the world head position
  // into the parent's (translation-only) frame.
  useFrame((state) => {
    const obj = ref.current;
    if (!obj) return;
    obj.position.copy(state.camera.position);
    if (obj.parent) obj.parent.worldToLocal(obj.position);
  });
  const geom = useMemo(() => {
    const g = new THREE.SphereGeometry(radius, 32, 16);
    const pos = g.attributes.position;
    const top = new THREE.Color("#4f8fd0");
    // A clear blue horizon (not the old near-white #d6e4f0), so the far
    // end of a street doesn't fade into a white "haze" band.
    const horizon = new THREE.Color("#6fa1cf");
    const c = new THREE.Color();
    const colors = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const t = THREE.MathUtils.clamp((pos.getY(i) / radius + 1) / 2, 0, 1);
      c.copy(horizon).lerp(top, t);
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    g.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    return g;
  }, [radius]);

  return (
    <mesh ref={ref} geometry={geom} raycast={() => null} renderOrder={-1}>
      <meshBasicMaterial vertexColors side={THREE.BackSide} fog={false} />
    </mesh>
  );
}

// Opaque asphalt floor that follows the viewer horizontally (kept at world
// y=0) so there's never a visible ground edge to walk off -- the other
// half of a sealed VR enclosure. The fixed grid + street map still slide
// underfoot, preserving the sense of motion.
function VRGround({ size }) {
  const ref = useRef();
  useFrame((state) => {
    const obj = ref.current;
    if (!obj) return;
    const cam = state.camera;
    obj.position.set(cam.position.x, 0, cam.position.z);
    if (obj.parent) obj.parent.worldToLocal(obj.position);
  });
  return (
    <mesh ref={ref} rotation={[-Math.PI / 2, 0, 0]} raycast={() => null}>
      <planeGeometry args={[size * 2, size * 2]} />
      {/* Medium concrete/asphalt grey so the street surface reads as real
          pavement, not a dark void. */}
      <meshStandardMaterial color="#565b63" roughness={0.95} />
    </mesh>
  );
}

// Sets a gradient sky as scene.environment so the reflective building
// glass has something bright to mirror (without an env map, metallic
// materials render black). Built once via PMREM from a canvas gradient.
function SkyEnvironment() {
  const { scene, gl } = useThree();
  useEffect(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 256;
    const ctx = canvas.getContext("2d");
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    // Keep the WHOLE gradient bright -- the old near-black bottom (#5b6571)
    // was what grazing-angle reflections on distant buildings landed on,
    // turning them into black silhouettes. A light floor band keeps every
    // mirror facade reflecting something bright, near or far.
    grad.addColorStop(0, "#aecbe8");
    grad.addColorStop(0.45, "#e8f1fa");
    grad.addColorStop(0.55, "#d4dfe9");
    grad.addColorStop(1, "#c2cedb");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 256);

    const tex = new THREE.CanvasTexture(canvas);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;

    const pmrem = new THREE.PMREMGenerator(gl);
    pmrem.compileEquirectangularShader();
    const rt = pmrem.fromEquirectangular(tex);
    const prev = scene.environment;
    scene.environment = rt.texture;

    return () => {
      scene.environment = prev;
      rt.dispose();
      tex.dispose();
      pmrem.dispose();
    };
  }, [scene, gl]);
  return null;
}

function HumanScaleMode({
  cluster,
  layerMode = "neutral",
  normalizer = null,
  footprintEntries = [],
  onHoverBuilding,
  onSelectBuilding,
  hoveredId,
  selectedId,
  enabled,
  inXR,
  groupRef,
  onLayout,
}) {
  // Project everything in the cluster at TRUE 1:1 meter scale relative to
  // the cluster centroid. This keeps footprint width and building height
  // in correct proportion (the fixed-worldSize projection squashed widths
  // while heights stayed in meters -> thin "pillars"). Now a 45 m tower
  // reads tall next to the 1.7 m viewer and footprints line up with the
  // real streets they sit on.
  const extent = useMemo(
    () => (cluster ? clusterExtent(cluster) : null),
    [cluster]
  );
  const project = useMemo(
    () => (extent ? createMeterProjection(extent) : null),
    [extent]
  );

  // Report the block's real size so the scene can drop the user at the
  // edge (in open space) instead of dead-centre inside the buildings,
  // which buried the controller ray and made nothing clickable.
  useEffect(() => {
    if (project) {
      onLayout?.({ depthM: project.metersDepth, widthM: project.metersWidth });
    }
  }, [project, onLayout]);

  // Real extent of the block, in meters, for sizing the ground + grid.
  const groundSize = useMemo(() => {
    const w = project?.metersWidth ?? HUMAN_WORLD_SIZE;
    const d = project?.metersDepth ?? HUMAN_WORLD_SIZE;
    // Generous margin so the ground reads as "the neighborhood", with a
    // floor so a tiny cluster still gets a sensible plane.
    return Math.max(120, Math.max(w, d) * 2.2);
  }, [project]);

  // Filter footprint entries down to the cluster, then re-extrude in
  // human-scale meters with per-vertex coloring. Falls back to
  // bbox boxes for cluster records that don't have a resolved
  // footprint yet.
  const built = useMemo(() => {
    if (!cluster || !project) return null;
    const idSet = new Set(cluster.ids);
    const entries = footprintEntries.filter((e) => idSet.has(e.id));

    const tmpColor = new THREE.Color();
    const geoms = [];
    const idByEntryIndex = [];
    const recordByEntryIndex = [];
    const heightByEntryIndex = [];
    const anchorByEntryIndex = [];

    for (const entry of entries) {
      const rings = pickPrimaryRings(entry.geometry);
      if (!rings) continue;
      const shape = makeShapeFromRings(
        rings,
        project,
        HUMAN_FOOTPRINT_SCALE
      );
      if (!shape) continue;

      const floors = Math.max(1, +entry.record.numfloors || 1);
      const height = Math.max(HUMAN_MIN_HEIGHT, floors * HUMAN_HEIGHT_PER_FLOOR);

      const { x: ax, z: az } = project(
        +entry.record.longitude,
        +entry.record.latitude
      );

      const geom = new THREE.ExtrudeGeometry(shape, {
        depth: height,
        bevelEnabled: false,
      }).rotateX(-Math.PI / 2);

      const count = geom.attributes.position.count;
      const ids = new Float32Array(count);
      ids.fill(idByEntryIndex.length);
      geom.setAttribute("bblId", new THREE.Float32BufferAttribute(ids, 1));

      // Bake the per-vertex color in NOW (synchronous) rather than via a
      // deferred effect -- that effect was leaving the merged mesh's
      // color attribute at zero, rendering every building pure black.
      resolveBuildingColor(entry.record, entry.id, null, null, hashId, tmpColor, {
        layerMode,
        normalizer,
        inCluster: false,
      });
      const colors = new Float32Array(count * 3);
      const posAttr = geom.attributes.position;
      for (let v = 0; v < count; v++) {
        const yy = posAttr.getY(v);
        const t = THREE.MathUtils.clamp(yy / Math.max(height, 1e-6), 0, 1);
        const lift = 0.72 + 0.4 * t;
        colors[v * 3] = tmpColor.r * lift;
        colors[v * 3 + 1] = tmpColor.g * lift;
        colors[v * 3 + 2] = tmpColor.b * lift;
      }
      geom.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));

      geoms.push(geom);
      idByEntryIndex.push(entry.id);
      recordByEntryIndex.push(entry.record);
      heightByEntryIndex.push(height);
      anchorByEntryIndex.push({
        id: entry.id,
        record: entry.record,
        pos: [ax, height, az],
        base: [ax, 0, az],
        height,
        floors,
      });
    }

    // Cluster records that don't have footprints get simple boxes
    // sized from bldgarea. This keeps the human-scale view dense
    // even before footprint streaming finishes.
    const haveFootprint = new Set(idByEntryIndex);
    const boxBuilds = [];
    for (const rec of cluster.records) {
      const id = rec.bbl || rec.bin || rec.id;
      if (!id || haveFootprint.has(id)) continue;
      const { x, z } = project(+rec.longitude, +rec.latitude);
      const floors = Math.max(1, +rec.numfloors || 1);
      const height = Math.max(HUMAN_MIN_HEIGHT, floors * HUMAN_HEIGHT_PER_FLOOR);
      const footprintSize = THREE.MathUtils.clamp(
        Math.sqrt(+rec.bldgarea || 1500) / 4,
        6,
        40
      );
      boxBuilds.push({
        id,
        record: rec,
        x,
        z,
        height,
        footprintSize,
        floors,
      });
    }

    if (!geoms.length && !boxBuilds.length) {
      return { boxes: [] };
    }

    let merged = null;
    let ranges = null;
    if (geoms.length) {
      merged = mergeGeometries(geoms, false);
      if (merged) {
        merged.computeVertexNormals();
        merged.computeBoundingSphere();
        ranges = new Array(geoms.length);
        let cursor = 0;
        for (let i = 0; i < geoms.length; i++) {
          const c = geoms[i].attributes.position.count;
          ranges[i] = { start: cursor, end: cursor + c };
          cursor += c;
        }
      }
      geoms.forEach((g) => g.dispose());
    }

    return {
      merged,
      ranges,
      idByEntryIndex,
      recordByEntryIndex,
      heightByEntryIndex,
      anchorByEntryIndex,
      boxes: boxBuilds,
    };
    // layerMode / normalizer included so colors re-bake on a layer swap.
  }, [cluster, project, footprintEntries, layerMode, normalizer]);

  // Color the footprint-less box fallbacks the same way as the real
  // buildings (borough / metric color) instead of flat gray, so the
  // block doesn't look half-finished.
  // Shared facade texture so every building reads as a building and they
  // all match. Repeat is in metres (extrude UVs are in metres) -> ~4 m
  // per window tile.
  // Two FRESH textures (no clone): merged extrude UVs are in metres, box
  // UVs are 0..1, so they need different repeats.
  const facadeTex = useMemo(() => {
    const t = getBuildingTexture();
    t.repeat.set(0.25, 0.25);
    return t;
  }, []);
  const facadeTexBox = useMemo(() => {
    const t = getBuildingTexture();
    t.repeat.set(2, 3);
    return t;
  }, []);

  // Find a look-target: the tallest building in the cluster.
  const lookTarget = useMemo(() => {
    if (!built) return null;
    let best = null;
    let bestH = 0;
    if (built.anchorByEntryIndex) {
      for (const a of built.anchorByEntryIndex) {
        if (a.height > bestH) {
          bestH = a.height;
          best = a.pos;
        }
      }
    }
    if (built.boxes) {
      for (const b of built.boxes) {
        if (b.height > bestH) {
          bestH = b.height;
          best = [b.x, b.height, b.z];
        }
      }
    }
    return best;
  }, [built]);

  // Raycast helper: faceIndex -> entry index via bblId attribute.
  const resolveAnchor = (event) => {
    if (!built?.merged) return null;
    const face = event.face;
    if (!face) return null;
    const attr = built.merged.getAttribute("bblId");
    if (!attr) return null;
    const idx = attr.getX(face.a);
    return built.anchorByEntryIndex?.[idx] ?? null;
  };

  const handlePointerMove = (event) => {
    event.stopPropagation();
    const anchor = resolveAnchor(event);
    if (anchor) onHoverBuilding?.(anchor);
  };

  const handlePointerOut = () => onHoverBuilding?.(null);

  const handleSelect = (event) => {
    event.stopPropagation();
    const anchor = resolveAnchor(event);
    if (anchor) onSelectBuilding?.(anchor);
  };

  if (!enabled || !cluster) return null;

  return (
    <group>
      {/* Full virtual environment. In human scale we now render an opaque
          sky dome + ground that hide the AR passthrough, so it reads as a
          VR street you're standing in (not a flat overlay on your room).
          drei <Sky> is a huge opaque sphere, so it occludes passthrough. */}
      <color attach="background" args={["#aacbe6"]} />
      <SkyDome radius={480} />
      <SkyEnvironment />

      {/* Sky-lit lighting: high ambient so no face (near or far) reads
          dark, plus a sun for shading/form. */}
      <ambientLight intensity={1.05} />
      <hemisphereLight args={["#dcebf8", "#566069", 1.0]} />
      {/* No castShadow anywhere -- buildings are unlit so they neither
          cast nor receive shadows; this light only gives the ground form. */}
      <directionalLight position={[120, 90, 90]} intensity={1.5} />

      {/* Opaque ground (asphalt) that follows you, so the VR enclosure has
          no walk-off edge. In VR there's no real floor to show. */}
      <VRGround size={groundSize} />

      {/* Real street basemap (DARK style), georeferenced to the block so
          footprints land on their actual streets and the road names show
          in light text. Sits just above the fallback ground plane. */}
      <StreetMapGround extent={extent} project={project} />

      {/* Floating, readable street-name labels over the roads (OSM).
          Big + high so they're legible across a full-scale block. */}
      <StreetLabels
        extent={extent}
        project={project}
        fontSize={3}
        labelHeight={3}
        labelSpacing={55}
        maxLabels={120}
      />

      {/* Overhead street map, head-locked to the right side of the view. */}
      <StreetMinimap
        extent={extent}
        project={project}
        groupRef={groupRef}
        size={0.5}
        rangeM={160}
      />

      {built?.merged && (
        <mesh
          geometry={built.merged}
          onPointerMove={handlePointerMove}
          onPointerOut={handlePointerOut}
          onPointerDown={handleSelect}
        >
          {/* UNLIT facade: every building shows the SAME window texture
              identically from every position, height and angle. Because it
              ignores lighting, it can never go dark/black and never picks
              up a shadow. DoubleSide covers the inverted-normal walls. */}
          <meshBasicMaterial
            map={facadeTex}
            color="#ffffff"
            toneMapped={false}
            side={THREE.DoubleSide}
          />
        </mesh>
      )}

      {built?.boxes?.map((b, i) => (
        <mesh
          key={b.id}
          position={[b.x, b.height / 2, b.z]}
          onPointerDown={(e) => {
            e.stopPropagation();
            onSelectBuilding?.({
              id: b.id,
              record: b.record,
              pos: [b.x, b.height, b.z],
              base: [b.x, 0, b.z],
              height: b.height,
              floors: b.floors,
            });
          }}
          onPointerMove={(e) => {
            e.stopPropagation();
            onHoverBuilding?.({
              id: b.id,
              record: b.record,
              pos: [b.x, b.height, b.z],
              base: [b.x, 0, b.z],
              height: b.height,
              floors: b.floors,
            });
          }}
          onPointerOut={() => onHoverBuilding?.(null)}
        >
          <boxGeometry args={[b.footprintSize, b.height, b.footprintSize]} />
          <meshBasicMaterial
            map={facadeTexBox}
            color="#ffffff"
            toneMapped={false}
            side={THREE.DoubleSide}
          />
        </mesh>
      ))}

      <HumanCameraRig enabled={enabled && !inXR} lookTarget={lookTarget} />
      {enabled && !inXR && <WalkControls enabled />}
      {enabled && !inXR && <PointerLockControls makeDefault />}

      {/* Scenario ghosting at meter scale. The store keys match the
          tabletop view so adjustments persist across "Enter Scale" /
          "Return to Tabletop" toggles. */}
      <ScenarioGhostLayer
        project={project}
        entries={footprintEntries.filter((e) => cluster.ids.includes(e.id))}
        heightPerFloor={HUMAN_HEIGHT_PER_FLOOR}
        minHeight={HUMAN_MIN_HEIGHT}
        footprintScale={HUMAN_FOOTPRINT_SCALE}
        labelScale={1.2}
      />

      {/* "You are here" floor disc + helper label. */}
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, 0.02, 0]}
        raycast={() => null}
      >
        <ringGeometry args={[0.45, 0.5, 48]} />
        <meshBasicMaterial color="#9af7c0" transparent opacity={0.75} />
      </mesh>
      <Text
        position={[0, 2.4, -2]}
        fontSize={0.25}
        color="#dff8ff"
        anchorX="center"
        anchorY="middle"
        outlineColor="#0a1d18"
        outlineWidth={0.015}
      >
        {`Inside cluster · ${cluster.summary.count} buildings`}
      </Text>

      {/* In-scene selected anchor + hover ring (visible above ground
          even when the user looks down). */}
      {hoveredId != null && hoveredId !== selectedId && (
        <SelectionAnchorRing
          built={built}
          targetId={hoveredId}
          color="#ff4f8b"
        />
      )}
      {selectedId != null && (
        <SelectionAnchorRing
          built={built}
          targetId={selectedId}
          color="#39d5ff"
        />
      )}
    </group>
  );
}

function SelectionAnchorRing({ built, targetId, color }) {
  if (!built) return null;
  let pos = null;
  let radius = 4;
  if (built.anchorByEntryIndex) {
    const a = built.anchorByEntryIndex.find((x) => x.id === targetId);
    if (a) {
      pos = a.pos;
      radius = 6;
    }
  }
  if (!pos && built.boxes) {
    const b = built.boxes.find((x) => x.id === targetId);
    if (b) {
      pos = [b.x, b.height, b.z];
      radius = Math.max(4, b.footprintSize * 0.7);
    }
  }
  if (!pos) return null;
  return (
    <mesh
      position={[pos[0], 0.05, pos[2]]}
      rotation={[-Math.PI / 2, 0, 0]}
      raycast={() => null}
    >
      <ringGeometry args={[radius * 0.85, radius, 48]} />
      <meshBasicMaterial color={color} transparent opacity={0.75} />
    </mesh>
  );
}

export {
  HUMAN_EYE,
  HUMAN_HEIGHT_PER_FLOOR,
  HUMAN_MIN_HEIGHT,
  HUMAN_WORLD_SIZE,
};
export default HumanScaleMode;
