// In-scene (WebGL) UI for the AR session.
//
// Why WebGL and not drei <Html>: an immersive WebXR session composites
// only the WebGL scene into the headset. DOM overlays -- including
// drei's <Html> (which is CSS3D DOM, not a rendered texture) -- are not
// reliably visible or interactive in the headset. So every AR control
// here is built from meshes + troika <Text>, which DO render in-session
// and DO receive controller / hand ray events through the r3f event
// system (the same pipeline the building layers already use).
//
// All sizes are in the LOCAL coords of the building group the panel is
// parented to. In AR that group is uniformly shrunk (~0.12) by the
// outer BoroughTwin transform, so 1 local unit ≈ 0.12 m on the table.

import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { Billboard, Text } from "@react-three/drei";
import { recomputeCluster } from "./cluster-controller";

const fmt = (n, fallback = "—") =>
  Number.isFinite(+n) ? Math.round(+n).toLocaleString() : fallback;
const fmtDecimal = (n, fallback = "—") =>
  Number.isFinite(+n) ? (Math.round(+n * 10) / 10).toLocaleString() : fallback;

/**
 * A flat, ray-clickable button: a plane + centered label. Fires onClick
 * on pointer-down (controller trigger / hand pinch resolve to a pointer
 * event in r3f), and lightens on hover so the user sees the ray land.
 */
export function Button3D({
  position = [0, 0, 0],
  width = 1.2,
  height = 0.4,
  label,
  fontSize = 0.18,
  onClick,
  base = "#ffffff",
  hover = "#111827",
  accent = false,
  active = false,
  textColor = "#111827",
}) {
  // Portfolio skin: white buttons that invert to ink on hover/active,
  // purple accent buttons. The label flips to white whenever the fill
  // goes dark, unless the caller pinned a custom color.
  const [hovered, setHovered] = useState(false);
  // Build the border geometry once per size instead of constructing a new
  // PlaneGeometry on every render (Button3D re-renders on each hover). The
  // inline `new THREE.PlaneGeometry(...)` passed to edgesGeometry was never
  // disposed, so it leaked GPU geometry over a session.
  const edges = useMemo(
    () => new THREE.EdgesGeometry(new THREE.PlaneGeometry(width, height)),
    [width, height]
  );
  useEffect(() => () => edges.dispose(), [edges]);
  const fill = hovered
    ? hover
    : active
    ? "#111827"
    : accent
    ? "#7c3aed"
    : base;
  const darkFill = hovered || active || accent;
  const labelColor =
    darkFill && textColor === "#111827" ? "#ffffff" : textColor;
  return (
    <group position={position}>
      <mesh
        onPointerDown={(e) => {
          e.stopPropagation();
          onClick?.(e);
        }}
        onPointerOver={(e) => {
          e.stopPropagation();
          setHovered(true);
        }}
        onPointerOut={() => setHovered(false)}
      >
        <planeGeometry args={[width, height]} />
        <meshBasicMaterial
          color={fill}
          transparent
          opacity={0.96}
          side={THREE.DoubleSide}
        />
      </mesh>
      {/* Thin border for affordance. */}
      <lineSegments raycast={() => null} position={[0, 0, 0.001]} geometry={edges}>
        <lineBasicMaterial
          color={"#111827"}
          transparent
          opacity={active ? 1 : 0.8}
        />
      </lineSegments>
      <Text
        position={[0, 0, 0.01]}
        fontSize={fontSize}
        color={labelColor}
        anchorX="center"
        anchorY="middle"
      >
        {label}
      </Text>
    </group>
  );
}

/**
 * Billboarded cluster panel for AR. Mirrors the desktop
 * ClusterSummaryPanel (stats + radius control + Enter Scale) but built
 * from WebGL so it shows in the headset. The radius control uses −/+
 * buttons instead of a slider because dragging a DOM range input with a
 * controller ray is unreliable; each press recomputes the cluster via
 * the same recomputeCluster() the slider uses.
 */
