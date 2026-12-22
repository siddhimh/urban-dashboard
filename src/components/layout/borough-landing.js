// Landing state (journey step 0+1 merged, user requirement 2026-08-03):
// product name, one-line description, "Manhattan", and a search bar for
// streets/addresses in Manhattan. Picking a result loads the Manhattan
// slice and flies straight there; clicking "Manhattan" enters without a
// search.

import { useCallback, useMemo, useRef, useState } from "react";
import { dispatch, getRecordId } from "../../state/app-store";
import { getGeoExtent } from "../../utils/projection";
import { searchAddresses, geocodeStreets } from "../../utils/search-index";
import "./spatial-twin.css";

const MIN_QUERY = 2;

function BoroughLanding({ data = [], loading = false }) {
  // Local Manhattan slice: the store's boroughData doesn't exist until a
  // borough is chosen, and choosing one leaves this screen — so the
  // landing search runs on its own filter of the same rows. Filter
  // preserves order, so indexes here match the store's ids after entry.
  const mnData = useMemo(
    () =>
      data.filter((d) => String(d.borough ?? "").toUpperCase() === "MN"),
    [data]
  );
  const extent = useMemo(
    () => (mnData.length ? getGeoExtent(mnData) : null),
    [mnData]
  );

  const [query, setQuery] = useState("");
  const [addressHits, setAddressHits] = useState([]);
  const [streetHits, setStreetHits] = useState([]);
  const [streetStatus, setStreetStatus] = useState("idle");
  const abortRef = useRef(null);

  const handleChange = useCallback(
    (value) => {
      setQuery(value);
      setStreetHits([]);
      setStreetStatus("idle");
      setAddressHits(
        value.trim().length >= MIN_QUERY
          ? searchAddresses(mnData, value, 8)
          : []
      );
    },
    [mnData]
  );

  const enterManhattan = useCallback(() => {
    dispatch({ type: "SET_BOROUGH", payload: { borough: "MN" } });
  }, []);

  const pickBuilding = useCallback((hit) => {
    const { record, index } = hit;
    dispatch({ type: "SET_BOROUGH", payload: { borough: "MN" } });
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
  }, []);

  const pickStreet = useCallback((place) => {
    dispatch({ type: "SET_BOROUGH", payload: { borough: "MN" } });
    dispatch({
      type: "FLY_TO",
      payload: { lat: place.lat, lng: place.lng, label: place.label, distance: 4 },
    });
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
      if (e.key === "Enter") {
        if (addressHits.length) pickBuilding(addressHits[0]);
        else searchStreets();
      }
    },
    [addressHits, pickBuilding, searchStreets]
  );

  const trimmedLen = query.trim().length;
  const open = trimmedLen >= 1;
  const belowMin = trimmedLen >= 1 && trimmedLen < MIN_QUERY;

  return (
    <div className="borough-landing">
      <div className="borough-landing-inner">
        <h1>Spatial Futures</h1>
        <span className="borough-landing-bar" />
        <p>
          Turning spatial goals into comparable urban design scenarios for
          planners to explore
        </p>

        <button
          type="button"
          className="borough-landing-choose"
          onClick={enterManhattan}
          disabled={loading || !mnData.length}
          title="Open the Manhattan model"
        >
          Manhattan
        </button>

        <div className="borough-landing-search">
          <input
            type="search"
            className="spatial-search-input"
            placeholder="Search a street or address in Manhattan…"
            value={query}
            spellCheck={false}
            disabled={loading || !mnData.length}
            onChange={(e) => handleChange(e.target.value)}
            onKeyDown={handleKeyDown}
            aria-label="Search a street or address in Manhattan"
          />

          {open && (
            <div className="spatial-search-results">
              {belowMin && (
                <div className="spatial-search-note">
                  Keep typing...
                </div>
              )}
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
                    {hit.record.numfloors || "?"} fl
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
                  <span className="spatial-search-result-label">
                    {place.label}
                  </span>
                  <span className="spatial-search-result-meta">
                    {place.type}
                  </span>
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
              {streetStatus === "idle" && !addressHits.length && !belowMin && (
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
                  Search streets on the map ↵
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default BoroughLanding;
