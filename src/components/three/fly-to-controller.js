// Camera fly-to for search results + agent `fly_to` commands.
//
// Subscribes to the app store's `flyTo` request ({x, z, distance, key})
// and lerps the desktop camera + OrbitControls target toward it, in the
// style of camera-rig.js: animation is (re)triggered by `key`, and the
// moment it settles OrbitControls own the camera again — the user can
// always grab the view back mid-flight by dragging.
//
// Mounted only in desktop tabletop mode. In XR the camera is the
// headset pose and must never be driven programmatically; in human
// scale PointerLockControls own the camera.

import { useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { useAppStore } from "../../state/app-store";

const LERP = 0.08;
const SETTLE_EPSILON = 0.15;
const TMP = new THREE.Vector3();

// Approach direction for the arrival pose: slightly high and pulled
// back, so a fly-to always lands with the building framed, not clipped.
const APPROACH = new THREE.Vector3(0.45, 0.7, 0.75).normalize();

function FlyToController({ modelScale = 0.95 }) {
  const { flyTo } = useAppStore();
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls);

  const lastKey = useRef(0);
  const animating = useRef(false);
  const desiredTarget = useRef(new THREE.Vector3());
  const desiredPosition = useRef(new THREE.Vector3());

  // Key bookkeeping without an effect: flyTo is monotonic per borough
  // and null right after a borough swap, so reset then.
  if (!flyTo) {
    lastKey.current = 0;
    animating.current = false;
  } else if (flyTo.key !== lastKey.current) {
    lastKey.current = flyTo.key;
    // The buildings group is scaled by modelScale — mirror that so we
    // aim at the rendered building, not its unscaled projector coords.
    const tx = flyTo.x * modelScale;
    const tz = flyTo.z * modelScale;
    desiredTarget.current.set(tx, 0.35, tz);
    const dist = Math.max(1.5, flyTo.distance);
    if (flyTo.flip) {
      // "Show it from the opposite sidewalk": reflect the current
      // camera azimuth through the target, keep a comfortable height.
      const dx = camera.position.x - tx;
      const dz = camera.position.z - tz;
      const len = Math.max(Math.hypot(dx, dz), 1e-4);
      desiredPosition.current.set(
        tx - (dx / len) * dist,
        Math.max(camera.position.y, dist * 0.55),
        tz - (dz / len) * dist
      );
    } else {
      desiredPosition.current
        .copy(APPROACH)
        .multiplyScalar(dist)
        .add(desiredTarget.current);
    }
    animating.current = true;
  }

  useFrame(() => {
    if (!animating.current || !controls) return;

    let settled = true;

    TMP.copy(desiredTarget.current);
    controls.target.lerp(TMP, LERP);
    if (controls.target.distanceTo(TMP) > SETTLE_EPSILON) settled = false;

    TMP.copy(desiredPosition.current);
    camera.position.lerp(TMP, LERP);
    if (camera.position.distanceTo(TMP) > SETTLE_EPSILON) settled = false;

    controls.update();
    if (settled) animating.current = false;
  });

  return null;
}

export default FlyToController;
