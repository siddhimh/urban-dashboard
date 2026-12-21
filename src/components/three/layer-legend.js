// Legend for the active data layer. In the planning-studio layout it
// renders INLINE inside the Current Block panel (pass inline), not as a
// floating overlay. Supports both ramp layers (age/height/open) and the
// categorical Land Use layer.

import { useMemo } from "react";
import { getLayerMeta } from "../../utils/spatial-colors";

const SAMPLES = 8;

function fmtRange(v, unit) {
  if (!Number.isFinite(v)) return "—";
  if (unit === "year built") return Math.round(v).toString();
  if (unit === "floors") return Math.round(v).toString();
  if (unit === "sqft") {
    if (v >= 1000) return `${Math.round(v / 100) / 10}k`;
    return Math.round(v).toString();
  }
  if (unit === "% of lot unbuilt") return `${Math.round(v)}%`;
  return Math.round(v).toString();
}

function LayerLegend({ layerMode = "neutral", stats, inline = false }) {
  const meta = useMemo(
    () => getLayerMeta(layerMode, stats),
    [layerMode, stats]
  );

  if (layerMode === "neutral") return null;
  if (!meta.ramp && !meta.categories) return null;

  const className = inline
    ? "spatial-layer-legend spatial-layer-legend-inline"
    : "spatial-layer-legend";

  // Categorical (Land Use): swatch list instead of a ramp.
  if (meta.categories) {
    return (
      <div className={className}>
        <div className="spatial-layer-legend-label">
          <span>{meta.label}</span>
        </div>
        <div className="spatial-layer-legend-cats">
          {meta.categories.map((c) => (
            <div key={c.code} className="spatial-layer-legend-cat">
              <span
                className="spatial-layer-legend-swatch"
                style={{ background: c.color }}
              />
              {c.label}
            </div>
          ))}
        </div>
      </div>
    );
  }

  const stops = [];
  for (let i = 0; i < SAMPLES; i++) {
    const t = i / (SAMPLES - 1);
    stops.push(meta.ramp(t));
  }

  return (
    <div className={className}>
      <div className="spatial-layer-legend-label">
        <span>{meta.label}</span>
        <span className="spatial-layer-legend-unit">{meta.unit}</span>
      </div>
      <div
        className="spatial-layer-legend-ramp"
        style={{
          backgroundImage: `linear-gradient(to right, ${stops.join(", ")})`,
        }}
      />
      <div className="spatial-layer-legend-range">
        <span>{fmtRange(meta.lo, meta.unit)}</span>
        <span>{fmtRange(meta.hi, meta.unit)}</span>
      </div>
    </div>
  );
}

export default LayerLegend;