export function ARClusterPanel({
  cluster,
  data,
  project,
  onClusterChange,
  onEnterScale,
  radiusMin,
  radiusMax,
  radiusStep = 0.2,
  height = 2.0,
}) {
  if (!cluster) return null;
  const s = cluster.summary;
  const [cx, cz] = cluster.center;

  const changeRadius = (delta) => {
    if (!project) return;
    const next = THREE.MathUtils.clamp(
      cluster.radius + delta,
      radiusMin,
      radiusMax
    );
    if (Math.abs(next - cluster.radius) < 1e-4) return;
    const nc = recomputeCluster(cluster, data, project, next);
    if (nc) onClusterChange?.(nc);
  };

  const line = (y, text, size, color) => (
    <Text
      position={[0, y, 0.01]}
      fontSize={size}
      color={color}
      anchorX="center"
      anchorY="middle"
      maxWidth={2.7}
      outlineColor="#ffffff"
      outlineWidth={0.006}
    >
      {text}
    </Text>
  );

  return (
    <Billboard position={[cx, height, cz]}>
      {/* Panel background. */}
      <mesh raycast={() => null} position={[0, 0, -0.02]}>
        <planeGeometry args={[3.1, 2.5]} />
        <meshBasicMaterial
          color="#ffffff"
          transparent
          opacity={0.94}
          side={THREE.DoubleSide}
        />
      </mesh>
      <lineSegments raycast={() => null} position={[0, 0, -0.015]}>
        <edgesGeometry args={[new THREE.PlaneGeometry(3.1, 2.5)]} />
        <lineBasicMaterial color="#111827" transparent opacity={0.5} />
      </lineSegments>

      {line(1.05, "CLUSTER SUMMARY", 0.13, "#7c3aed")}
      {line(0.74, `${fmt(s.count)} buildings`, 0.22, "#111827")}
      {line(
        0.42,
        `Avg ${fmtDecimal(s.avgFloors)} fl  ·  Tallest ${fmt(s.tallestFloors)} fl`,
        0.14,
        "#374151"
      )}
      {line(
        0.18,
        `Median ${fmt(s.medianYear)}  ·  Density ${fmt(s.densityScore)}`,
        0.14,
        "#374151"
      )}
      {line(-0.06, s.dominantLanduseLabel ?? "—", 0.13, "#6b7280")}

      {/* Radius control row. */}
      <Button3D
        position={[-1.0, -0.55, 0]}
        width={0.5}
        height={0.42}
        label="−"
        fontSize={0.28}
        onClick={() => changeRadius(-radiusStep)}
      />
      {line(-0.55, `Radius ${cluster.radius.toFixed(2)}`, 0.15, "#111827")}
      <Button3D
        position={[1.0, -0.55, 0]}
        width={0.5}
        height={0.42}
        label="+"
        fontSize={0.28}
        onClick={() => changeRadius(radiusStep)}
      />

      {/* Enter human scale. */}
      <Button3D
        position={[0, -1.08, 0]}
        width={2.0}
        height={0.44}
        label="Enter Scale"
        fontSize={0.17}
        accent
        onClick={() => onEnterScale?.()}
      />
    </Billboard>
  );
}

function recordLabel(r) {
  if (!r) return "";
  const addr = r.address && String(r.address).trim();
  if (addr) return addr.length > 22 ? addr.slice(0, 21) + "…" : addr;
  const fl = +r.numfloors;
  const bbl = r.bbl ?? r.bin ?? "";
  return `${Number.isFinite(fl) && fl > 0 ? fl + " fl" : "Building"}${
    bbl ? " · " + String(bbl).slice(-6) : ""
  }`;
}

/**
 * The whole AR control surface, as ONE billboarded WebGL panel. This
 * replaces the DOM banner (which an immersive headset never renders).
 * It carries every action the desktop toolbar has -- layer, tool,
 * place, brush, enter/return scale, exit -- plus a live status line and
 * the cluster radius control, so the headset user is never stuck.
 *
 * Sizes are in METERS: this panel is parented to the scene root (world
 * scale), not the shrunk model group, so it stays readable and the
 * ray-clickable buttons are a comfortable size. It's anchored to the
 * right of the model so it doesn't occlude the city; `anchor` is the
 * model's world position so it follows surface re-placement.
 */
