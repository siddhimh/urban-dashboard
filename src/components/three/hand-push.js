// Hand-push manipulation — the physical half of the core loop.
//
// The user reaches into the tabletop model with an open hand, touches a
// roof, and pushes down (or pulls up). The geometry follows the palm
// instantly, storey by storey; the AI's interpretation arrives AFTER,
// as a separate beat, from the intent engine. Nothing here waits on a
// model — latency discipline is the whole point.
//
// Every touch is simultaneously written into the evidence store as a
// gesture record: which building, its PLUTO attributes, start and end
// floors, order, timing, reversals, and where the user was standing.
// The edit is the least interesting output of this file.
//
// Mount INSIDE the recentered buildings group so local coordinates are
// projector coordinates (1 floor = HEIGHT_PER_FLOOR local units) — the
// group chain (AR anchor transform, model scale, recenter) is inverted
// by worldToLocal in one call.

import { useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useXRInputSourceEvent, useXRInputSourceState } from "@react-three/xr";
import { HEIGHT_PER_FLOOR, MIN_HEIGHT } from "./footprint-building-layer";
import {
  setProposedFloors,
  clearProposal,
  getProposal,
} from "./scenario-store";
import {
  beginTouch,
  updateTouch,
  endTouch,
} from "../../state/evidence-store";

// Contact tolerances in local (projector) units. 0.12 ≈ two storeys —
// generous enough that a real hand finds the roof, tight enough that a
// hand sweeping past mid-tower doesn't grab it.
const CONTACT_MARGIN = 0.12;
const RELEASE_ABOVE = 0.4; // palm this far above the roof lets go
const HOLD_SLACK = 1.9; // × footprint radius the palm may wander while engaged
const MAX_EXTRA_FLOORS = 40;

// Shared per-entry metadata for hand contact + gaze tests. The radius
// matches the visual footprint (the FOOTPRINT_SCALE-inflated polygon),
// same formula as the layer's halo anchor.
export function buildEntryMeta(entries, project) {
  const list = [];
  const byId = new Map();
  for (const e of entries) {
    const lng = +e.record.longitude;
    const lat = +e.record.latitude;
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    const { x, z } = project(lng, lat);
    const origFloors = Math.max(1, Math.round(+e.record.numfloors || 1));
    const meta = {
      id: e.id,
      record: e.record,
      cx: x,
      cz: z,
      r: Math.max(
        0.18,
        Math.min(0.6, Math.sqrt(+e.record.bldgarea || 2000) / 320) * 5
      ),
      origFloors,
    };
    list.push(meta);
    byId.set(e.id, meta);
  }
  return { list, byId };
}

function currentFloors(meta) {
  return getProposal(meta.id)?.proposedFloors ?? meta.origFloors;
}

function topOf(meta) {
  return Math.max(MIN_HEIGHT, currentFloors(meta) * HEIGHT_PER_FLOOR);
}

// Palm position in world space. Prefer the middle-finger metacarpal
// joint (≈ palm centre); fall back to the hand-tracking origin (wrist)
// when the runtime doesn't expose joint poses. Joint poses come back in
// the XR reference space, which coincides with world space here — the
// tabletop scene never transforms the XR origin (locomotion only runs
// in human scale, where pushing is disabled).
function getPalmWorld(handState, frame, refSpace, out) {
  const source = handState?.inputSource;
  if (frame?.getJointPose && refSpace && source?.hand?.get) {
    try {
      const joint = source.hand.get("middle-finger-metacarpal");
      const pose = joint ? frame.getJointPose(joint, refSpace) : null;
      if (pose) {
        const p = pose.transform.position;
        out.set(p.x, p.y, p.z);
        return true;
      }
    } catch {
      // Some runtimes throw on unsupported joints — fall through.
    }
  }
  if (handState?.object) {
    handState.object.getWorldPosition(out);
    return true;
  }
  return false;
}

