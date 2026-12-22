// Intent overlay — how an inference LOOKS before it is accepted.
//
// Three pieces, all fed by the intent engine's store:
//
//   IntentReadingOverlay — in-model prisms. While the engine is ASKING,
//     each reading lights its own building set in its own colour
//     (amber / blue), so "which did you mean?" is answerable by
//     pointing. While an inference is PROPOSED, the generalisation is
//     previewed as faint teal massing at the target height — the user
//     sees exactly what "carry it down the block" would do before
//     agreeing to it.
//
//   ARIntentPanel — the in-headset voice of the system as WebGL
//     (DOM isn't composited into an immersive session): the current
//     inference sentence, a confidence bar, and ray-clickable answers.
//
//   IntentAudioCue — a soft positional chime from the building under
//     discussion whenever the system speaks. Speech synthesis itself
//     can't be routed through WebAudio, so the *cue* is what places the
//     voice in the room.

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { Text } from "@react-three/drei";
import {
  makeShapeFromRings,
  pickPrimaryRings,
  HEIGHT_PER_FLOOR,
  MIN_HEIGHT,
} from "./footprint-building-layer";
import { Button3D } from "./ar-ui";
import { buildEntryMeta } from "./hand-push";
import { getProposal } from "./scenario-store";
import {
  useIntentStore,
  acceptGeneralization,
  dismissInference,
  chooseReading,
} from "../../state/intent-engine";

const PREVIEW_TEAL = "#14b8a6";

function buildPrisms({ ids, floors, entryById, project }) {
  const out = [];
  const height = Math.max(
    MIN_HEIGHT,
    (floors?.absolute ?? 4) * HEIGHT_PER_FLOOR
  );
  for (const id of ids) {
    const entry = entryById.get(id);
    if (!entry) continue;
    const rings = pickPrimaryRings(entry.geometry);
    if (!rings) continue;
    const shape = makeShapeFromRings(rings, project, 5);
    if (!shape) continue;
    const geom = new THREE.ExtrudeGeometry(shape, {
      depth: height + 0.01,
      bevelEnabled: false,
    }).rotateX(-Math.PI / 2);
    out.push({ id, geom });
  }
  return out;
}

export function IntentReadingOverlay({ entries, project }) {
  const intent = useIntentStore();

  const entryById = useMemo(() => {
    const m = new Map();
    for (const e of entries) m.set(e.id, e);
    return m;
  }, [entries]);

  const built = useMemo(() => {
    if (!project) return [];
    if (intent.status === "asking" && intent.readings) {
      return intent.readings.map((r) => ({
        color: r.color,
        opacity: 0.4,
        prisms: buildPrisms({
          ids: r.ids,
          floors: r.floors,
          entryById,
          project,
        }),
      }));
    }
    if (intent.status === "proposed" && intent.generalization?.ids?.length) {
      return [
        {
          color: PREVIEW_TEAL,
          opacity: 0.25,
          prisms: buildPrisms({
            ids: intent.generalization.ids,
            floors: intent.generalization.floors,
            entryById,
            project,
          }),
        },
      ];
    }
    return [];
  }, [intent.status, intent.readings, intent.generalization, entryById, project]);

  // Dispose superseded prism geometries.
  const prev = useRef([]);
  useEffect(() => {
    const old = prev.current;
    prev.current = built;
    for (const set of old) {
      if (!built.includes(set)) {
        for (const p of set.prisms) p.geom.dispose();
      }
    }
  }, [built]);
  useEffect(
    () => () => {
      for (const set of prev.current) {
        for (const p of set.prisms) p.geom.dispose();
      }
    },
    []
  );

  if (!built.length) return null;

  return (
    <group raycast={() => null}>
      {built.map((set, i) => (
        <group key={i}>
          {set.prisms.map((p) => (
            <mesh key={p.id} geometry={p.geom} renderOrder={5} raycast={() => null}>
              <meshBasicMaterial
                color={set.color}
                transparent
                opacity={set.opacity}
                depthWrite={false}
                side={THREE.DoubleSide}
              />
            </mesh>
          ))}
        </group>
      ))}
    </group>
  );
}

// ── In-headset panel ──────────────────────────────────────────────

const PANEL_W = 0.56;