// Mode-aware controller help text, shared by the dashboard's pop-up.
function controllerGuide(viewMode, placementMode) {
  const isHuman = viewMode === "human";
  const heading = placementMode
    ? "PLACE ON A SURFACE"
    : isHuman
    ? "WALKING THE BLOCK"
    : "CONTROLLER GUIDE";
  const rows = placementMode
    ? ["Aim at a table or floor", "Trigger — drop the city", "Place — cancel"]
    : isHuman
    ? ["Thumbstick — walk around", "Trigger — inspect a building", "Panel: Return — back to table"]
    : [
        "Trigger — select a building",
        "Grip — grab & move the city",
        "Right stick — resize the city",
        "Left stick — spin / tilt",
        "Two-hand pinch — resize",
      ];
  return { heading, rows };
}

export function ARDashboard({
  distance = 0.85,
  drop = 0.04,
  side = 0.42,
  scale = 0.62,
  selectedRecord,
  selectedCluster,
  layerMode,
  onLayerChange,
  activeTool,
  onToolChange,
  placementMode,
  onRecenter,
  viewMode,
  onEnterScale,
  onReturn,
  onBrushCluster,
  onExit,
  onClearSelection,
  data,
  project,
  onClusterChange,
  radiusMin,
  radiusMax,
  radiusStep = 0.2,
  // Ask-the-AI row: canned prompts (Quest Browser has no speech
  // recognition and no keyboard in-session, so buttons ARE the input),
  // plus the assistant's last spoken line so the reply is readable,
  // not just audible.
  onAsk,
  askSuggestions = [],
  askSay = "",
  askBusy = false,
  askDataStatus = "loading",
  // Photoreal diorama toggle (only offered when tiles are available).
  dioramaAvailable = false,
  dioramaOn = false,
  dioramaStatus = "idle", // idle | loading | ready | error
  onToggleDiorama,
  // Floor-standing walk-around presentation (~3 m across).
  onRoomScale,
}) {
  const isHuman = viewMode === "human";

  // Self-position: drop the panel `distance` m in front of wherever the
  // user is looking the moment AR settles, `drop` m below eye line, then
  // world-lock it there so the controller ray can aim at it (a head-
  // locked panel would run away from the ray). Re-mounts each AR session.
  const { camera } = useThree();
  const [pos, setPos] = useState(null);
  const [showGuide, setShowGuide] = useState(false);
  const placed = useRef(false);
  const frames = useRef(0);
  const fwd = useRef(new THREE.Vector3());

  // Re-place the panel in front of the user whenever the mode changes
  // (e.g. entering / leaving human scale), so it's never stranded behind
  // the city or out of reach.
  useEffect(() => {
    placed.current = false;
    frames.current = 0;
    setPos(null);
  }, [viewMode]);
  useFrame((state) => {
    if (placed.current) return;
    // Wait a few frames so the XR head pose has replaced the stale
    // desktop camera position before we sample it.
    if (!state.gl.xr?.isPresenting) return;
    frames.current += 1;
    if (frames.current < 4) return;
    camera.getWorldDirection(fwd.current);
    fwd.current.y = 0;
    if (fwd.current.lengthSq() < 1e-6) return;
    fwd.current.normalize();
    const p = new THREE.Vector3()
      .copy(camera.position)
      .addScaledVector(fwd.current, distance);
    // Push to the right of the view so the panel sits beside the city
    // instead of on top of it.
    const rightV = new THREE.Vector3()
      .crossVectors(fwd.current, camera.up)
      .normalize();
    p.addScaledVector(rightV, side);
    p.y = camera.position.y - drop;
    setPos([p.x, p.y, p.z]);
    placed.current = true;
  });

  if (!pos) return null;

  // A selected building/cluster takes priority over the mode hint, so
  // clicking a building shows its info in both tabletop and human scale.
  const status = selectedRecord
    ? `Selected · ${recordLabel(selectedRecord)}`
    : selectedCluster
    ? `Cluster · ${selectedCluster.summary.count} buildings`
    : isHuman
    ? "Human scale · push stick to walk"
    : "Point + trigger a building";

  // Extra detail line for a selected building.
  const detail = selectedRecord
    ? [
        Number.isFinite(+selectedRecord.numfloors) && +selectedRecord.numfloors > 0
          ? `${+selectedRecord.numfloors} fl`
          : null,
        Number.isFinite(+selectedRecord.yearbuilt) && +selectedRecord.yearbuilt > 0
          ? `Built ${selectedRecord.yearbuilt}`
          : null,
        Number.isFinite(+selectedRecord.bldgarea) && +selectedRecord.bldgarea > 0
          ? `${Math.round(+selectedRecord.bldgarea).toLocaleString()} sqft`
          : null,
      ]
        .filter(Boolean)
        .join("  ·  ")
    : "";

  const changeRadius = (delta) => {
    if (!selectedCluster || !project) return;
    const next = THREE.MathUtils.clamp(
      selectedCluster.radius + delta,
      radiusMin,
      radiusMax
    );
    if (Math.abs(next - selectedCluster.radius) < 1e-4) return;
    const nc = recomputeCluster(selectedCluster, data, project, next);
    if (nc) onClusterChange?.(nc);
  };

  const label = (y, text, size, color, anchorX = "center", x = 0) => (
    <Text
      position={[x, y, 0.01]}
      fontSize={size}
      color={color}
      anchorX={anchorX}
      anchorY="middle"
      maxWidth={0.62}
      outlineColor="#ffffff"
      outlineWidth={0.002}
    >
      {text}
    </Text>
  );

  const layers = [
    ["neutral", "Neutral"],
    ["height", "Height"],
    ["density", "Density"],
  ];
  const tools = [
    ["none", "None"],
    ["heightProbe", "Probe"],
  ];

  return (
    <Billboard position={pos} scale={scale}>
      {/* Background + frame. */}
      <mesh raycast={() => null} position={[0, 0, -0.01]}>
        <planeGeometry args={[0.7, 0.86]} />
        <meshBasicMaterial
          color="#ffffff"
          transparent
          opacity={0.97}
          side={THREE.DoubleSide}
        />
      </mesh>
      <lineSegments raycast={() => null} position={[0, 0, -0.005]}>
        <edgesGeometry args={[new THREE.PlaneGeometry(0.7, 0.86)]} />
        <lineBasicMaterial color="#111827" transparent opacity={0.6} />
      </lineSegments>

      {label(0.38, "AR CONTROLS", 0.03, "#7c3aed")}
      {label(0.325, status, 0.022, "#111827")}
      {detail ? label(0.295, detail, 0.016, "#6b7280") : null}

      {/* Help toggle: pops the controller guide over the panel. */}
      <Button3D
        position={[0.3, 0.385, 0.005]}
        width={0.085}
        height={0.07}
        fontSize={0.045}
        label="?"
        active={showGuide}
        onClick={() => setShowGuide((s) => !s)}
      />

      {/* Photoreal ⇄ massing. Massing is also where the hand-push
          gesture loop lives; photoreal is the presentation surface.
          The label carries the tiles' streaming state so a blocked
          network reads as "tiles failed", never as a silent downgrade. */}
      {dioramaAvailable && !isHuman && (
        <Button3D
          position={[-0.26, 0.385, 0.005]}
          width={0.17}
          height={0.07}
          fontSize={0.016}
          label={
            dioramaOn
              ? dioramaStatus === "ready"
                ? "Photoreal ✓"
                : dioramaStatus === "loading"
                ? "Photoreal …"
                : "Photoreal"
              : dioramaStatus === "error"
              ? "Tiles failed"
              : "Massing ✓"
          }
          active={dioramaOn}
          onClick={() => onToggleDiorama?.()}
        />
      )}

      {/* Layer row. */}
      {label(0.25, "LAYER", 0.018, "#6b7280", "left", -0.32)}
      {layers.map(([id, txt], i) => (
        <Button3D
          key={id}
          position={[-0.21 + i * 0.21, 0.19, 0]}
          width={0.19}
          height={0.055}
          fontSize={0.02}
          label={txt}
          active={layerMode === id}
          onClick={() => onLayerChange?.(id)}
        />
      ))}

      {/* Tool row. */}
      {label(0.12, "TOOL", 0.018, "#6b7280", "left", -0.32)}
      {tools.map(([id, txt], i) => (
        <Button3D
          key={id}
          position={[-0.13 + i * 0.26, 0.06, 0]}
          width={0.24}
          height={0.055}
          fontSize={0.02}
          label={txt}
          active={activeTool === id}
          onClick={() => onToolChange?.(id)}
        />
      ))}

      {/* Cluster radius row (only when a cluster is active, tabletop). */}
      {selectedCluster && !isHuman && (
        <>
          <Button3D
            position={[-0.24, -0.04, 0]}
            width={0.1}
            height={0.06}
            fontSize={0.03}
            label="−"
            onClick={() => changeRadius(-radiusStep)}
          />
          {label(-0.04, `Radius ${selectedCluster.radius.toFixed(2)}`, 0.02, "#111827")}
          <Button3D
            position={[0.24, -0.04, 0]}
            width={0.1}
            height={0.06}
            fontSize={0.03}
            label="+"
            onClick={() => changeRadius(radiusStep)}
          />
        </>
      )}

      {/* Action row: Recenter / Brush / Enter or Return. Recenter snaps
          the city directly in front of you (reliable), then grip-drag it
          onto your table. */}
      <Button3D
        position={[-0.23, -0.16, 0]}
        width={0.2}
        height={0.06}
        fontSize={0.02}
        label="Recenter"
        onClick={() => onRecenter?.()}
      />
      {!isHuman && selectedRecord && !selectedCluster && (
        <Button3D
          position={[0, -0.16, 0]}
          width={0.2}
          height={0.06}
          fontSize={0.02}
          label="Brush area"
          onClick={() => onBrushCluster?.()}
        />
      )}
      {!isHuman && (selectedCluster || selectedRecord) && (
        <Button3D
          position={[0.23, -0.16, 0]}
          width={0.2}
          height={0.06}
          fontSize={0.02}
          label="Enter Scale"
          accent
          onClick={() => onEnterScale?.()}
        />
      )}
      {isHuman && (
        <Button3D
          position={[0.23, -0.16, 0]}
          width={0.2}
          height={0.06}
          fontSize={0.02}
          label="Return"
          onClick={() => onReturn?.()}
        />
      )}

      {/* Room scale: the model steps off the table and fills the floor
          in front of you — walk around it instead of leaning over it.
          Recenter brings it back to tabletop size. */}
      {!isHuman && onRoomScale && (
        <Button3D
          position={[0, -0.24, 0]}
          width={0.3}
          height={0.06}
          fontSize={0.02}
          label="Room scale"
          onClick={() => onRoomScale?.()}
        />
      )}

      {/* Bottom row: clear + exit. */}
      {(selectedRecord || selectedCluster) && !isHuman && (
        <Button3D
          position={[-0.18, -0.32, 0]}
          width={0.26}
          height={0.06}
          fontSize={0.02}
          label="Clear"
          onClick={() => onClearSelection?.()}
        />
      )}
      <Button3D
        position={[0.18, -0.32, 0]}
        width={0.26}
        height={0.06}
        fontSize={0.02}
        label="Exit AR"
        base="#dc2626"
        hover="#7f1d1d"
        textColor="#ffffff"
        onClick={() => onExit?.()}
      />

      {/* Ask-the-AI section: its own sub-panel below the controls.
          Every button routes through the same askAssistant pipeline as
          the desktop pill — highlights, ghost massing and preservation
          land on the tabletop model, and the reply is spoken + shown. */}
      {onAsk && !isHuman && (
        <group>
          <mesh raycast={() => null} position={[0, -0.66, -0.01]}>
            <planeGeometry args={[0.7, 0.44]} />
            <meshBasicMaterial
              color="#ffffff"
              transparent
              opacity={0.97}
              side={THREE.DoubleSide}
            />
          </mesh>
          <lineSegments raycast={() => null} position={[0, -0.66, -0.005]}>
            <edgesGeometry args={[new THREE.PlaneGeometry(0.7, 0.44)]} />
            <lineBasicMaterial color="#111827" transparent opacity={0.6} />
          </lineSegments>

          {label(-0.475, "ASK THE AI", 0.022, "#7c3aed")}
          <Text
            position={[0, -0.505, 0.01]}
            fontSize={0.016}
            color={askBusy ? "#9ca3af" : "#111827"}
            anchorX="center"
            anchorY="top"
            maxWidth={0.62}
            lineHeight={1.3}
            textAlign="center"
            raycast={() => null}
          >
            {askBusy
              ? "…thinking"
              : askSay || "Tap a question — the model answers on the buildings."}
          </Text>

          {askSuggestions.slice(0, 3).map((s, i) => (
            <Button3D
              key={s}
              position={[0, -0.585 - i * 0.075, 0]}
              width={0.62}
              height={0.06}
              fontSize={0.019}
              label={s}
              onClick={() => !askBusy && onAsk?.(s)}
            />
          ))}

          {/* Data-source line: a blocked network must be VISIBLE, not
              read as "the AI is broken". */}
          {label(
            -0.855,
            askDataStatus === "live"
              ? "city data · live (MapPLUTO)"
              : askDataStatus === "local"
              ? "city data · offline sample (network blocked)"
              : askDataStatus === "failed"
              ? "city data · unavailable"
              : "city data · loading…",
            0.013,
            askDataStatus === "live"
              ? "#0f766e"
              : askDataStatus === "local"
              ? "#b45309"
              : "#6b7280"
          )}
        </group>
      )}

      {/* Controller-guide pop-up. Overlays the control area when the "?"
          is toggled on; the blocking background stops ray-clicks from
          reaching the hidden buttons behind it. */}
      {showGuide &&
        (() => {
          const g = controllerGuide(viewMode, placementMode);
          return (
            <group position={[0, 0, 0.04]}>
              <mesh
                position={[0, -0.05, 0]}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <planeGeometry args={[0.66, 0.62]} />
                <meshBasicMaterial
                  color="#ffffff"
                  transparent
                  opacity={0.98}
                  side={THREE.DoubleSide}
                />
              </mesh>
              <Text
                position={[0, 0.2, 0.01]}
                fontSize={0.026}
                color="#7c3aed"
                anchorX="center"
                anchorY="middle"
              >
                {g.heading}
              </Text>
              <Text
                position={[0, -0.02, 0.01]}
                fontSize={0.024}
                color="#111827"
                anchorX="center"
                anchorY="middle"
                maxWidth={0.6}
                lineHeight={1.8}
                textAlign="center"
              >
                {g.rows.join("\n")}
              </Text>
              <Text
                position={[0, -0.3, 0.01]}
                fontSize={0.017}
                color="#6b7280"
                anchorX="center"
                anchorY="middle"
              >
                Tap ? to close
              </Text>
            </group>
          );
        })()}
    </Billboard>
  );
}

