// Overhead minimap HUD for human-scale mode.
//
// A small head-locked panel in the top-right of the view showing the
// street grid from above (north-up) with a "you are here" arrow. This is
// what makes the block legible at ground level -- you can see which
// streets are around you and which way you're facing.
//
// It draws onto a 2D canvas (roads as lines, player as an arrow) and
// shows it as a texture. Player position comes from transforming the
// headset camera into the locomotion group's local frame (= cluster
// metres), so it tracks as you walk / thumbstick around.

import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";

const OVERPASS_URL = "https://overpass-api.de/api/interpreter";

export default function StreetMinimap({
  extent,
  project,
  groupRef,
  size = 0.34,
  rangeM = 220,
}) {
  const [roads, setRoads] = useState([]);

  useEffect(() => {
    if (!extent) return undefined;
    const query = `[out:json][timeout:20];way["highway"](${extent.minLat},${extent.minLng},${extent.maxLat},${extent.maxLng});out geom;`;
    const controller = new AbortController();
    let alive = true;
    fetch(OVERPASS_URL, { method: "POST", body: query, signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!alive || !json?.elements) return;
        setRoads(
          json.elements.filter(
            (e) =>
              e.type === "way" &&
              Array.isArray(e.geometry) &&
              e.geometry.length >= 2
          )
        );
      })
      .catch(() => {});
    return () => {
      alive = false;
      controller.abort();
    };
  }, [extent]);

  const roadData = useMemo(() => {
    if (!project) return [];
    return roads.map((w) => ({
      name: w.tags?.name || null,
      pts: w.geometry.map((g) => project(g.lon, g.lat)),
    }));
  }, [roads, project]);

  const { ctx, texture } = useMemo(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 256;
    const context = canvas.getContext("2d");
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return { ctx: context, texture: tex };
  }, []);

  useEffect(() => () => texture.dispose(), [texture]);

  const ref = useRef();
  const tmp = useMemo(() => new THREE.Vector3(), []);
  const dir = useMemo(() => new THREE.Vector3(), []);
  const lastDraw = useRef(0);

  useFrame((state) => {
    const obj = ref.current;
    if (!obj) return;
    const cam = state.camera;

    // Head-locked: top-right corner of the view. We build the pose in
    // WORLD space (copy the head pose, then translate along the head's
    // axes), then convert into the parent's frame -- this group lives
    // UNDER the locomotion group, which is slid by the setback + walk, so
    // a raw local copy would drag the HUD off with the world. The parent
    // is translation-only, so the world quaternion is already correct.
    obj.position.copy(cam.position);
    obj.quaternion.copy(cam.quaternion);
    obj.translateX(0.3);
    obj.translateY(0.2);
    obj.translateZ(-0.7);
    if (obj.parent) obj.parent.worldToLocal(obj.position);

    // Redraw at ~10 Hz.
    const now = performance.now();
    if (now - lastDraw.current < 100) return;
    lastDraw.current = now;

    // Player position in cluster-local metres.
    if (groupRef?.current) groupRef.current.worldToLocal(tmp.copy(cam.position));
    else tmp.copy(cam.position);
    const px = tmp.x;
    const pz = tmp.z;
    cam.getWorldDirection(dir);

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 256, 256);

    // North-up, centred on the player. Canvas +y = world +z (south).
    const scale = 256 / (2 * rangeM);
    ctx.strokeStyle = "#9ca3af";
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    let nearestName = null;
    let nearestD = Infinity;
    for (const road of roadData) {
      const pts = road.pts;
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const cx = 128 + (pts[i].x - px) * scale;
        const cy = 128 + (pts[i].z - pz) * scale;
        if (i) ctx.lineTo(cx, cy);
        else ctx.moveTo(cx, cy);
        // Track the nearest named road to the player (vertex distance).
        if (road.name) {
          const d = (pts[i].x - px) ** 2 + (pts[i].z - pz) ** 2;
          if (d < nearestD) {
            nearestD = d;
            nearestName = road.name;
          }
        }
      }
      ctx.stroke();
    }

    // Player arrow at centre, pointing in the facing direction.
    ctx.save();
    ctx.translate(128, 128);
    ctx.rotate(Math.atan2(dir.z, dir.x));
    ctx.fillStyle = "#7c3aed";
    ctx.beginPath();
    ctx.moveTo(11, 0);
    ctx.lineTo(-7, 7);
    ctx.lineTo(-7, -7);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = "#111827";
    ctx.lineWidth = 5;
    ctx.strokeRect(2, 2, 252, 252);

    // Current street name banner along the bottom.
    if (nearestName) {
      ctx.fillStyle = "rgba(17,24,39,0.92)";
      ctx.fillRect(4, 222, 248, 30);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 17px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const label =
        nearestName.length > 26 ? nearestName.slice(0, 25) + "…" : nearestName;
      ctx.fillText(label, 128, 238);
    }

    texture.needsUpdate = true;
  });

  if (!roadData.length) return null;

  return (
    <group ref={ref} raycast={() => null} renderOrder={10}>
      <mesh>
        <planeGeometry args={[size, size]} />
        <meshBasicMaterial
          map={texture}
          transparent
          opacity={0.95}
          depthTest={false}
        />
      </mesh>
    </group>
  );
}
