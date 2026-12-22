// Vector twin loader — the data half of the two-layer architecture.
//
// Google's Photorealistic 3D Tiles are one undifferentiated mesh: no
// building objects, no IDs, no attributes, nothing selectable. So the
// twin is built from open data instead and registered on top of it:
//
//   DOITT Building Footprints (5zhs-2jue)   → real polygons + roof
//     height (feet) + ground elevation + base BBL
//   MapPLUTO (64uk-42ks)                    → per-lot attributes keyed
//     by BBL: yearbuilt, numfloors, bldgclass, bldgarea, builtfar,
//     residfar, commfar …
//
// joined client-side on BBL, for everything within ~200 m of the
// searched address. The result is the ONLY thing operations touch;
// the Google tiles stay pure context.
//
// residfar − builtfar is carried as `capacityFar` — unused development
// capacity, the entire "where could this grow" feature in one
// subtraction.

const FOOTPRINTS_API =
  "https://data.cityofnewyork.us/resource/5zhs-2jue.geojson";
const MAPPLUTO_API = "https://data.cityofnewyork.us/resource/64uk-42ks.json";

export const TWIN_RADIUS_M = 200;

// ── Offline fallback twin ─────────────────────────────────────────
// Some networks (campus / office Wi-Fi) block the NYC open-data hosts
// outright — on those, the assistant would have no buildings to reason
// over and every command would be a silent no-op. This builds a twin
// from the BUNDLED PLUTO sample instead: no real footprints, heights
// from floor counts, FAR ceilings approximated from the zoning
// district — coarser, but fully offline and enough for every ops
// filter to execute deterministically.

// Typical maximum residential FAR by zoning-district prefix. An
// approximation for the offline path only (the live MapPLUTO join
// carries the real residfar); documented so every derived capacity
// number stays reproducible.
const ZONE_FAR = [
  ["R10", 10],
  ["R9", 7.52],
  ["R8", 6.02],
  ["R7", 3.44],
  ["R6", 2.43],
  ["R5", 1.25],
  ["R4", 0.9],
  ["R3", 0.6],
  ["R2", 0.5],
  ["R1", 0.5],
  ["C5", 10],
  ["C6", 10],
  ["C4", 3.4],
  ["C1", 2],
  ["C2", 2],
  ["C3", 0.5],
  ["M", 0],
];

function zoneResidFar(zonedist) {
  const z = String(zonedist ?? "").toUpperCase();
  for (const [prefix, far] of ZONE_FAR) {
    if (z.startsWith(prefix)) return far;
  }
  return 2;
}

export function buildLocalTwin({ records, ids, centerLat, centerLng }) {
  const buildings = [];
  const byBBL = new Map();
  (records ?? []).forEach((r, i) => {
    const lat = +r.latitude;
    const lng = +r.longitude;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    const floors = Math.max(1, Math.round(+r.numfloors || 1));
    const bldgarea = +r.bldgarea || 0;
    const lotarea = +r.lotarea || 0;
    const builtfar = lotarea > 0 && bldgarea > 0 ? bldgarea / lotarea : 0;
    const residfar = zoneResidFar(r.zonedist1);
    const b = {
      bbl: String(ids?.[i] ?? i),
      bin: null,
      footprint: null, // consumers must skip footprint rendering
      centroid: { lat, lng },
      heightM: floors * 3.2,
      groundElevM: 0,
      address: r.address ?? null,
      yearbuilt: +r.yearbuilt || null,
      numfloors: floors,
      bldgclass: r.bldgclass ?? null,
      bldgarea,
      lotarea,
      builtfar: +builtfar.toFixed(2),
      residfar,
      commfar: 0,
      capacityFar: Math.max(0, residfar - builtfar),
      landuse: r.landuse ?? null,
      zonedist: r.zonedist1 ?? null,
      unitsres: +r.unitstotal || null,
      latitude: lat,
      longitude: lng,
    };
    buildings.push(b);
    byBBL.set(b.bbl, b);
  });
  return {
    center: { lat: centerLat, lng: centerLng },
    radiusM: TWIN_RADIUS_M,
    buildings,
    byBBL,
    streetAxisDeg: 0,
    source: "local",
  };
}
const METERS_PER_DEG_LAT = 111320;
const FEET_TO_M = 0.3048;
const METERS_PER_FLOOR = 3.2;

