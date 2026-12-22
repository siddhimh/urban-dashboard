// Place search for the entry flow (plan journey step 1).
//
// Two backends, both cheap:
//   - searchAddresses: client-side fuzzy match over the PLUTO `address`
//     column of the active borough slice (≤5k rows — a linear scan per
//     keystroke is well under a millisecond).
//   - geocodeStreets: Nominatim, bounded to the borough's bbox, for
//     street / landmark names that aren't building addresses.
//
// Pure functions + one fetch; no React, no three.

// PLUTO addresses are uppercase and unabbreviated ("350 5 AVENUE").
// Normalize queries the same way so "350 5th Ave" matches.
const ABBREVIATIONS = new Map([
  ["AVE", "AVENUE"],
  ["AV", "AVENUE"],
  ["ST", "STREET"],
  ["STR", "STREET"],
  ["BLVD", "BOULEVARD"],
  ["RD", "ROAD"],
  ["DR", "DRIVE"],
  ["PL", "PLACE"],
  ["LN", "LANE"],
  ["CT", "COURT"],
  ["TER", "TERRACE"],
  ["PKWY", "PARKWAY"],
  ["HWY", "HIGHWAY"],
  ["SQ", "SQUARE"],
  ["E", "EAST"],
  ["W", "WEST"],
  ["N", "NORTH"],
  ["S", "SOUTH"],
]);

export function normalizeAddressQuery(query) {
  return String(query ?? "")
    .toUpperCase()
    .replace(/[.,#]/g, " ")
    .replace(/\b(\d+)(ST|ND|RD|TH)\b/g, "$1") // 5TH → 5
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => ABBREVIATIONS.get(tok) ?? tok)
    .join(" ");
}

// Score one address against a normalized query. 0 = no match.
function scoreAddress(address, normQuery, queryTokens) {
  if (!address) return 0;
  if (address === normQuery) return 1000;
  let score = 0;
  if (address.startsWith(normQuery)) score += 400;
  else if (address.includes(normQuery)) score += 200;

  // Token coverage: every query token should appear somewhere.
  let covered = 0;
  for (const tok of queryTokens) {
    if (address.includes(tok)) covered++;
  }
  if (covered < queryTokens.length && score === 0) return 0;
  score += covered * 60;
  // Prefer shorter (more exact) addresses among equal coverage.
  score -= Math.min(address.length, 60) * 0.5;
  return score;
}

// Fuzzy-match `query` against the borough slice. Returns up to `limit`
// results: [{ record, index, score }] — `index` is the record's position
// in `data`, which is also its selection id (see app-store getRecordId).
export function searchAddresses(data, query, limit = 8) {
  const normQuery = normalizeAddressQuery(query);
  if (normQuery.length < 2) return [];
  const queryTokens = normQuery.split(" ");

  const results = [];
  for (let i = 0; i < data.length; i++) {
    const score = scoreAddress(data[i].address, normQuery, queryTokens);
    if (score > 0) results.push({ record: data[i], index: i, score });
  }
  results.sort((a, b) => b.score - a.score);
  return results.slice(0, limit);
}

// Geocode a street / landmark name via Nominatim, bounded to the given
// geo extent (the active borough's bbox) so "Broadway" resolves inside
// the borough instead of anywhere on Earth.
//
// Returns [{ label, lat, lng, type }]. Throws on network failure so the
// caller can show "street search unavailable" (the Quest-offline lesson:
// network-fetched street data fails loud, not silent).
export async function geocodeStreets(query, extent, { limit = 5, signal } = {}) {
  const q = String(query ?? "").trim();
  if (!q || !extent) return [];

  const params = new URLSearchParams({
    format: "jsonv2",
    q,
    limit: String(limit),
    viewbox: [extent.minLng, extent.maxLat, extent.maxLng, extent.minLat].join(","),
    bounded: "1",
  });

  const res = await fetch(
    `https://nominatim.openstreetmap.org/search?${params}`,
    { signal, headers: { Accept: "application/json" } }
  );
  if (!res.ok) throw new Error(`Nominatim ${res.status}`);
  const rows = await res.json();

  return rows
    .map((r) => ({
      label: r.display_name?.split(",").slice(0, 2).join(",") ?? r.name ?? q,
      lat: Number(r.lat),
      lng: Number(r.lon),
      type: r.type ?? r.category ?? "place",
    }))
    .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng));
}
