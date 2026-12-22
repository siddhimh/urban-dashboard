// Tool-style command registry over the app store (plan §7).
//
// Each command is a thin, named wrapper over dispatch() — the SAME
// dispatch the toolbars use. Today they're fired from the hidden debug
// console; in Phase 4 these become the AI agent's tools verbatim, which
// is why every command:
//
//   - takes plain-JSON-able args,
//   - returns a short result STRING (a future tool_result),
//   - throws with a human-readable message on bad input.
//
// Commands never touch Three.js. They read store state, compute, and
// dispatch typed actions; the scene reacts through props as always.

import {
  dispatch,
  getState,
  getRecordId,
  boroughLabel,
  BOROUGHS,
} from "./app-store";
import { buildCluster } from "../components/three/cluster-controller";
import { searchAddresses, geocodeStreets } from "../utils/search-index";
import { DEFAULT_CLUSTER_RADIUS } from "../components/three/levitating-scene";

function requireBoroughData() {
  const s = getState();
  if (!s.borough || !s.boroughData.length) {
    throw new Error("No borough loaded — run set_borough first (MN/BK/QN/BX/SI).");
  }
  return s;
}

function resolveBuilding(query) {
  const s = requireBoroughData();
  const hits = searchAddresses(s.boroughData, query, 1);
  if (!hits.length) {
    throw new Error(`No building matching "${query}" in ${boroughLabel(s.borough)}.`);
  }
  return hits[0]; // { record, index, score }
}

function selectAndFly(hit, meta) {
  const { record, index } = hit;
  dispatch(
    { type: "SELECT_BUILDING", payload: { record, id: getRecordId(record, index) } },
    meta
  );
  dispatch(
    {
      type: "FLY_TO",
      payload: {
        lat: record.latitude,
        lng: record.longitude,
        label: record.address,
        distance: 3.5,
      },
    },
    meta
  );
  return record;
}

// name → { description, usage, run(args, meta) → Promise<string> }
export const COMMANDS = {
  set_borough: {
    description: "Load a borough onto the platform",
    usage: "set_borough <MN|BK|QN|BX|SI>",
    run: async ({ borough }, meta) => {
      const code = String(borough ?? "").toUpperCase();
      if (!BOROUGHS.some((b) => b.code === code)) {
        throw new Error(`Unknown borough "${borough}". Use MN, BK, QN, BX or SI.`);
      }
      dispatch({ type: "SET_BOROUGH", payload: { borough: code } }, meta);
      const n = getState().boroughData.length;
      return `Loaded ${boroughLabel(code)} — ${n.toLocaleString()} buildings.`;
    },
  },

  search_place: {
    description: "Search an address (PLUTO) or street (OSM) and fly there",
    usage: "search_place <query>",
    run: async ({ query }, meta) => {
      const s = requireBoroughData();
      const addressHits = searchAddresses(s.boroughData, query, 1);
      if (addressHits.length) {
        const record = selectAndFly(addressHits[0], meta);
        return `Found building: ${record.address}. Flying there.`;
      }
      const places = await geocodeStreets(query, s.extent, { limit: 1 });
      if (!places.length) {
        throw new Error(`Nothing found for "${query}" in ${boroughLabel(s.borough)}.`);
      }
      const p = places[0];
      dispatch(
        {
          type: "FLY_TO",
          payload: { lat: p.lat, lng: p.lng, label: p.label, distance: 4 },
        },
        meta
      );
      return `Found ${p.type}: ${p.label}. Flying there.`;
    },
  },

  fly_to: {
    description: "Fly the camera to coordinates or an address",
    usage: "fly_to <lat> <lng> | fly_to <address>",
    run: async ({ lat, lng, query, distance }, meta) => {
      if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
        requireBoroughData();
        dispatch(
          {
            type: "FLY_TO",
            payload: {
              lat: Number(lat),
              lng: Number(lng),
              label: query ?? "",
              distance: Number(distance) || 4,
            },
          },
          meta
        );
        return `Flying to ${Number(lat).toFixed(4)}, ${Number(lng).toFixed(4)}.`;
      }
      const record = selectAndFly(resolveBuilding(query ?? ""), meta);
      return `Flying to ${record.address}.`;
    },
  },

  select_building: {
    description: "Select a building by address and fly to it",
    usage: "select_building <address>",
    run: async ({ query }, meta) => {
      const record = selectAndFly(resolveBuilding(query), meta);
      return `Selected ${record.address} (${record.numfloors} floors, built ${record.yearbuilt || "n/a"}).`;
    },
  },

  clear_selection: {
    description: "Clear the selected building",
    usage: "clear_selection",
    run: async (_args, meta) => {
      dispatch({ type: "CLEAR_SELECTION" }, meta);
      return "Selection cleared.";
    },
  },

  brush_cluster: {
    description: "Brush a cluster around an address (radius in world units)",
    usage: "brush_cluster <address> [radius]",
    run: async ({ query, radius }, meta) => {
      const s = requireBoroughData();
      const hit = resolveBuilding(query);
      const cluster = buildCluster({
        data: s.boroughData,
        project: s.projector,
        centerRecord: hit.record,
        centerIndex: hit.index,
        radius: Number(radius) || DEFAULT_CLUSTER_RADIUS,
      });
      if (!cluster) throw new Error("Could not build a cluster there.");
      dispatch({ type: "SET_CLUSTER", payload: { cluster } }, meta);
      selectAndFly(hit, meta);
      return `Cluster of ${cluster.ids?.length ?? 0} buildings around ${hit.record.address}.`;
    },
  },

  clear_cluster: {
    description: "Clear the active cluster",
    usage: "clear_cluster",
    run: async (_args, meta) => {
      dispatch({ type: "CLEAR_CLUSTER" }, meta);
      return "Cluster cleared.";
    },
  },

  enter_human_scale: {
    description: "Step into the selected building/cluster at street level",
    usage: "enter_human_scale",
    run: async (_args, meta) => {
      const s = requireBoroughData();
      if (!s.selectedCluster && !s.selectedRecord) {
        throw new Error("Select a building or brush a cluster first.");
      }
      // Single building selected → auto-build a small cluster around it,
      // same behavior as the toolbar's Enter Scale button.
      if (!s.selectedCluster && s.selectedRecord) {
        let centerIndex = s.boroughData.indexOf(s.selectedRecord);
        const cluster = buildCluster({
          data: s.boroughData,
          project: s.projector,
          centerRecord: s.selectedRecord,
          centerIndex,
          radius: 0.5,
        });
        if (cluster) dispatch({ type: "SET_CLUSTER", payload: { cluster } }, meta);
      }
      dispatch({ type: "SET_VIEW_MODE", payload: { viewMode: "human" } }, meta);
      return "Entering human scale.";
    },
  },

  exit_human_scale: {
    description: "Return to the tabletop overview",
    usage: "exit_human_scale",
    run: async (_args, meta) => {
      dispatch({ type: "SET_VIEW_MODE", payload: { viewMode: "tabletop" } }, meta);
      return "Back to tabletop.";
    },
  },

  set_layer: {
    description: "Switch the data layer",
    usage: "set_layer <neutral|age|height|landuse|open|density>",
    run: async ({ layer }, meta) => {
      const id = String(layer ?? "").toLowerCase();
      if (!["neutral", "age", "height", "landuse", "open", "density"].includes(id)) {
        throw new Error(
          `Unknown layer "${layer}". Use neutral, age, height, landuse, open or density.`
        );
      }
      dispatch({ type: "SET_LAYER", payload: { layerMode: id } }, meta);
      return `Layer set to ${id}.`;
    },
  },

  set_tool: {
    description: "Activate a tool",
    usage: "set_tool <none|heightProbe|scenario>",
    run: async ({ tool }, meta) => {
      dispatch({ type: "SET_TOOL", payload: { tool: tool ?? "none" } }, meta);
      return `Tool set to ${tool ?? "none"}.`;
    },
  },
};

