// AR street-model pieces — the argument for the project, not a
// screenshot feature.
//
// In passthrough the searched street sits on the table as one placed
// model (~1.2 m across). There are NO camera controls: walking around
// it is the camera, and that constraint is the point. Current and
// proposed share one footprint — registration is the reason to be in
// AR at all — so the desktop's scrub becomes a physical WIPE PLANE the
// user pushes through the model with their hand: proposals materialize
// across the block as the plane sweeps over them.

import { useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import {
  useXRInputSourceState,
  useXRInputSourceEvent,
} from "@react-three/xr";
import {
  makeShapeFromRings,
  pickPrimaryRings,
  HEIGHT_PER_FLOOR,
  MIN_HEIGHT,
} from "./footprint-building-layer";

// ── Soft contact shadow ───────────────────────────────────────────
// A radial-gradient disc under the model grounds it on the real table
// the way physical models sit on their base — passthrough has no real
// shadow to lend it.

let shadowTexture = null;
function getShadowTexture() {
  if (shadowTexture) return shadowTexture;
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const g = ctx.createRadialGradient(
    size / 2,
    size / 2,
    size * 0.1,
    size / 2,
    size / 2,
    size * 0.5
  );
  g.addColorStop(0, "rgba(0,0,0,0.42)");
  g.addColorStop(0.65, "rgba(0,0,0,0.18)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  shadowTexture = new THREE.CanvasTexture(canvas);
  return shadowTexture;
}

export function SoftContactShadow({ radius = 1, y = -0.18 }) {
  const tex = useMemo(() => getShadowTexture(), []);
  return (
    <mesh
      position={[0, y, 0]}
      rotation={[-Math.PI / 2, 0, 0]}
      raycast={() => null}
      renderOrder={1}
    >
      <planeGeometry args={[radius * 2, radius * 2]} />
      <meshBasicMaterial
        map={tex}
        transparent
        depthWrite={false}
        opacity={0.9}
      />
    </mesh>
  );
}

// ── Wipe plane ────────────────────────────────────────────────────
// A vertical glass plane spanning the model. Grab it with the hand
// ray (or controller ray) and push it across the street; buildings
// left of the plane show the proposal, buildings right of it stay
// current. `onWipe(localX)` reports the plane's model-local X.

export function ARWipePlane({
  halfWidth = 1,
  depth = 1,
  height = 1.1,
  x = 0,
  onWipe,
}) {
  const groupRef = useRef(null);
  const dragging = useRef(false);
  const local = useMemo(() => new THREE.Vector3(), []);

  const moveTo = (worldPoint) => {
    const g = groupRef.current;
    if (!g?.parent || !worldPoint) return;
    local.copy(worldPoint);
    g.parent.worldToLocal(local);
    const nx = THREE.MathUtils.clamp(local.x, -halfWidth, halfWidth);
    g.position.x = nx;
    onWipe?.(nx);
  };

  return (
    <group ref={groupRef} position={[x, height / 2, 0]}>
      {/* Grabbable glass blade. */}
      <mesh
        onPointerDown={(e) => {
          dragging.current = true;
          e.target?.setPointerCapture?.(e.pointerId);
          e.stopPropagation();
        }}
        onPointerMove={(e) => {
          if (!dragging.current) return;
          moveTo(e.point);
          e.stopPropagation();
        }}
        onPointerUp={(e) => {
          dragging.current = false;
          e.target?.releasePointerCapture?.(e.pointerId);
          e.stopPropagation();
        }}
      >
        <boxGeometry args={[0.015, height, depth]} />
        <meshBasicMaterial
          color="#38bdf8"
          transparent
          opacity={0.22}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>
      {/* Edge glow + grip so it reads as a handle, not a glitch. */}
      <mesh position={[0, height / 2 + 0.015, 0]} raycast={() => null}>
        <boxGeometry args={[0.02, 0.03, depth]} />
        <meshBasicMaterial color="#7dd3fc" />
      </mesh>
    </group>
  );
}

// ── Two-hand pinch rotate ─────────────────────────────────────────
// While both hands pinch, the change in the inter-hand baseline's yaw
// spins the model like a physical turntable. Composes with the
// two-hand pinch scale — one gesture, scale + rotate together.

export function useXRTwoHandPinchRotate({ rotationRef, setRotation, enabled }) {
  const left = useXRInputSourceState("hand", "left");
  const right = useXRInputSourceState("hand", "right");

  const leftPinching = useRef(false);
  const rightPinching = useRef(false);
  const baseline = useRef(null);

  const tmpL = useMemo(() => new THREE.Vector3(), []);
  const tmpR = useMemo(() => new THREE.Vector3(), []);

  useXRInputSourceEvent(
    left?.inputSource,
    "selectstart",
    () => {
      leftPinching.current = true;
    },
    [left?.inputSource]
  );
  useXRInputSourceEvent(
    left?.inputSource,
    "selectend",
    () => {
      leftPinching.current = false;
      baseline.current = null;
    },
    [left?.inputSource]
  );
  useXRInputSourceEvent(
    right?.inputSource,
    "selectstart",
    () => {
      rightPinching.current = true;
    },
    [right?.inputSource]
  );
  useXRInputSourceEvent(
    right?.inputSource,
    "selectend",
    () => {
      rightPinching.current = false;
      baseline.current = null;
    },
    [right?.inputSource]
  );

  useFrame(() => {
    if (!enabled || !rotationRef?.current) return;
    if (!leftPinching.current || !rightPinching.current) return;
    const lo = left?.object;
    const ro = right?.object;
    if (!lo || !ro) return;
    lo.getWorldPosition(tmpL);
    ro.getWorldPosition(tmpR);
    const yaw = Math.atan2(tmpR.x - tmpL.x, tmpR.z - tmpL.z);
    if (baseline.current == null) {
      baseline.current = { yaw, rotY: rotationRef.current[1] };
      return;
    }
    const r = rotationRef.current;
    const nr = [r[0], baseline.current.rotY + (yaw - baseline.current.yaw), r[2]];
    if (Math.abs(nr[1] - r[1]) > 1e-4) {
      rotationRef.current = nr;
      setRotation(nr);
    }
  });
}

// ── Hover lift ────────────────────────────────────────────────────
// The hand ray's hover lifts the building slightly out of the block —
// the merged street mesh can't move one building, so we float a
// ghosted duplicate above its footprint. The tooltip labels it; a
// pinch selects it (existing pipeline).

export function HoverLift({ entry, project, footprintScale = 5 }) {
  const geom = useMemo(() => {
    if (!entry || !project) return null;
    const rings = pickPrimaryRings(entry.geometry);
    if (!rings) return null;
    const shape = makeShapeFromRings(rings, project, footprintScale);
    if (!shape) return null;
    const floors = Math.max(1, +entry.record?.numfloors || 1);
    const h = Math.max(MIN_HEIGHT, floors * HEIGHT_PER_FLOOR);
    return new THREE.ExtrudeGeometry(shape, {
      depth: h,
      bevelEnabled: false,
    }).rotateX(-Math.PI / 2);
  }, [entry, project, footprintScale]);

  const ref = useRef(null);
  useFrame(({ clock }) => {
    const g = ref.current;
    if (!g) return;
    // Ease up to the lifted pose with a gentle hover bob.
    const target = 0.055 + Math.sin(clock.elapsedTime * 2.4) * 0.006;
    g.position.y += (target - g.position.y) * 0.18;
  });

  if (!geom) return null;
  return (
    <group ref={ref} position={[0, 0, 0]} raycast={() => null}>
      <mesh geometry={geom} renderOrder={6}>
        <meshBasicMaterial
          color="#e0f2fe"
          transparent
          opacity={0.5}
          depthWrite={false}
        />
      </mesh>
      <lineSegments renderOrder={7}>
        <edgesGeometry args={[geom, 25]} />
        <lineBasicMaterial
          color="#38bdf8"
          transparent
          opacity={0.95}
          depthWrite={false}
        />
      </lineSegments>
    </group>
  );
}
