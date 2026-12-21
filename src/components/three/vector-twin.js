// Vector twin layer — the registered, raycastable half of the view.
//
// Google's photorealistic tiles underneath are context only: one
// undifferentiated mesh, nothing selectable. This layer extrudes the
// DOITT footprints (real roof heights) joined to MapPLUTO, registered
// on the tiles in meters. At rest it is INVISIBLE — the photography
// reads as "the thing itself" — but every mesh is raycastable and
// carries its BBL, so it is what every operation actually touches:
//
//   highlight  colored translucent volume + edge lines + one label chip
//   ghost      glass massing above the roofline, grown over ~500 ms and
//              scaled by the current→proposed scrub; reductions render
//              as a darkening veil over the removed top floors
//   dim        dark veil over everything OUTSIDE the filter
//   preserve   green edge cage
//   annotate   floating chip
//   select     thin leader line to a two-line caption that tracks the
//              camera — there is no side panel and no building card
//   question   the two candidates pulse in their answer colors
//
// Every state change eases in (~half a second); instant snaps read as
// bugs, and the transition is what communicates causality.

import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { Html, Line } from "@react-three/drei";
import * as THREE from "three";
import { useOpsStore } from "../../state/ops-engine";
import { makeShapeFromRings, pickPrimaryRings } from "./footprint-building-layer";

const EASE = 0.14; // per-frame lerp → ~0.4–0.6 s settle at 60 fps