/**
 * Floating WebGL card with the selected building's details, anchored a
 * little ABOVE the city model so it reads like a callout on the twin.
 * `anchor` is the model's world position; sizes are in meters (rendered
 * at world scale, not inside the shrunk model group).
 */
export function ARInfoCard({
  anchor = [0, 0.75, -0.45],
  record,
  modelScale = 0.12,
}) {
  if (!record) return null;

  // Sit above the tallest possible tower for the current model scale
  // (~3 local units × inner 0.95 × modelScale) plus a margin, so the
  // card never ends up buried in the skyline as the city is resized.
  const lift = 0.16 + modelScale * 3.4;

  const addr = (record.address && String(record.address).trim()) || "NYC Building";
  const title = addr.length > 26 ? addr.slice(0, 25) + "…" : addr;
  const fl = +record.numfloors;
  const yr = +record.yearbuilt;
  const area = +record.bldgarea;

  const detail = [
    Number.isFinite(fl) && fl > 0 ? `${fl} floors` : null,
    Number.isFinite(yr) && yr > 0 ? `Built ${yr}` : null,
    Number.isFinite(area) && area > 0
      ? `${Math.round(area).toLocaleString()} sq ft`
      : null,
  ]
    .filter(Boolean)
    .join("   ·   ");

  const pos = [anchor[0], anchor[1] + lift, anchor[2]];

  return (
    <Billboard position={pos}>
      <mesh raycast={() => null} position={[0, 0, -0.01]}>
        <planeGeometry args={[0.52, 0.18]} />
        <meshBasicMaterial
          color="#ffffff"
          transparent
          opacity={0.9}
          side={THREE.DoubleSide}
        />
      </mesh>
      <lineSegments raycast={() => null} position={[0, 0, -0.005]}>
        <edgesGeometry args={[new THREE.PlaneGeometry(0.52, 0.18)]} />
        <lineBasicMaterial color="#111827" transparent opacity={0.7} />
      </lineSegments>
      <Text
        position={[0, 0.04, 0.01]}
        fontSize={0.028}
        color="#111827"
        anchorX="center"
        anchorY="middle"
        maxWidth={0.48}
        outlineColor="#ffffff"
        outlineWidth={0.002}
      >
        {title}
      </Text>
      <Text
        position={[0, -0.035, 0.01]}
        fontSize={0.02}
        color="#6b7280"
        anchorX="center"
        anchorY="middle"
        maxWidth={0.48}
      >
        {detail || "Details unavailable"}
      </Text>
    </Billboard>
  );
}

