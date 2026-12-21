// Georeferenced street-map ground for human-scale mode.
//
// Lays real slippy-map raster tiles flat on the ground, positioned via
// the SAME meter projection the buildings use, so the footprints sit on
// their actual streets (with road names / labels from the basemap).
//
// Source: Mapbox Streets when REACT_APP_MAPBOX_TOKEN is set (best
// cartography), otherwise Carto Voyager (free, no key, CORS-enabled) so
// it works out of the box. Both share the standard XYZ tile grid, so the
// geometry math below is identical for either.

import { useEffect, useMemo, useState } from "react";
import * as THREE from "three";
import { METERS_PER_DEGREE_LAT } from "../../utils/projection";

const MAPBOX_TOKEN = process.env.REACT_APP_MAPBOX_TOKEN;
const EARTH_CIRCUMFERENCE_M = 40075016.686;

function tileUrl(z, x, y) {
  // DARK basemap styles (Mapbox dark-v11 / Carto dark_all) so the ground
  // reads dark -- not a white slab -- while still printing street names in
  // light text. Both carry labels baked into the raster.
  if (MAPBOX_TOKEN) {
    return `https://api.mapbox.com/styles/v1/mapbox/dark-v11/tiles/512/${z}/${x}/${y}?access_token=${MAPBOX_TOKEN}`;
  }
  return `https://basemaps.cartocdn.com/rastertiles/dark_all/${z}/${x}/${y}.png`;
}

// Web-Mercator tile helpers.
function lngLatToTile(lng, lat, z) {
  const n = 2 ** z;
  const x = Math.floor(((lng + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2) * n
  );
  return { x, y };
}

function tileBounds(x, y, z) {
  const n = 2 ** z;
  const lng1 = (x / n) * 360 - 180;
  const lng2 = ((x + 1) / n) * 360 - 180;
  const lat1 = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI;
  const lat2 =
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n))) * 180) / Math.PI;
  return { minLng: lng1, maxLng: lng2, maxLat: lat1, minLat: lat2 };
}

// One tile: loads its texture async (cross-origin) and lays it flat. The
// plane lies in X/Y then rotates -90° about X so the image's north edge
// maps to world -z (matching the projector's lat -> -z convention).
function MapTile({ url, position, width, height }) {
  const [tex, setTex] = useState(null);

  useEffect(() => {
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin("anonymous");
    let alive = true;
    loader.load(
      url,
      (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = 4;
        if (alive) setTex(t);
        else t.dispose();
      },
      undefined,
      () => {}
    );
    return () => {
      alive = false;
    };
  }, [url]);

  useEffect(() => () => tex?.dispose(), [tex]);

  if (!tex) return null;
  return (
    <mesh
      position={position}
      rotation={[-Math.PI / 2, 0, 0]}
      raycast={() => null}
    >
      <planeGeometry args={[width, height]} />
      {/* Mostly opaque: the dark basemap IS the street surface now, so we
          want its roads + names to read clearly over the asphalt ground. */}
      <meshBasicMaterial map={tex} transparent opacity={0.92} depthWrite={false} />
    </mesh>
  );
}

/**
 * Renders the basemap tiles covering `extent`, each positioned + sized
 * through `project` (the meter projection) so they line up with the
 * buildings. `y` lifts them just above the fallback ground plane.
 */
export default function StreetMapGround({
  extent,
  project,
  y = 0.02,
  maxTiles = 36,
}) {
  const tiles = useMemo(() => {
    if (!extent || !project) return [];
    const { minLng, maxLng, minLat, maxLat, centerLat } = extent;
    const cosLat = Math.cos((centerLat * Math.PI) / 180);
    const spanM = Math.max(
      (maxLng - minLng) * METERS_PER_DEGREE_LAT * cosLat,
      (maxLat - minLat) * METERS_PER_DEGREE_LAT,
      30
    );

    // Pick a zoom so the block spans ~1.5 tiles, clamped to street detail.
    const targetTileM = spanM / 1.5;
    let z = Math.round(
      Math.log2((EARTH_CIRCUMFERENCE_M * cosLat) / targetTileM)
    );
    z = Math.max(14, Math.min(18, z));

    const nw = lngLatToTile(minLng, maxLat, z);
    const se = lngLatToTile(maxLng, minLat, z);
    const x0 = Math.min(nw.x, se.x);
    const x1 = Math.max(nw.x, se.x);
    const y0 = Math.min(nw.y, se.y);
    const y1 = Math.max(nw.y, se.y);

    const out = [];
    for (let tx = x0; tx <= x1 && out.length < maxTiles; tx++) {
      for (let ty = y0; ty <= y1 && out.length < maxTiles; ty++) {
        const tb = tileBounds(tx, ty, z);
        const cLng = (tb.minLng + tb.maxLng) / 2;
        const cLat = (tb.minLat + tb.maxLat) / 2;
        const c = project(cLng, cLat);
        const left = project(tb.minLng, cLat);
        const right = project(tb.maxLng, cLat);
        const top = project(cLng, tb.maxLat);
        const bottom = project(cLng, tb.minLat);
        out.push({
          key: `${z}/${tx}/${ty}`,
          url: tileUrl(z, tx, ty),
          position: [c.x, y, c.z],
          width: Math.abs(right.x - left.x),
          height: Math.abs(bottom.z - top.z),
        });
      }
    }
    return out;
  }, [extent, project, y, maxTiles]);

  if (!tiles.length) return null;
  return (
    <group>
      {tiles.map((t) => (
        <MapTile
          key={t.key}
          url={t.url}
          position={t.position}
          width={t.width}
          height={t.height}
        />
      ))}
    </group>
  );
}