function toTitleCase(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function floorHeightM(b) {
  const floors = Math.max(1, Math.round(b.numfloors ?? 0) || 1);
  return b.heightM > 0 ? b.heightM / floors : 3.2;
}

// Material that eases its opacity toward a (possibly moving) target.
function FadingMaterial({ color, target, ...rest }) {
  const ref = useRef(null);
  const t = useRef(target);
  t.current = target;
  useFrame(() => {
    const m = ref.current;
    if (m) m.opacity += (t.current - m.opacity) * EASE;
  });
  return (
    <meshBasicMaterial
      ref={ref}
      color={color}
      transparent
      opacity={0}
      depthWrite={false}
      side={THREE.DoubleSide}
      {...rest}
    />
  );
}

function PulsingMaterial({ color, base = 0.4, amp = 0.18 }) {
  const ref = useRef(null);
  useFrame(({ clock }) => {
    const m = ref.current;
    if (m) m.opacity = base + Math.sin(clock.elapsedTime * 3.2) * amp;
  });
  return (
    <meshBasicMaterial
      ref={ref}
      color={color}
      transparent
      opacity={base}
      depthWrite={false}
      side={THREE.DoubleSide}
    />
  );
}

// Ghost addition: grows up out of the roof, height driven by the
// scrub (0 = current street, 1 = full proposal).
function GhostMesh({ entry, scrub }) {
  const ref = useRef(null);
  const target = useRef(scrub);
  target.current = scrub;
  useFrame(() => {
    const g = ref.current;
    if (!g) return;
    const next = g.scale.y + (Math.max(0.0001, target.current) - g.scale.y) * EASE;
    g.scale.y = next;
  });
  return (
    <group ref={ref} position={[0, entry.baseY, 0]} scale={[1, 0.0001, 1]}>
      <mesh geometry={entry.geom} raycast={() => null} renderOrder={6}>
        <meshBasicMaterial
          color="#7dd3fc"
          transparent
          opacity={0.55}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>
      <lineSegments geometry={entry.edges} raycast={() => null} renderOrder={7}>
        <lineBasicMaterial color="#e0f2fe" transparent opacity={0.9} depthWrite={false} />
      </lineSegments>
    </group>
  );
}

function VectorTwin({ twin, project, twinGroupRef }) {
  const ops = useOpsStore();
  const { highlights, ghosts, preserved, dimmed, annotations, selection, question, scrub } = ops;

  // ── Solid geometry per building (built once per twin) ───────────
  const solids = useMemo(() => {
    if (!twin || !project) return new Map();
    const map = new Map();
    for (const b of twin.buildings) {
      const rings = pickPrimaryRings(b.footprint);
      if (!rings) continue;
      const shape = makeShapeFromRings(rings, project, 1);
      if (!shape) continue;
      const geom = new THREE.ExtrudeGeometry(shape, {
        depth: b.heightM,
        bevelEnabled: false,
      }).rotateX(-Math.PI / 2);
      const { x, z } = project(b.centroid.lng, b.centroid.lat);
      map.set(b.bbl, { b, shape, geom, x, z });
    }
    return map;
  }, [twin, project]);

  useEffect(() => {
    return () => solids.forEach((s) => s.geom.dispose());
  }, [solids]);

  // ── Ghost geometry (additions above the roof, reduction veils) ──
  const ghostEntries = useMemo(() => {
    const out = [];
    for (const [bbl, g] of ghosts) {
      const s = solids.get(bbl);
      if (!s) continue;
      const fh = floorHeightM(s.b);
      const delta = (g.toFloors - g.fromFloors) * fh;
      if (delta > 0) {
        const geom = new THREE.ExtrudeGeometry(s.shape, {
          depth: delta,
          bevelEnabled: false,
        }).rotateX(-Math.PI / 2);
        out.push({
          bbl,
          kind: "add",
          geom,
          edges: new THREE.EdgesGeometry(geom, 25),
          baseY: s.b.heightM,
          deltaFloors: g.toFloors - g.fromFloors,
          x: s.x,
          z: s.z,
        });
      } else if (delta < 0) {
        const removed = -delta;
        const geom = new THREE.ExtrudeGeometry(s.shape, {
          depth: removed,
          bevelEnabled: false,
        }).rotateX(-Math.PI / 2);
        out.push({
          bbl,
          kind: "remove",
          geom,
          edges: new THREE.EdgesGeometry(geom, 25),
          baseY: s.b.heightM - removed,
          deltaFloors: g.toFloors - g.fromFloors,
          x: s.x,
          z: s.z,
        });
      }
    }
    return out;
  }, [ghosts, solids]);

  useEffect(() => {
    return () =>
      ghostEntries.forEach((e) => {
        e.geom.dispose();
        e.edges.dispose();
      });
  }, [ghostEntries]);

  // ── Highlight edge geometry + one label chip per color ──────────
  const highlightGroups = useMemo(() => {
    const byColor = new Map();
    for (const [bbl, h] of highlights) {
      const s = solids.get(bbl);
      if (!s) continue;
      if (!byColor.has(h.color)) {
        byColor.set(h.color, { color: h.color, label: h.label, items: [] });
      }
      byColor.get(h.color).items.push(s);
    }
    for (const g of byColor.values()) {
      g.top = g.items.reduce((a, s) => (s.b.heightM > a.b.heightM ? s : a), g.items[0]);
    }
    return [...byColor.values()];
  }, [highlights, solids]);

  const selectionEntry = selection ? solids.get(selection) : null;
  const captionText = useMemo(() => {
    if (!selectionEntry) return null;
    const b = selectionEntry.b;
    const bits = [];
    if (b.yearbuilt) bits.push(`Built ${Math.round(b.yearbuilt)}`);
    if (b.numfloors) bits.push(`${Math.round(b.numfloors)} floors`);
    if (b.capacityFar != null && b.capacityFar > 0.05) {
      bits.push(`${b.capacityFar.toFixed(1)} FAR unused`);
    } else if (b.capacityFar != null) {
      bits.push("built out");
    }
    return {
      title: toTitleCase(b.address) || "Building",
      sub: bits.join(" · ") || "No record",
    };
  }, [selectionEntry]);

  if (!twin || !solids.size) return null;

  return (
    <group>
      {/* Invisible at rest, raycastable always — the actual twin. */}
      <group ref={twinGroupRef}>
        {[...solids.values()].map((s) => (
          <mesh
            key={s.b.bbl}
            geometry={s.geom}
            userData={{ bbl: s.b.bbl }}
            visible={true}
          >
            <meshBasicMaterial colorWrite={false} depthWrite={false} transparent />
          </mesh>
        ))}
      </group>

      {/* Dim: dark veil over everything outside the filter. */}
      {[...dimmed].map((bbl) => {
        const s = solids.get(bbl);
        if (!s) return null;
        return (
          <mesh key={`dim-${bbl}`} geometry={s.geom} raycast={() => null} renderOrder={2}>
            <FadingMaterial color="#0b1220" target={0.48} />
          </mesh>
        );
      })}

      {/* Highlights: colored volume + edges, one chip per color. */}
      {highlightGroups.map((g) => (
        <group key={`hl-${g.color}`}>
          {g.items.map((s) => (
            <group key={s.b.bbl}>
              <mesh geometry={s.geom} raycast={() => null} renderOrder={3}>
                <FadingMaterial color={g.color} target={0.32} />
              </mesh>
            </group>
          ))}
          {g.label && g.top && (
            <Html
              position={[g.top.x, g.top.b.heightM + 14, g.top.z]}
              center
              zIndexRange={[30, 10]}
            >
              <div className="twin-chip" style={{ borderColor: g.color }}>
                {g.label}
              </div>
            </Html>
          )}
        </group>
      ))}

      {/* Preserved: green edge cage — locked, untouched by change. */}
      {[...preserved].map((bbl) => {
        const s = solids.get(bbl);
        if (!s) return null;
        return (
          <group key={`pres-${bbl}`}>
            <mesh geometry={s.geom} raycast={() => null} renderOrder={3}>
              <FadingMaterial color="#4d7c0f" target={0.14} />
            </mesh>
            <lineSegments raycast={() => null} renderOrder={4}>
              <edgesGeometry args={[s.geom, 25]} />
              <lineBasicMaterial color="#a3e635" transparent opacity={0.85} depthWrite={false} />
            </lineSegments>
          </group>
        );
      })}

      {/* Ghost massing: growth is the message. */}
      {ghostEntries.map((e) =>
        e.kind === "add" ? (
          <group key={`ghost-${e.bbl}`}>
            <GhostMesh entry={e} scrub={scrub} />
            {scrub > 0.1 && (
              <Html position={[e.x, e.baseY + e.deltaFloors * 3.2 * scrub + 8, e.z]} center zIndexRange={[30, 10]}>
                <div className="twin-chip twin-chip-ghost">{`+${e.deltaFloors} floors`}</div>
              </Html>
            )}
          </group>
        ) : (
          <group key={`ghost-${e.bbl}`} position={[0, e.baseY, 0]}>
            <mesh geometry={e.geom} raycast={() => null} renderOrder={6}>
              <FadingMaterial color="#111827" target={0.62 * scrub} />
            </mesh>
            <lineSegments geometry={e.edges} raycast={() => null} renderOrder={7}>
              <lineBasicMaterial color="#fca5a5" transparent opacity={0.8 * scrub} depthWrite={false} />
            </lineSegments>
            {scrub > 0.1 && (
              <Html position={[e.x, e.geom.boundingBox?.max?.y ?? 10, e.z]} center zIndexRange={[30, 10]}>
                <div className="twin-chip twin-chip-remove">{`${e.deltaFloors} floors`}</div>
              </Html>
            )}
          </group>
        )
      )}

      {/* Disambiguation candidates pulse in their answer colors. */}
      {question?.candidates?.map((c) => {
        const s = solids.get(c.bbl);
        if (!s) return null;
        return (
          <mesh key={`q-${c.bbl}`} geometry={s.geom} renderOrder={5} userData={{ bbl: c.bbl }}>
            <PulsingMaterial color={c.color} />
          </mesh>
        );
      })}

      {/* Annotations. */}
      {[...annotations].map(([bbl, text]) => {
        const s = solids.get(bbl);
        if (!s || !text) return null;
        return (
          <Html key={`ann-${bbl}`} position={[s.x, s.b.heightM + 10, s.z]} center zIndexRange={[30, 10]}>
            <div className="twin-chip twin-chip-note">{text}</div>
          </Html>
        );
      })}

      {/* Selection: thin leader line → two-line caption. No panel. */}
      {selectionEntry && captionText && (
        <group>
          <mesh geometry={selectionEntry.geom} raycast={() => null} renderOrder={4}>
            <FadingMaterial color="#2dd4bf" target={0.24} />
          </mesh>
          <lineSegments raycast={() => null} renderOrder={5}>
            <edgesGeometry args={[selectionEntry.geom, 25]} />
            <lineBasicMaterial color="#2dd4bf" transparent opacity={0.95} depthWrite={false} />
          </lineSegments>
          <Line
            points={[
              [selectionEntry.x, selectionEntry.b.heightM + 1, selectionEntry.z],
              [selectionEntry.x + 14, selectionEntry.b.heightM + 26, selectionEntry.z],
            ]}
            color="#e6fffb"
            lineWidth={1}
            transparent
            opacity={0.9}
          />
          <Html
            position={[
              selectionEntry.x + 14,
              selectionEntry.b.heightM + 26,
              selectionEntry.z,
            ]}
            zIndexRange={[40, 20]}
          >
            <div className="twin-caption">
              <div className="twin-caption-title">{captionText.title}</div>
              <div className="twin-caption-sub">{captionText.sub}</div>
            </div>
          </Html>
        </group>
      )}
    </group>
  );
}

export default VectorTwin;
