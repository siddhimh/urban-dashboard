// AR photoreal diorama — the desktop photoreal architecture, on the
// table, in passthrough.
//
// Same two registered layers as photoreal-view.js, transplanted into
// the XR scene:
//
//   CONTEXT  Google Photorealistic 3D Tiles, reoriented to the block
//            center, scaled ~1:200, and CLIPPED to a crisp square slab
//            so the room shows a diorama of one block — not a planet.
//            Never raycastable.
//   TWIN     The DOITT+MapPLUTO vector twin (vector-twin.js), meters,
//            same frame — invisible at rest, raycastable, and the
//            surface every AI operation renders on (highlights, ghost
//            massing, preserve cages, dim veils, candidate lights).
//
// Design notes for Quest:
//   - errorTarget is far above the desktop value: at tabletop scale
//     the tiles occupy little screen space, so coarse LODs read fine
//     and keep the mobile GPU + memory budget safe.
//   - The XR ArrayCamera (not the desktop camera) must drive tile
//     selection while presenting, or the culler looks through the
//     wrong eyes.
//   - Everything degrades: any tiles failure reports up via onStatus
//     and the parent falls back to the massing model.

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame, useThree } from "@react-three/fiber";
import { Text } from "@react-three/drei";
import { TilesRenderer } from "3d-tiles-renderer";
import {
  GoogleCloudAuthPlugin,
  GLTFExtensionsPlugin,
  TileCompressionPlugin,
  ReorientationPlugin,
} from "3d-tiles-renderer/plugins";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader";
import VectorTwin from "./vector-twin";
import { SoftContactShadow } from "./ar-street";
import {
  useOpsStore,
  getOpsState,
  selectByBBL,
} from "../../state/ops-engine";
import { answerQuestionByTap } from "../../state/assistant";

const METERS_PER_DEG_LAT = 111320;

// Same frame convention as ReorientationPlugin / photoreal-view.js:
// origin at block center, Y up, x = −east·m, z = +north·m.
function makeTilesProjector(lat0, lng0) {
  const mPerDegLng =
    METERS_PER_DEG_LAT * Math.cos(lat0 * THREE.MathUtils.DEG2RAD);
  return (lng, lat) => ({
    x: -(lng - lng0) * mPerDegLng,
    z: (lat - lat0) * METERS_PER_DEG_LAT,
  });
}

const noRaycast = () => {};

