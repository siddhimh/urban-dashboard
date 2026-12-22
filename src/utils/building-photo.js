// Real building photos via the Google Street View Static API (Tier 2
// "actual view" from the plan). The key is HTTP-referrer-restricted in
// Google Cloud, so shipping it in the bundle is safe by design.
//
// Flow per building: hit the (free) metadata endpoint first to learn
// whether imagery exists near the coordinates; only when status is OK
// return the billable image URL. Results are memoized per rounded
// coordinate so re-clicking a building never re-queries.

const KEY = process.env.REACT_APP_GOOGLE_MAPS_KEY;
const BASE = "https://maps.googleapis.com/maps/api/streetview";

// How far (meters) a panorama may be from the building before we call
// it "no photo" — keeps us from showing the wrong block.
const SEARCH_RADIUS_M = 60;

export function hasPhotoKey() {
  return !!KEY;
}

const cache = new Map();

// Resolve a Street View image URL for a lat/lng, or null when there is
// no nearby imagery / no key / a network failure. Never throws.
export async function getStreetViewPhoto(lat, lng, { size = "240x240" } = {}) {
  if (!KEY || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const cacheKey = `${lat.toFixed(5)},${lng.toFixed(5)}|${size}`;
  if (cache.has(cacheKey)) return cache.get(cacheKey);

  const location = `${lat},${lng}`;
  const params = `location=${encodeURIComponent(location)}&radius=${SEARCH_RADIUS_M}&source=outdoor&key=${KEY}`;

  let url = null;
  try {
    const res = await fetch(`${BASE}/metadata?${params}`);
    if (res.ok) {
      const meta = await res.json();
      if (meta.status === "OK") {
        url = `${BASE}?size=${size}&fov=80&${params}`;
      }
    }
  } catch {
    // Offline / blocked — treat as "no photo", the icon fallback shows.
  }

  cache.set(cacheKey, url);
  return url;
}
