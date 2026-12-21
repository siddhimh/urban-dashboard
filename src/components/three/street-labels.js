// Street network + name labels for human-scale mode.
//
// The raster basemap (street-map-ground) depends on cross-origin image
// tiles, which don't always load in the headset. This draws the real
// road network directly from OpenStreetMap's Overpass API instead: it
// fetches every highway centreline in the block (with geometry), then
// renders each as a flat ground ribbon and floats the street name over
// the named ones. Same meter projection as the buildings, so the roads
// line up with the footprints. Degrades silently if Overpass is slow.

import { useEffect, useMemo, useState } from "react";
import * as THREE from "three";
import { Billboard, Text } from "@react-three/drei";

const OVERPASS_URL = "https://overpass-api.de/api/interpreter";

function bboxKey(e) {
  return `${e.minLat.toFixed(5)},${e.minLng.toFixed(5)},${e.maxLat.toFixed(5)},${e.maxLng.toFixed(5)}`;
}

// Build a FLAT ground ribbon (triangle strip in the X/Z plane) from a
// projected polyline, by offsetting each point perpendicular to the road
// by half the width. This is a real flat surface on the floor -- unlike
// drei <Line> which renders a camera-facing ribbon that looks vertical.
function buildRibbon(pts, width, y) {
  const n = pts.length;
  if (n < 2) return null;
  const half = width / 2;
  const left = [];
  const right = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(n - 1, i + 1)];
    let tx = b.x - a.x;
    let tz = b.z - a.z;
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    const px = -tz;
    const pz = tx;
    left.push([pts[i].x + px * half, y, pts[i].z + pz * half]);
    right.push([pts[i].x - px * half, y, pts[i].z - pz * half]);
  }
  const verts = [];
  for (let i = 0; i < n - 1; i++) {
    const l0 = left[i];
    const r0 = right[i];
    const l1 = left[i + 1];
    const r1 = right[i + 1];
    verts.push(...l0, ...r0, ...l1, ...r0, ...r1, ...l1);
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
  geom.computeVertexNormals();
  return geom;
}

export default function StreetLabels({
  extent,
  project,
  maxLabels = 80,
  fontSize = 2.2,
  labelHeight = 4.5,
  labelSpacing = 45,
  roadWidth = 8,
}) {
  const [roads, setRoads] = useState([]);
  const key = extent ? bboxKey(extent) : null;

  useEffect(() => {
    if (!extent) {
      setRoads([]);
      return undefined;
    }
    // All highways (named or not) so the full street grid is drawn.
    const query = `[out:json][timeout:20];way["highway"](${extent.minLat},${extent.minLng},${extent.maxLat},${extent.maxLng});out geom;`;
    const controller = new AbortController();
    let alive = true;
    fetch(OVERPASS_URL, {
      method: "POST",
      body: query,
      signal: controller.signal,
    })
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
    // `key` encodes the bbox; `extent` object identity isn't a stable dep.
  }, [key]);

  // Flat ground ribbons per road: a wider white surface + a narrower dark
  // asphalt surface on top, so the road reads as a grey street with thin
  // white edge stripes -- all lying flat on the floor.
  const roadGeoms = useMemo(() => {
    if (!project || !roads.length) return [];
    const out = [];
    for (const way of roads) {
      const pts = way.geometry.map((g) => project(g.lon, g.lat));
      const dark = buildRibbon(pts, roadWidth, 0.05);
      const center = buildRibbon(pts, 0.6, 0.07);
      if (dark) out.push({ id: way.id, dark, center });
    }
    return out;
  }, [roads, project, roadWidth]);

  useEffect(() => {
    return () => {
      roadGeoms.forEach((r) => {
        r.dark?.dispose();
        r.center?.dispose();
      });
    };
  }, [roadGeoms]);

  // Upright street-name labels REPEATED along each named road every
  // `labelSpacing` metres, so you can always read the street you're on
  // as you walk. Billboarded so they stay upright + face you.
  const labels = useMemo(() => {
    if (!project || !roads.length) return [];
    const out = [];
    for (const way of roads) {
      const name = way.tags?.name;
      if (!name) continue;
      const pts = way.geometry.map((g) => project(g.lon, g.lat));
      let acc = 0;
      let nextAt = labelSpacing * 0.5;
      for (let i = 0; i < pts.length - 1 && out.length < maxLabels; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const segLen = Math.hypot(b.x - a.x, b.z - a.z);
        while (acc + segLen >= nextAt && out.length < maxLabels) {
          const t = segLen > 0 ? (nextAt - acc) / segLen : 0;
          out.push({
            key: `${way.id}-${Math.round(nextAt)}`,
            name,
            x: a.x + (b.x - a.x) * t,
            z: a.z + (b.z - a.z) * t,
          });
          nextAt += labelSpacing;
        }
        acc += segLen;
      }
    }
    return out;
  }, [roads, project, maxLabels, labelSpacing]);

  if (!roadGeoms.length) return null;

  return (
    <group>
      {/* Flat dark-asphalt road surfaces with a thin white centre line,
          all lying on the floor. */}
      {roadGeoms.map((r) => (
        <group key={r.id}>
          <mesh geometry={r.dark} raycast={() => null}>
            <meshBasicMaterial
              color="#262a31"
              polygonOffset
              polygonOffsetFactor={-3}
            />
          </mesh>
          {r.center && (
            <mesh geometry={r.center} raycast={() => null}>
              <meshBasicMaterial
                color="#ffffff"
                polygonOffset
                polygonOffsetFactor={-4}
              />
            </mesh>
          )}
        </group>
      ))}

      {/* Upright, repeating street names. lockX + lockZ make the billboard
          a CYLINDRICAL one: it only yaws (around Y) to face you, so the text
          always stands vertical -- never tips flat onto the ground, even
          when you look down at it from street level. */}
      {labels.map((l) => (
        <Billboard key={l.key} position={[l.x, labelHeight, l.z]} lockX lockZ>
          <Text
            fontSize={fontSize}
            color="#ffffff"
            outlineColor="#05101a"
            outlineWidth={0.22}
            anchorX="center"
            anchorY="middle"
            maxWidth={60}
            raycast={() => null}
          >
            {l.name}
          </Text>
        </Billboard>
      ))}
    </group>
  );
}
