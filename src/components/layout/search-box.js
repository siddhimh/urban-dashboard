// Entry-flow search (journey step 1): building addresses resolve
// instantly against the borough's PLUTO slice; street / landmark names
// fall through to Nominatim (bounded to the borough bbox). Picking a
// result selects (buildings) and flies the camera there — through the
// same dispatch layer the agent will use.

import { useCallback, useEffect, useRef, useState } from "react";
import { dispatch, getRecordId, useAppStore } from "../../state/app-store";
import { searchAddresses, geocodeStreets } from "../../utils/search-index";

const MIN_QUERY = 3;

function SearchBox() {
  const { boroughData, extent, borough } = useAppStore();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [addressHits, setAddressHits] = useState([]);
  const [streetHits, setStreetHits] = useState([]);
  const [streetStatus, setStreetStatus] = useState("idle"); // idle|loading|error|done
  const abortRef = useRef(null);
  const boxRef = useRef(null);

  // Local address matches update on every keystroke — a linear scan of
  // ≤5k rows is instant.
  useEffect(() => {
    if (query.trim().length < MIN_QUERY) {
      setAddressHits([]);
      setOpen(false);
      return;
    }
    setAddressHits(searchAddresses(boroughData, query, 6));
    setStreetHits([]);
    setStreetStatus("idle");
    setOpen(true);
  }, [query, boroughData]);

  // Reset when the borough changes.
  useEffect(() => {
    setQuery("");
    setOpen(false);
    setAddressHits([]);
    setStreetHits([]);
    setStreetStatus("idle");
  }, [borough]);

  // Close on outside click.
  useEffect(() => {
    const onPointerDown = (e) => {
      if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, []);

  const pickBuilding = useCallback((hit) => {
    const { record, index } = hit;
    dispatch({
      type: "SELECT_BUILDING",
      payload: { record, id: getRecordId(record, index) },
    });
    dispatch({
      type: "FLY_TO",
      payload: {
        lat: record.latitude,
        lng: record.longitude,
        label: record.address,
        distance: 3.5,
      },
    });
    setQuery(record.address);
    setOpen(false);
  }, []);

  const pickStreet = useCallback((place) => {
    dispatch({
      type: "FLY_TO",
      payload: {
        lat: place.lat,
        lng: place.lng,
        label: place.label,
        distance: 4,
      },
    });
    setQuery(place.label);
    setOpen(false);
  }, []);

  const searchStreets = useCallback(async () => {
    if (!extent || query.trim().length < MIN_QUERY) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setStreetStatus("loading");
    try {
      const places = await geocodeStreets(query, extent, {
        limit: 5,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setStreetHits(places);
      setStreetStatus("done");
    } catch (err) {
      if (controller.signal.aborted) return;
      console.warn("street search failed", err);
      setStreetStatus("error");
    }
  }, [query, extent]);

  const handleKeyDown = useCallback(
    (e) => {
      if (e.key === "Escape") {
        setOpen(false);
        e.currentTarget.blur();
        return;
      }
      if (e.key === "Enter") {
        if (addressHits.length) pickBuilding(addressHits[0]);
        else searchStreets();
      }
    },
    [addressHits, pickBuilding, searchStreets]
  );

  return (
    <div className="spatial-search" ref={boxRef}>
      <input
        type="search"
        className="spatial-search-input"
        placeholder="Search address or street…"
        value={query}
        spellCheck={false}
        onChange={(e) => setQuery(e.target.value)}
        onFocus={() => query.trim().length >= MIN_QUERY && setOpen(true)}
        onKeyDown={handleKeyDown}
        aria-label="Search address or street"
      />

      {open && (
        <div className="spatial-search-results">
          {addressHits.map((hit) => (
            <button
              key={hit.index}
              type="button"
              className="spatial-search-result"
              onClick={() => pickBuilding(hit)}
            >
              <span className="spatial-search-result-label">
                {hit.record.address}
              </span>
              <span className="spatial-search-result-meta">
                {hit.record.numfloors || "?"} fl ·{" "}
                {hit.record.yearbuilt || "n/a"}
              </span>
            </button>
          ))}

          {streetHits.map((place, i) => (
            <button
              key={`street-${i}`}
              type="button"
              className="spatial-search-result"
              onClick={() => pickStreet(place)}
            >
              <span className="spatial-search-result-label">{place.label}</span>
              <span className="spatial-search-result-meta">{place.type}</span>
            </button>
          ))}

          {streetStatus === "loading" && (
            <div className="spatial-search-note">Searching streets…</div>
          )}
          {streetStatus === "error" && (
            <div className="spatial-search-note">
              Street search unavailable (network).
            </div>
          )}
          {streetStatus === "done" && !streetHits.length && (
            <div className="spatial-search-note">No streets found.</div>
          )}
          {streetStatus === "idle" && !addressHits.length && (
            <div className="spatial-search-note">
              No matching addresses. Press Enter to search streets.
            </div>
          )}
          {streetStatus === "idle" && addressHits.length > 0 && (
            <button
              type="button"
              className="spatial-search-result spatial-search-more"
              onClick={searchStreets}
            >
              Search streets &amp; places on the map ↵
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default SearchBox;