// Run a command by name with an args object. Used by the debug console
// now; the Phase-4 agent tool executor will call exactly this.
export async function runCommand(name, args = {}, meta = { source: "console" }) {
  const cmd = COMMANDS[name];
  if (!cmd) {
    throw new Error(
      `Unknown command "${name}". Available: ${Object.keys(COMMANDS).join(", ")}`
    );
  }
  return cmd.run(args ?? {}, meta);
}

// Parse a console line into { name, args }. Two forms:
//   set_layer height              → positional, mapped per-command
//   fly_to {"lat":40.75,"lng":-73.99}   → explicit JSON args
const POSITIONAL_KEYS = {
  set_borough: ["borough"],
  search_place: ["query*"],
  fly_to: ["latOrQuery*"],
  select_building: ["query*"],
  brush_cluster: ["query*", "radius$"],
  set_layer: ["layer"],
  set_tool: ["tool"],
};

export function parseCommandLine(line) {
  const trimmed = String(line ?? "").trim();
  if (!trimmed) return null;
  const [name, ...rest] = trimmed.split(/\s+/);
  const remainder = trimmed.slice(name.length).trim();

  if (remainder.startsWith("{")) {
    return { name, args: JSON.parse(remainder) };
  }

  const spec = POSITIONAL_KEYS[name];
  if (!spec || !remainder) return { name, args: {} };

  // fly_to special case: "fly_to 40.75 -73.99 [dist]" vs "fly_to <address>"
  if (name === "fly_to") {
    if (rest.length >= 2 && Number.isFinite(Number(rest[0])) && Number.isFinite(Number(rest[1]))) {
      return {
        name,
        args: { lat: Number(rest[0]), lng: Number(rest[1]), distance: Number(rest[2]) },
      };
    }
    return { name, args: { query: remainder } };
  }

  const args = {};
  let tokens = [...rest];
  for (const key of spec) {
    if (key.endsWith("*")) {
      // Greedy string — but leave a trailing numeric token for a
      // following numeric key ($) if the spec has one.
      const hasTrailingNumeric =
        spec[spec.length - 1].endsWith("$") &&
        tokens.length > 1 &&
        Number.isFinite(Number(tokens[tokens.length - 1]));
      const take = hasTrailingNumeric ? tokens.slice(0, -1) : tokens;
      args[key.replace(/[*$]/g, "")] = take.join(" ");
      tokens = hasTrailingNumeric ? tokens.slice(-1) : [];
    } else if (key.endsWith("$")) {
      if (tokens.length && Number.isFinite(Number(tokens[0]))) {
        args[key.replace(/[*$]/g, "")] = Number(tokens.shift());
      }
    } else {
      if (tokens.length) args[key] = tokens.shift();
    }
  }
  return { name, args };
}
