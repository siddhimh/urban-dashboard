// Building info card — a quiet dossier on the left edge.
//
// The in-scene leader-line caption stays the primary label; this card
// is the "read more" that docks to the side when a building is
// selected. It reads the vector twin's joined MapPLUTO attributes
// (year, floors, class, zoning, FAR) and falls back to the bundled
// sample record when the twin isn't loaded (massing/AR-prep view).
// The capacity line — residfar − builtfar — is the one number that
// matters, so it gets the accent row.

import { useMemo } from "react";
import {
  useOpsStore,
  clearSelection as clearOpsSelection,
} from "../../state/ops-engine";
import { dispatch, useAppStore } from "../../state/app-store";
import { LANDUSE_LABELS } from "../../utils/spatial-colors";
import BuildingPhoto from "./building-photo";

function toTitleCase(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function landuseLabel(code) {
  if (code == null || code === "") return null;
  const key = String(Math.round(+code));
  return LANDUSE_LABELS[key] ?? `Land use ${key}`;
}

function BuildingInfoCard() {
  const ops = useOpsStore();
  const { selectedRecord } = useAppStore();

  // Prefer the twin building (full PLUTO join); fall back to the
  // bundled sample record.
  const info = useMemo(() => {
    const b = ops.selection ? ops.twin?.byBBL.get(ops.selection) : null;
    if (b) {
      return {
        title: toTitleCase(b.address) || "Building",
        lat: b.latitude,
        lng: b.longitude,
        yearbuilt: b.yearbuilt,
        floors: b.numfloors,
        bldgclass: b.bldgclass,
        landuse: landuseLabel(b.landuse),
        zoning: b.zonedist,
        builtfar: b.builtfar,
        residfar: b.residfar,
        capacity: b.capacityFar,
        preserved: ops.preserved.has(b.bbl),
        ghost: ops.ghosts.get(b.bbl) ?? null,
      };
    }
    if (selectedRecord) {
      return {
        title: toTitleCase(selectedRecord.address) || "Building",
        lat: +selectedRecord.latitude,
        lng: +selectedRecord.longitude,
        yearbuilt: +selectedRecord.yearbuilt || null,
        floors: +selectedRecord.numfloors || null,
        bldgclass: selectedRecord.bldgclass ?? null,
        landuse: landuseLabel(selectedRecord.landuse),
        zoning: selectedRecord.zonedist1 ?? null,
        builtfar: null,
        residfar: null,
        capacity: null,
        preserved: false,
        ghost: null,
      };
    }
    return null;
  }, [ops.selection, ops.twin, ops.preserved, ops.ghosts, selectedRecord]);

  if (!info) return null;

  const handleClose = () => {
    clearOpsSelection();
    dispatch({ type: "CLEAR_SELECTION" }, { silent: true });
  };

  const rows = [
    ["Built", info.yearbuilt ? Math.round(info.yearbuilt) : "—"],
    [
      "Floors",
      info.floors
        ? `${Math.round(info.floors)}${
            info.ghost ? ` → ${info.ghost.toFloors} proposed` : ""
          }`
        : "—",
    ],
    ["Class", info.bldgclass ?? "—"],
    ["Use", info.landuse ?? "—"],
    ["Zoning", info.zoning ?? "—"],
    [
      "FAR",
      info.builtfar != null
        ? `${info.builtfar.toFixed(1)} built · ${
            info.residfar != null ? info.residfar.toFixed(1) : "—"
          } allowed`
        : "—",
    ],
  ];

  return (
    <aside className="street-info-card">
      <div className="street-info-photo">
        <BuildingPhoto lat={info.lat} lng={info.lng} alt={info.title} />
      </div>
      <div className="street-info-body">
        <div className="street-info-title">
          {info.title}
          {info.preserved && (
            <span className="street-info-preserved">Preserved</span>
          )}
        </div>
        {rows.map(([k, v]) => (
          <div className="street-info-row" key={k}>
            <span>{k}</span>
            <strong>{v}</strong>
          </div>
        ))}
        {info.capacity != null && (
          <div
            className={`street-info-capacity ${
              info.capacity > 0.05 ? "" : "street-info-capacity-none"
            }`}
          >
            {info.capacity > 0.05
              ? `${info.capacity.toFixed(1)} FAR unused capacity`
              : "Built out — no unused capacity"}
          </div>
        )}
      </div>
      <button
        type="button"
        className="street-info-close"
        onClick={handleClose}
        aria-label="Close building info"
      >
        ×
      </button>
    </aside>
  );
}

export default BuildingInfoCard;