function ARPhotorealDiorama({
  lat,
  lng,
  sizeM = 260, // block slab edge, meters of real city
  tableSize = 1.2, // rendered edge, meters on the table
  onStatus,
}) {
  const { gl, camera } = useThree();
  const groupRef = useRef(null);
  const tilesRef = useRef(null);
  const lastCam = useRef(null);
  const twinGroupRef = useRef(null);
  const { twin } = useOpsStore();

  const apiKey = process.env.REACT_APP_GOOGLE_MAPS_KEY;
  const scale = tableSize / sizeM;
  const project = useMemo(() => makeTilesProjector(lat, lng), [lat, lng]);

  // Four vertical clipping planes → the diorama's square edge. World-
  // space, refreshed per frame from the group transform so the slab
  // stays crisp while the model is grabbed, scaled, rotated.
  const clipPlanes = useMemo(
    () => [new THREE.Plane(), new THREE.Plane(), new THREE.Plane(), new THREE.Plane()],
    []
  );
  const clipLocal = useMemo(() => {
    const h = sizeM / 2;
    // Inward-facing normals; a point is kept when on the normal side.
    return [
      { n: new THREE.Vector3(1, 0, 0), p: new THREE.Vector3(-h, 0, 0) },
      { n: new THREE.Vector3(-1, 0, 0), p: new THREE.Vector3(h, 0, 0) },
      { n: new THREE.Vector3(0, 0, 1), p: new THREE.Vector3(0, 0, -h) },
      { n: new THREE.Vector3(0, 0, -1), p: new THREE.Vector3(0, 0, h) },
    ];
  }, [sizeM]);

  useEffect(() => {
    if (!apiKey || !groupRef.current) return undefined;
    let tiles;
    let draco;
    const prevLocalClipping = gl.localClippingEnabled;
    try {
      gl.localClippingEnabled = true;
      tiles = new TilesRenderer();
      tiles.registerPlugin(
        new GoogleCloudAuthPlugin({ apiToken: apiKey, autoRefreshToken: true })
      );
      draco = new DRACOLoader();
      draco.setDecoderPath(
        "https://www.gstatic.com/draco/versioned/decoders/1.5.7/"
      );
      tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: draco }));
      tiles.registerPlugin(new TileCompressionPlugin());
      tiles.registerPlugin(
        new ReorientationPlugin({
          lat: lat * THREE.MathUtils.DEG2RAD,
          lon: lng * THREE.MathUtils.DEG2RAD,
        })
      );
      // Quest budget: tiles are centimeters tall on the table, so a
      // high error target serves soft-but-fast imagery. Leaning in
      // still refines — SSE is screen-space and adapts on its own.
      tiles.errorTarget = 32;
      if (tiles.lruCache) tiles.lruCache.maxSize = 300;

      const onModel = ({ scene }) => {
        scene.traverse((o) => {
          // The tiles are context only: never raycastable (rays must
          // reach the vector twin inside them), always clipped to the
          // slab.
          o.raycast = noRaycast;
          if (o.material) {
            o.material.clippingPlanes = clipPlanes;
          }
        });
        onStatus?.("ready");
      };
      const onError = () => onStatus?.("error");
      tiles.addEventListener("load-model", onModel);
      tiles.addEventListener("load-error", onError);
      onStatus?.("loading");

      groupRef.current.add(tiles.group);
      tilesRef.current = tiles;
    } catch (err) {
      console.warn("AR photoreal tiles failed to initialize", err);
      onStatus?.("error");
    }

    return () => {
      if (tiles) {
        if (groupRef.current) groupRef.current.remove(tiles.group);
        tiles.dispose();
      }
      draco?.dispose();
      tilesRef.current = null;
      lastCam.current = null;
      gl.localClippingEnabled = prevLocalClipping;
    };
  }, [apiKey, lat, lng, gl, clipPlanes, onStatus]);

  const tmpN = useMemo(() => new THREE.Vector3(), []);
  const tmpP = useMemo(() => new THREE.Vector3(), []);

  useFrame(() => {
    const tiles = tilesRef.current;
    const group = groupRef.current;
    if (!tiles || !group) return;

    // While presenting, the XR ArrayCamera drives tile selection.
    const activeCam = gl.xr?.isPresenting ? gl.xr.getCamera() : camera;
    if (lastCam.current !== activeCam) {
      try {
        if (lastCam.current) tiles.deleteCamera(lastCam.current);
        tiles.setCamera(activeCam);
      } catch {
        // Camera bookkeeping is best-effort.
      }
      lastCam.current = activeCam;
    }
    try {
      const size = new THREE.Vector2();
      gl.getSize(size);
      tiles.setResolution(activeCam, size.x, size.y);
    } catch {
      // Some camera types reject resolution updates; SSE still works.
    }

    activeCam.updateMatrixWorld();
    group.updateMatrixWorld();

    // Refresh the slab's world-space clipping planes from the group.
    for (let i = 0; i < 4; i++) {
      tmpN.copy(clipLocal[i].n);
      tmpP.copy(clipLocal[i].p);
      clipPlanes[i]
        .setFromNormalAndCoplanarPoint(tmpN, tmpP)
        .applyMatrix4(group.matrixWorld);
    }

    tiles.update();
  });

  // Pinch/trigger on a photoreal building actually hits its invisible
  // twin (tiles never raycast) — a tap on a lit candidate answers the
  // pending question, exactly like the desktop picker.
  const handleTwinDown = (e) => {
    e.stopPropagation();
    const bbl = e.object?.userData?.bbl;
    if (!bbl) return;
    const q = getOpsState().question;
    if (q?.candidates?.some((c) => c.bbl === bbl)) {
      answerQuestionByTap(bbl);
    } else {
      selectByBBL(bbl);
    }
  };

  if (!apiKey) return null;

  return (
    <group>
      {/* Ground the slab on the real table. */}
      <SoftContactShadow radius={tableSize * 0.72} y={-0.012} />

      <group ref={groupRef} scale={[scale, scale, scale]}>
        {/* Tiles are added imperatively above; the twin shares the
            exact same frame, so registration is free. */}
        <group onPointerDown={handleTwinDown}>
          <VectorTwin twin={twin} project={project} twinGroupRef={twinGroupRef} />
        </group>
      </group>

      {/* Required attribution, small and at the slab's front edge. */}
      <Text
        position={[0, 0.012, tableSize / 2 + 0.03]}
        rotation={[-Math.PI / 2, 0, 0]}
        fontSize={0.018}
        color="#9ca3af"
        anchorX="center"
        anchorY="middle"
        raycast={() => null}
      >
        Photorealistic 3D Tiles © Google
      </Text>
    </group>
  );
}

export default ARPhotorealDiorama;