function useHandTrack(side, spaceRef, metaRef, enabledRef, setEngagedMeta) {
  const hand = useXRInputSourceState("hand", side);
  const track = useRef({
    engaged: null, // entry meta while pushing
    pinching: false,
    palm: new THREE.Vector3(),
    hadPalm: false,
  });

  // Pinch is the SELECT gesture (ray + cursor); a pinching hand never
  // pushes. Releasing mid-push also ends the touch cleanly.
  useXRInputSourceEvent(
    hand?.inputSource,
    "selectstart",
    () => {
      track.current.pinching = true;
      if (track.current.engaged) {
        endTouch(side);
        track.current.engaged = null;
        setEngagedMeta(null);
      }
    },
    [hand?.inputSource]
  );
  useXRInputSourceEvent(
    hand?.inputSource,
    "selectend",
    () => {
      track.current.pinching = false;
    },
    [hand?.inputSource]
  );

  useFrame((state) => {
    const t = track.current;
    const space = spaceRef.current;
    const metas = metaRef.current;
    if (!enabledRef.current || !space || !metas) {
      if (t.engaged) {
        endTouch(side);
        t.engaged = null;
        setEngagedMeta(null);
      }
      return;
    }

    const frame = state.gl.xr?.getFrame?.();
    const refSpace = state.gl.xr?.getReferenceSpace?.();
    const havePalm = !t.pinching && getPalmWorld(hand, frame, refSpace, t.palm);
    if (!havePalm) {
      if (t.engaged) {
        endTouch(side);
        t.engaged = null;
        setEngagedMeta(null);
      }
      t.hadPalm = false;
      return;
    }

    // World → local. Light smoothing tames hand-tracking jitter without
    // adding perceptible lag (one Euro would be nicer; this is enough
    // at storey granularity).
    const local = space.worldToLocal(t.palm);
    const px = local.x;
    const py = local.y;
    const pz = local.z;

    if (t.engaged) {
      const m = t.engaged;
      const dx = px - m.cx;
      const dz = pz - m.cz;
      const out =
        dx * dx + dz * dz > (m.r * HOLD_SLACK) ** 2 ||
        py > topOf(m) + RELEASE_ABOVE ||
        py < -0.1;
      if (out) {
        endTouch(side);
        t.engaged = null;
        setEngagedMeta(null);
        return;
      }
      // Height follows the palm, snapped to storeys. Push down, pull up.
      const floors = THREE.MathUtils.clamp(
        Math.round(py / HEIGHT_PER_FLOOR),
        1,
        m.origFloors + MAX_EXTRA_FLOORS
      );
      if (floors !== currentFloors(m)) {
        if (floors === m.origFloors) clearProposal(m.id);
        else setProposedFloors(m.id, floors);
        updateTouch(side, floors);
      }
      return;
    }

    // Not engaged: does the palm land on a roof? Contact means the palm
    // is at roof height (± CONTACT_MARGIN) inside the footprint — a
    // hand sweeping through mid-tower doesn't count.
    let best = null;
    let bestD2 = Infinity;
    for (const m of metas.list) {
      const dx = px - m.cx;
      const dz = pz - m.cz;
      const d2 = dx * dx + dz * dz;
      if (d2 > m.r * m.r || d2 >= bestD2) continue;
      const top = topOf(m);
      if (Math.abs(py - top) > CONTACT_MARGIN) continue;
      best = m;
      bestD2 = d2;
    }
    if (best) {
      t.engaged = best;
      setEngagedMeta(best);
      const cam = state.camera.position.clone();
      const headLocal = space.worldToLocal(cam);
      beginTouch(side, {
        id: best.id,
        record: best.record,
        startFloors: currentFloors(best),
        headAt: [headLocal.x, headLocal.z],
      });
    }
  });

  return hand;
}

function HandPushController({ entries, project, enabled = false }) {
  const spaceRef = useRef(null);

  const meta = useMemo(
    () => (project ? buildEntryMeta(entries, project) : null),
    [entries, project]
  );
  const metaRef = useRef(meta);
  metaRef.current = meta;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  // React state only for the affordance ring — engagement itself lives
  // in refs so per-frame work never re-renders the tree.
  const engagedRef = useRef({ left: null, right: null });
  const ringRef = useRef(null);

  const setEngaged = (side) => (m) => {
    engagedRef.current[side] = m;
  };

  useHandTrack("left", spaceRef, metaRef, enabledRef, setEngaged("left"));
  useHandTrack("right", spaceRef, metaRef, enabledRef, setEngaged("right"));

  // Move the ring imperatively — cheaper than re-rendering per contact.
  useFrame(() => {
    const g = ringRef.current;
    if (!g) return;
    const m = engagedRef.current.right ?? engagedRef.current.left;
    if (!m) {
      g.visible = false;
      return;
    }
    g.visible = true;
    g.position.set(m.cx, 0.004, m.cz);
    const s = m.r / 0.3;
    g.scale.set(s, s, s);
  });

  return (
    <group ref={spaceRef}>
      <mesh
        ref={ringRef}
        visible={false}
        rotation={[-Math.PI / 2, 0, 0]}
        raycast={() => null}
      >
        <ringGeometry args={[0.26, 0.34, 48]} />
        <meshBasicMaterial
          color="#14b8a6"
          transparent
          opacity={0.7}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
    </group>
  );
}

export default HandPushController;
