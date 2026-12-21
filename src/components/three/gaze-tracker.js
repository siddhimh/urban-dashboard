// Gaze + position tracker — standing context, never a trigger.
//
// Samples the head pose ~4 Hz: where the user is standing (model-local)
// and which building the view axis rests on. Everything goes into the
// evidence store, from which it is piped into every model turn — the
// system notices which lot the user keeps returning to and which side
// of the block they've ignored without them ever saying so.
//
// Mount INSIDE the recentered buildings group (same space as the
// hand-push controller) so worldToLocal makes head coordinates
// comparable with building coordinates in one call.

import { useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { buildEntryMeta } from "./hand-push";
import { HEIGHT_PER_FLOOR, MIN_HEIGHT } from "./footprint-building-layer";
import { recordGazeSample } from "../../state/evidence-store";

const SAMPLE_MS = 250;
const GAZE_COS = 0.992; // ≈ 7° half-angle cone

function GazeDwellTracker({ entries, project, enabled = true }) {
  const spaceRef = useRef(null);
  const lastSample = useRef(0);

  const meta = useMemo(
    () => (project ? buildEntryMeta(entries, project) : null),
    [entries, project]
  );

  const headWorld = useMemo(() => new THREE.Vector3(), []);
  const aheadWorld = useMemo(() => new THREE.Vector3(), []);
  const dirWorld = useMemo(() => new THREE.Vector3(), []);
  const toBldg = useMemo(() => new THREE.Vector3(), []);

  useFrame((state) => {
    if (!enabled || !meta || !spaceRef.current) return;
    const now = performance.now();
    if (now - lastSample.current < SAMPLE_MS) return;
    lastSample.current = now;

    const cam = state.camera;
    cam.getWorldPosition(headWorld);
    cam.getWorldDirection(dirWorld);
    aheadWorld.copy(headWorld).addScaledVector(dirWorld, 1);

    // Both endpoints through worldToLocal, then re-derive the local
    // direction — correct under the group chain's non-uniform scale.
    const headLocal = spaceRef.current.worldToLocal(headWorld.clone());
    const aheadLocal = spaceRef.current.worldToLocal(aheadWorld.clone());
    const dirLocal = aheadLocal.sub(headLocal).normalize();

    let bestId = null;
    let bestDot = GAZE_COS;
    let bestDist = Infinity;
    for (const m of meta.list) {
      const midY =
        Math.max(MIN_HEIGHT, m.origFloors * HEIGHT_PER_FLOOR) * 0.5;
      toBldg.set(m.cx - headLocal.x, midY - headLocal.y, m.cz - headLocal.z);
      const dist = toBldg.length();
      if (dist < 1e-3) continue;
      toBldg.divideScalar(dist);
      const dot = toBldg.dot(dirLocal);
      if (dot > bestDot || (dot === bestDot && dist < bestDist)) {
        bestDot = dot;
        bestDist = dist;
        bestId = m.id;
      }
    }

    recordGazeSample({
      id: bestId,
      head: [headLocal.x, headLocal.z],
      headY: headLocal.y,
    });
  });

  return <group ref={spaceRef} />;
}

export default GazeDwellTracker;