/**
 * Head-locked controller help. Replaces the old debug HUD: instead of
 * raw input values it tells the user which button does what, switching
 * the hint set by mode (tabletop / placing / human scale). Pinned to
 * the lower-left of the view like a comfortable HUD.
 */
export function ARControllerGuide({ viewMode, placementMode }) {
  const ref = useRef();
  useFrame((state) => {
    const obj = ref.current;
    if (!obj) return;
    const cam = state.camera;
    obj.position.copy(cam.position);
    obj.quaternion.copy(cam.quaternion);
    // Tucked into the lower-left corner so it never fights the
    // world-locked dashboard (which sits lower-right).
    obj.translateX(-0.3);
    obj.translateY(-0.19);
    obj.translateZ(-0.62);
  });

  const isHuman = viewMode === "human";
  const heading = placementMode
    ? "PLACE ON A SURFACE"
    : isHuman
    ? "WALKING THE BLOCK"
    : "CONTROLS";
  const rows = placementMode
    ? ["Aim at a surface", "Trigger — drop the city", "Place — cancel"]
    : isHuman
    ? ["Thumbstick — walk", "Trigger — inspect", "Panel: Return — exit"]
    : [
        "Trigger — select",
        "Grip — grab & move",
        "Thumbstick — resize",
        "Panel — more controls",
      ];

  const text = rows.join("\n");
  const lines = rows.length + 1;
  const panelH = 0.022 + lines * 0.02;

  return (
    <group ref={ref} raycast={() => null}>
      <mesh position={[0.1, -panelH / 2 + 0.035, 0]}>
        <planeGeometry args={[0.27, panelH]} />
        <meshBasicMaterial color="#ffffff" transparent opacity={0.94} />
      </mesh>
      <Text
        position={[-0.02, 0.028, 0.001]}
        fontSize={0.013}
        color="#7c3aed"
        anchorX="left"
        anchorY="top"
        maxWidth={0.26}
      >
        {heading}
      </Text>
      <Text
        position={[-0.02, 0.006, 0.001]}
        fontSize={0.0115}
        color="#374151"
        anchorX="left"
        anchorY="top"
        maxWidth={0.26}
        lineHeight={1.5}
      >
        {text}
      </Text>
    </group>
  );
}