export function ARIntentPanel({ anchor, modelScale = 1 }) {
  const intent = useIntentStore();
  const groupRef = useRef(null);

  // Face the viewer, floating above the model.
  useFrame((state) => {
    const g = groupRef.current;
    if (!g || !anchor) return;
    g.position.set(
      anchor[0],
      anchor[1] + 0.42 + 0.25 * modelScale,
      anchor[2]
    );
    g.lookAt(state.camera.position);
  });

  const visible =
    intent.status === "inferring" ||
    intent.status === "proposed" ||
    intent.status === "asking" ||
    intent.status === "applied";
  if (!visible || !anchor) return null;

  const text =
    intent.status === "inferring" ? "… reading that gesture" : intent.say;
  const showConfidence =
    intent.confidence != null && intent.status !== "inferring";

  return (
    <group ref={groupRef}>
      <mesh raycast={() => null}>
        <planeGeometry args={[PANEL_W, 0.24]} />
        <meshBasicMaterial
          color="#0b1220"
          transparent
          opacity={0.82}
          side={THREE.DoubleSide}
        />
      </mesh>
      <Text
        position={[0, 0.055, 0.002]}
        fontSize={0.02}
        maxWidth={PANEL_W - 0.06}
        lineHeight={1.25}
        color="#f4f5f9"
        anchorX="center"
        anchorY="middle"
        textAlign="center"
        raycast={() => null}
      >
        {text}
      </Text>

      {showConfidence && (
        <group position={[0, -0.03, 0.002]}>
          <mesh raycast={() => null}>
            <planeGeometry args={[0.3, 0.006]} />
            <meshBasicMaterial color="#1f2937" />
          </mesh>
          <mesh
            position={[(-0.3 * (1 - intent.confidence)) / 2, 0, 0.001]}
            raycast={() => null}
          >
            <planeGeometry args={[0.3 * intent.confidence, 0.006]} />
            <meshBasicMaterial
              color={intent.confidence >= 0.7 ? "#14b8a6" : "#f59e0b"}
            />
          </mesh>
          <Text
            position={[0.19, 0, 0]}
            fontSize={0.012}
            color="#9ca3af"
            anchorX="left"
            anchorY="middle"
            raycast={() => null}
          >
            {`${Math.round(intent.confidence * 100)}%`}
          </Text>
        </group>
      )}

      {intent.status === "proposed" && intent.generalization?.ids?.length > 0 && (
        <group position={[0, -0.085, 0.004]}>
          <Button3D
            position={[-0.11, 0, 0]}
            width={0.19}
            height={0.045}
            fontSize={0.018}
            label="Carry it on"
            accent
            onClick={() => acceptGeneralization()}
          />
          <Button3D
            position={[0.11, 0, 0]}
            width={0.19}
            height={0.045}
            fontSize={0.018}
            label="Just these"
            onClick={() => dismissInference()}
          />
        </group>
      )}

      {intent.status === "asking" && intent.readings && (
        <group position={[0, -0.085, 0.004]}>
          <Button3D
            position={[-0.11, 0, 0]}
            width={0.19}
            height={0.045}
            fontSize={0.018}
            label="◆ Amber"
            onClick={() => chooseReading(0)}
          />
          <Button3D
            position={[0.11, 0, 0]}
            width={0.19}
            height={0.045}
            fontSize={0.018}
            label="◆ Blue"
            onClick={() => chooseReading(1)}
          />
        </group>
      )}
    </group>
  );
}

// ── Positional audio cue ──────────────────────────────────────────

export function IntentAudioCue({ entries, project }) {
  const intent = useIntentStore();
  const { camera } = useThree();
  const groupRef = useRef(null);
  const lastVersion = useRef(0);

  const meta = useMemo(
    () => (project ? buildEntryMeta(entries, project) : null),
    [entries, project]
  );

  const listener = useMemo(() => new THREE.AudioListener(), []);
  useEffect(() => {
    camera.add(listener);
    return () => {
      camera.remove(listener);
    };
  }, [camera, listener]);

  const audio = useMemo(() => {
    const a = new THREE.PositionalAudio(listener);
    a.setRefDistance(0.4);
    a.setRolloffFactor(2);
    return a;
  }, [listener]);

  useEffect(() => {
    const g = groupRef.current;
    if (g) g.add(audio);
    return () => {
      if (g) g.remove(audio);
    };
  }, [audio]);

  useEffect(() => {
    if (intent.version === lastVersion.current) return;
    lastVersion.current = intent.version;
    if (!intent.say || !intent.focusId || !meta) return;
    const m = meta.byId.get(intent.focusId);
    if (!m || !groupRef.current) return;

    const floors = getProposal(m.id)?.proposedFloors ?? m.origFloors;
    const top = Math.max(MIN_HEIGHT, floors * HEIGHT_PER_FLOOR);
    groupRef.current.position.set(m.cx, top + 0.04, m.cz);

    // Two soft tones from the building under discussion. Best-effort:
    // the context may be suspended until a user gesture.
    try {
      const ctx = listener.context;
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      const t0 = ctx.currentTime + 0.02;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(0.18, t0 + 0.05);
      gain.gain.linearRampToValueAtTime(0.12, t0 + 0.22);
      gain.gain.linearRampToValueAtTime(0, t0 + 0.45);
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(660, t0);
      osc.frequency.setValueAtTime(880, t0 + 0.18);
      osc.connect(gain);
      if (audio.source) audio.disconnect();
      audio.setNodeSource(gain);
      osc.start(t0);
      osc.stop(t0 + 0.5);
    } catch {
      // Audio cue is a nicety.
    }
  }, [intent.version, intent.say, intent.focusId, meta, audio, listener]);

  return <group ref={groupRef} />;
}
