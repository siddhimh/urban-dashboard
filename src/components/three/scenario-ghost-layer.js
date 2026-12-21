// Scenario Ghosting renderer.
//
// Reads the scenario store and, for any building with a proposed
// height, draws TWO extra meshes:
//
//   1. A faint reflective-glass "ghost" of the original mass (so the
//      user can still see what's being replaced).
//   2. A solid mirror-glass "proposed" mass at the new height, matching
//      every other building; the floating "+N floors" label marks it.
//
// These overlay the merged building mesh; the user only sees a
// difference where they've actually adjusted a building.

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { Text } from "@react-three/drei";
import {
  makeShapeFromRings,
  pickPrimaryRings,
  HEIGHT_PER_FLOOR,
  MIN_HEIGHT,
} from "./footprint-building-layer";
import { useScenarioStore } from "./scenario-store";
import { getBuildingTexture } from "./building-texture";

// Per-building entry shape mirrors the FootprintBuildingLayer's
// `entries` prop: { id, record, geometry, heightRoof? }.
//
// Props:
//   project         shared projector
//   entries         resolved footprint entries (same source as the merged layer)
//   heightPerFloor  scene units per floor (matches the active layer)
//   minHeight       floor for "1 floor" buildings
//   footprintScale  inflation factor applied by makeShapeFromRings
//   showLabel       optional override for the +/- floors label
//
// Renders nothing when no proposals are active.

// Proposed mass whose growth follows the AR wipe plane: buildings the
// plane has swept past stand at full height, buildings ahead of it
// stay collapsed at the current roofline. wipeX == null → full height
// (desktop, where the scrub drives the ops-engine ghosts instead).
function WipeScaledMesh({ b, facadeTex, wipeX }) {
  const ref = useRef(null);
  const target =
    wipeX == null
      ? 1
      : THREE.MathUtils.clamp((wipeX - b.labelPos[0]) / 0.12 + 0.5, 0.02, 1);
  const targetRef = useRef(target);
  targetRef.current = target;
  useFrame(() => {
    const m = ref.current;
    if (!m) return;
    m.scale.y += (targetRef.current - m.scale.y) * 0.16;
  });
  return (
    <mesh ref={ref} geometry={b.propGeom} renderOrder={4}>
      <meshBasicMaterial map={facadeTex} side={THREE.DoubleSide} />
    </mesh>
  );
}

function ScenarioGhostLayer({
  project,
  entries = [],
  heightPerFloor = HEIGHT_PER_FLOOR,
  minHeight = MIN_HEIGHT,
  footprintScale = 5,
  labelScale = 0.35,
  showLabel = true,
  // 'overlay' (default): original ghost + proposed mass.
  // 'proposed': proposed mass only — clean "after" view.
  variant = "overlay",
  // AR wipe plane position in projector space (null = no wipe).
  wipeX = null,
}) {
  const proposals = useScenarioStore();

  // Same unlit window facade as every other building, so scenario masses
  // match: uniform texture, never dark, no shadow, same from every angle.
  const facadeTex = useMemo(() => {
    const t = getBuildingTexture();
    t.repeat.set(0.25, 0.25);
    return t;
  }, []);
  useEffect(() => () => facadeTex.dispose(), [facadeTex]);

  // Build a map id -> entry for fast lookup of geometry when a
  // proposal exists. Entries can be large; this stays cheap because
  // it's only walked once per change.
  const entryById = useMemo(() => {
    const map = new Map();
    for (const e of entries) map.set(e.id, e);
    return map;
  }, [entries]);

  // For each active proposal that has an entry, build a ghost geom
  // (at original height, transparent) and a proposed geom (at new
  // height, solid emissive). Disposed on prop change.
  const built = useMemo(() => {
    if (!project) return [];
    const out = [];
    for (const [id, prop] of proposals.entries()) {
      const entry = entryById.get(id);
      if (!entry) continue;
      const rings = pickPrimaryRings(entry.geometry);
      if (!rings) continue;
      const shape = makeShapeFromRings(rings, project, footprintScale);
      if (!shape) continue;

      const origFloors = Math.max(1, +entry.record.numfloors || 1);
      const origHeight = Math.max(minHeight, origFloors * heightPerFloor);
      const proposed = prop.proposedFloors;
      const propHeight = Math.max(minHeight, proposed * heightPerFloor);

      const ghostGeom = new THREE.ExtrudeGeometry(shape, {
        depth: origHeight,
        bevelEnabled: false,
      }).rotateX(-Math.PI / 2);

      // Reductions need no proposed solid: the merged building layer
      // squashes the actual mass to the new height (see
      // footprint-building-layer.js), so a duplicate here would only
      // z-fight with it. The translucent original imprint + label are
      // what mark the change.
      const propGeom =
        proposed > origFloors
          ? new THREE.ExtrudeGeometry(shape, {
              depth: propHeight,
              bevelEnabled: false,
            }).rotateX(-Math.PI / 2)
          : null;

      const { x, z } = project(
        +entry.record.longitude,
        +entry.record.latitude
      );

      out.push({
        id,
        ghostGeom,
        propGeom,
        origFloors,
        proposedFloors: proposed,
        delta: proposed - origFloors,
        labelPos: [x, propHeight + minHeight * 0.5, z],
      });
    }
    return out;
  }, [
    proposals,
    entryById,
    project,
    heightPerFloor,
    minHeight,
    footprintScale,
  ]);

  // Dispose previous geometries when `built` changes.
  const prev = useRef([]);
  useEffect(() => {
    const old = prev.current;
    prev.current = built;
    for (const b of old) {
      if (!built.includes(b)) {
        b.ghostGeom?.dispose();
        b.propGeom?.dispose();
      }
    }
  }, [built]);
  useEffect(() => {
    return () => {
      for (const b of prev.current) {
        b.ghostGeom?.dispose();
        b.propGeom?.dispose();
      }
    };
  }, []);

  if (built.length === 0) return null;

  return (
    <group raycast={() => null}>
      {built.map((b) => (
        <group key={b.id}>
          {/* Original mass: faint reflective glass (kept translucent so a
              height DECREASE still reads -- an increase is fully enclosed
              by the taller proposed mass). */}
          {variant === "overlay" && (
            <mesh geometry={b.ghostGeom} renderOrder={3}>
              <meshBasicMaterial
                map={facadeTex}
                transparent
                opacity={0.3}
                depthWrite={false}
                side={THREE.DoubleSide}
              />
            </mesh>
          )}
          {/* Proposed mass: solid mirror glass, matching every other
              building. The "+N floors" label is what marks it as a
              proposal. In AR the wipe plane gates its growth. Absent
              for reductions — the squashed merged mesh is the mass. */}
          {b.propGeom && (
            <WipeScaledMesh b={b} facadeTex={facadeTex} wipeX={wipeX} />
          )}
          {showLabel && (
            <Text
              position={b.labelPos}
              fontSize={labelScale}
              color="#c084fc"
              anchorX="center"
              anchorY="middle"
              outlineColor="#111827"
              outlineWidth={labelScale * 0.08}
            >
              {`${b.delta > 0 ? "+" : ""}${b.delta} floors`}
            </Text>
          )}
        </group>
      ))}
    </group>
  );
}

export default ScenarioGhostLayer;