// One twin per rounded center — repeated searches on the same block
// reuse the joined result instead of re-hitting Socrata.
const twinCache = new Map();

function cacheKey(lat, lng, radiusM) {
  return `${lat.toFixed(4)},${lng.toFixed(4)},${radiusM}`;
}

// BBLs arrive as "1000477501", "1000477501.0", or numbers. Normalize
// to a plain digit string so the join never misses on formatting.
export function normalizeBBL(value) {
  if (value == null || value === "") return null;
  const s = String(value).trim().replace(/\.0+$/, "");
  return /^\d{10}$/.test(s) ? s : s.replace(/\D/g, "") || null;
}

function toNum(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function outerRings(geometry) {
  if (!geometry) return [];
  if (geometry.type === "Polygon") return [geometry.coordinates[0]];
  if (geometry.type === "MultiPolygon") {
    return geometry.coordinates.map((poly) => poly[0]).filter(Boolean);
  }
  return [];
}

function ringCentroid(ring) {
  let x = 0;
  let y = 0;
  for (const [lng, lat] of ring) {
    x += lng;
    y += lat;
  }
  return ring.length ? { lng: x / ring.length, lat: y / ring.length } : null;
}

async function fetchFootprints(lat, lng, radiusM, signal) {
  const params = new URLSearchParams({
    $where: `within_circle(the_geom, ${lat}, ${lng}, ${radiusM})`,
    $select: "the_geom,height_roof,ground_elevation,bin,base_bbl",
    $limit: "3000",
  });
  const res = await fetch(`${FOOTPRINTS_API}?${params}`, { signal });
  if (!res.ok) throw new Error(`Footprints API ${res.status}`);
  const json = await res.json();
  return Array.isArray(json?.features) ? json.features : [];
}

async function fetchPluto(lat, lng, radiusM, signal) {
  const dLat = radiusM / METERS_PER_DEG_LAT;
  const dLng = dLat / Math.cos((lat * Math.PI) / 180);
  // Margin so lots whose PLUTO point sits just outside the disc still
  // join to a footprint that pokes into it.
  const m = 1.3;
  const params = new URLSearchParams({
    $where:
      `latitude between ${lat - dLat * m} and ${lat + dLat * m}` +
      ` AND longitude between ${lng - dLng * m} and ${lng + dLng * m}`,
    $select:
      "bbl,address,yearbuilt,numfloors,bldgclass,bldgarea,lotarea," +
      "builtfar,residfar,commfar,landuse,zonedist1,unitsres,latitude,longitude",
    $limit: "2000",
  });
  const res = await fetch(`${MAPPLUTO_API}?${params}`, { signal });
  if (!res.ok) throw new Error(`MapPLUTO API ${res.status}`);
  const rows = await res.json();
  return Array.isArray(rows) ? rows : [];
}

// Dominant footprint-edge azimuth near the center = the street axis.
// Buildings face their street, so the length-weighted mode of edge
// bearings (folded onto 0–180°) is a robust street heading without
// fetching any road data. Returns degrees clockwise from north.
function estimateStreetAxis(buildings, center) {
  const bins = new Array(36).fill(0); // 5° buckets over 0–180
  const cosLat = Math.cos((center.lat * Math.PI) / 180);
  for (const b of buildings) {
    const c = b.centroid;
    const dx = (c.lng - center.lng) * cosLat;
    const dy = c.lat - center.lat;
    const distM = Math.hypot(dx, dy) * METERS_PER_DEG_LAT;
    if (distM > 120) continue; // near the camera subject only
    for (const ring of outerRings(b.footprint)) {
      for (let i = 1; i < ring.length; i++) {
        const ex = (ring[i][0] - ring[i - 1][0]) * cosLat;
        const ey = ring[i][1] - ring[i - 1][1];
        const len = Math.hypot(ex, ey);
        if (len === 0) continue;
        let deg = (Math.atan2(ex, ey) * 180) / Math.PI; // from north
        deg = ((deg % 180) + 180) % 180;
        bins[Math.floor(deg / 5) % 36] += len;
      }
    }
  }
  let best = 0;
  for (let i = 1; i < bins.length; i++) if (bins[i] > bins[best]) best = i;
  return best * 5 + 2.5;
}

// Load and join the twin for a disc around the searched address.
// Returns { center, radiusM, buildings, byBBL, streetAxisDeg }.
//
// Each building:
//   { bbl, bin, footprint, centroid, heightM, groundElevM,
//     address, yearbuilt, numfloors, bldgclass, bldgarea, lotarea,
//     builtfar, residfar, commfar, capacityFar, landuse, zonedist,
//     unitsres, latitude, longitude }
export async function loadTwin({ lat, lng, radiusM = TWIN_RADIUS_M, signal }) {
  const key = cacheKey(lat, lng, radiusM);
  if (twinCache.has(key)) return twinCache.get(key);

  const [features, plutoRows] = await Promise.all([
    fetchFootprints(lat, lng, radiusM, signal),
    fetchPluto(lat, lng, radiusM, signal).catch(() => []),
  ]);

  const plutoByBBL = new Map();
  for (const row of plutoRows) {
    const bbl = normalizeBBL(row.bbl);
    if (bbl) plutoByBBL.set(bbl, row);
  }

  const byBBL = new Map();
  const buildings = [];
  for (const f of features) {
    const props = f.properties ?? {};
    const bbl = normalizeBBL(props.base_bbl);
    if (!bbl || byBBL.has(bbl)) continue; // one mesh per lot: primary footprint
    const rings = outerRings(f.geometry);
    if (!rings.length) continue;
    const centroid = ringCentroid(rings[0]);
    if (!centroid) continue;

    const pluto = plutoByBBL.get(bbl) ?? {};
    const numfloors = toNum(pluto.numfloors);
    const heightRoofFt = toNum(props.height_roof);
    const heightM =
      heightRoofFt != null
        ? heightRoofFt * FEET_TO_M
        : Math.max(4, (numfloors ?? 2) * METERS_PER_FLOOR);

    const builtfar = toNum(pluto.builtfar);
    const residfar = toNum(pluto.residfar);
    const building = {
      bbl,
      bin: props.bin ?? null,
      footprint: f.geometry,
      centroid,
      heightM,
      groundElevM: (toNum(props.ground_elevation) ?? 0) * FEET_TO_M,
      address: pluto.address ?? null,
      yearbuilt: toNum(pluto.yearbuilt),
      numfloors,
      bldgclass: pluto.bldgclass ?? null,
      bldgarea: toNum(pluto.bldgarea),
      lotarea: toNum(pluto.lotarea),
      builtfar,
      residfar,
      commfar: toNum(pluto.commfar),
      capacityFar:
        residfar != null && builtfar != null
          ? Math.max(0, residfar - builtfar)
          : null,
      landuse: toNum(pluto.landuse),
      zonedist: pluto.zonedist1 ?? null,
      unitsres: toNum(pluto.unitsres),
      latitude: toNum(pluto.latitude) ?? centroid.lat,
      longitude: toNum(pluto.longitude) ?? centroid.lng,
    };
    byBBL.set(bbl, building);
    buildings.push(building);
  }

  const center = { lat, lng };
  const twin = {
    center,
    radiusM,
    buildings,
    byBBL,
    streetAxisDeg: estimateStreetAxis(buildings, center),
  };
  twinCache.set(key, twin);
  return twin;
}
