// Session memo — an account of an embodied session, not a chat log.
//
// One page: what changed and why, which principle the user taught the
// system and how they corrected it, what the proposal protects, what
// it costs in approximate units and floor area, where the user stood,
// what they kept returning to, and what remains unresolved. This is
// the artifact that proves the system modelled the USER, not just
// executed commands.
//
// All numbers are computed locally from PLUTO fields — the memo never
// contains a figure the client can't reproduce.

import { getState as getAppState, getRecordId } from "./app-store";
import { getProposals } from "../components/three/scenario-store";
import { getEvidenceState } from "./evidence-store";
import { getIntentState } from "./intent-engine";

const SQFT_TO_M2 = 0.0929;
const M2_PER_UNIT = 85; // rough NYC dwelling-unit average, stated as rough

function recordsById() {
  const app = getAppState();
  const byId = new Map();
  app.boroughData.forEach((r, i) => byId.set(getRecordId(r, i), r));
  return byId;
}

function shortAddress(record, fallback = "an unnamed lot") {
  const a = String(record?.address ?? "").toLowerCase();
  return a ? a.replace(/\b\w/g, (c) => c.toUpperCase()) : fallback;
}

function fmtInt(n) {
  return Math.round(n).toLocaleString("en-US");
}

// Approximate per-floor plate from PLUTO: total building area over
// floors. Missing data falls back to a modest rowhouse plate.
function floorPlateM2(record) {
  const area = +record?.bldgarea || 0;
  const floors = Math.max(1, Math.round(+record?.numfloors || 1));
  const plate = area > 0 ? (area / floors) * SQFT_TO_M2 : 180;
  return Math.min(plate, 4000);
}

// Standing positions → compass-quadrant time split. North = −z in the
// shared projection.
function describePositions(positions) {
  if (positions.length < 2) return null;
  const counts = { north: 0, south: 0, east: 0, west: 0 };
  for (const { pos } of positions) {
    const [x, z] = pos;
    if (Math.abs(x) >= Math.abs(z)) counts[x >= 0 ? "east" : "west"]++;
    else counts[z >= 0 ? "south" : "north"]++;
  }
  const total = positions.length;
  const ranked = Object.entries(counts)
    .filter(([, c]) => c > 0)
    .sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return null;
  const [side, c] = ranked[0];
  const share = c / total;
  const sides = ranked.length;
  return (
    `You viewed the model from ${sides} side${sides > 1 ? "s" : ""}, ` +
    `spending about ${Math.round(share * 100)}% of the session on the ` +
    `${side} side` +
    (ranked.length > 1 && ranked[ranked.length - 1][1] / total < 0.1
      ? ` and almost none on the ${ranked[ranked.length - 1][0]}`
      : "") +
    `.`
  );
}

export function buildMemo() {
  const app = getAppState();
  const evidence = getEvidenceState();
  const intent = getIntentState();
  const proposals = getProposals();
  const byId = recordsById();

  const date = new Date();
  const lines = [];
  const push = (s = "") => lines.push(s);

  push(`# Spatial Futures — session memo`);
  push();
  push(
    `${app.selectedCluster?.summary?.tallest?.address ? shortAddress({ address: app.selectedCluster.summary.tallest.address }) + ", " : ""}` +
      `${app.borough ? `${app.borough}, ` : ""}New York — ` +
      date.toLocaleString("en-US", { dateStyle: "long", timeStyle: "short" })
  );
  push();

  // ── What changed ────────────────────────────────────────────────
  let lowered = 0;
  let raised = 0;
  let areaRemovedM2 = 0;
  let areaAddedM2 = 0;
  const changes = [];
  for (const [id, prop] of proposals.entries()) {
    const rec = byId.get(id);
    if (!rec) continue;
    const orig = Math.max(1, Math.round(+rec.numfloors || 1));
    const delta = prop.proposedFloors - orig;
    if (delta === 0) continue;
    const plate = floorPlateM2(rec);
    if (delta < 0) {
      lowered++;
      areaRemovedM2 += -delta * plate;
    } else {
      raised++;
      areaAddedM2 += delta * plate;
    }
    changes.push({ rec, orig, to: prop.proposedFloors, delta });
  }

  push(`## What changed`);
  push();
  if (!changes.length) {
    push(`No massing was changed this session.`);
  } else {
    if (lowered) {
      const floors = changes.filter((c) => c.delta < 0).map((c) => c.to);
      const typical = floors.sort((a, b) => a - b)[floors.length >> 1];
      push(
        `${lowered} building${lowered > 1 ? "s were" : " was"} brought down, ` +
          `settling around ${typical} storeys — roughly ${fmtInt(
            areaRemovedM2
          )} m² of floor area (~${fmtInt(
            areaRemovedM2 / M2_PER_UNIT
          )} units) traded away, at rough NYC averages.`
      );
    }
    if (raised) {
      push(
        `${raised} building${raised > 1 ? "s" : ""} gained height — about ` +
          `${fmtInt(areaAddedM2)} m² (~${fmtInt(areaAddedM2 / M2_PER_UNIT)} units) added.`
      );
    }
    const sample = changes.slice(0, 6);
    push();
    for (const c of sample) {
      push(
        `- ${shortAddress(c.rec)} — ${c.orig} → ${c.to} storeys (${
          c.delta > 0 ? "+" : ""
        }${c.delta})`
      );
    }
    if (changes.length > sample.length) {
      push(`- …and ${changes.length - sample.length} more`);
    }
  }
  push();

  // ── The principle taught ────────────────────────────────────────
  push(`## What you taught it`);
  push();
  if (!evidence.rules.length) {
    push(
      `No rule was generalised this session — every change stayed exactly ` +
        `where your hands put it.`
    );
  } else {
    for (const r of evidence.rules) {
      push(
        `- **${r.principle}** (stated with ${Math.round(
          (r.confidence ?? 0.5) * 100
        )}% confidence, ${r.source === "user-disambiguated" ? "confirmed by you pointing" : r.source === "user-corrected" ? "arrived at through your correction" : "accepted as offered"}) — applied to ${r.appliedIds.length} lots` +
          (r.floors?.absolute ? ` at about ${r.floors.absolute} storeys` : "") +
          `.`
      );
      for (const c of r.corrections) {
        push(`  - corrected: “${c.text}” → ${c.principle ?? "revised reading"}`);
      }
    }
  }
  push();

  if (evidence.constraints.length) {
    push(`## Constraints you stated in passing`);
    push();
    for (const c of evidence.constraints) push(`- “${c.text}”`);
    push();
  }

  // ── What the proposal protects ──────────────────────────────────
  const preserved = (app.preservedIds ?? [])
    .map((id) => byId.get(id))
    .filter(Boolean);
  if (preserved.length) {
    push(`## What it protects`);
    push();
    const years = preserved
      .map((r) => +r.yearbuilt)
      .filter((y) => Number.isFinite(y) && y > 1800);
    const oldest = years.length ? Math.min(...years) : null;
    push(
      `${preserved.length} building${preserved.length > 1 ? "s are" : " is"} locked against change` +
        (oldest ? `, the oldest from ${oldest}` : "") +
        `.`
    );
    push();
  }

  // ── Where you stood, what you returned to ──────────────────────
  push(`## How you moved`);
  push();
  const posLine = describePositions(evidence.positions);
  if (posLine) push(posLine);

  const dwellTop = [...evidence.dwellMs.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .filter(([, ms]) => ms > 3000);
  if (dwellTop.length) {
    const [topId, topMs] = dwellTop[0];
    const visits = evidence.visits.get(topId) ?? 1;
    push(
      `You kept coming back to ${shortAddress(byId.get(topId))} — ` +
        `${visits} separate look${visits > 1 ? "s" : ""}, about ${Math.round(
          topMs / 1000
        )} seconds in total.` +
        (dwellTop[1]
          ? ` ${shortAddress(byId.get(dwellTop[1][0]))} held your attention next.`
          : "")
    );
  }
  if (!posLine && !dwellTop.length) {
    push(`Not enough movement was recorded to say anything honest here.`);
  }
  push();

  // ── Unresolved ─────────────────────────────────────────────────
  push(`## Unresolved`);
  push();
  const unresolved = [];
  if (intent.status === "asking") {
    unresolved.push(
      `An open question: the last gesture could still be read two ways — it was never answered.`
    );
  }
  if (intent.status === "proposed") {
    unresolved.push(
      `A pending offer: “${intent.say}” — never accepted or declined.`
    );
  }
  for (const d of evidence.declined) {
    unresolved.push(
      `You declined to generalise ${d.principle ? `“${d.principle}”` : "one inference"} — those edits remain one-off.`
    );
  }
  const lowConf = evidence.rules.filter((r) => (r.confidence ?? 1) < 0.55);
  for (const r of lowConf) {
    unresolved.push(
      `“${r.principle}” rests on thin evidence — one more demonstration would firm it up.`
    );
  }
  if (!unresolved.length) push(`Nothing left hanging.`);
  else for (const u of unresolved) push(`- ${u}`);
  push();

  push(`---`);
  push(
    `*${evidence.episodeCount} physical gesture episode${
      evidence.episodeCount === 1 ? "" : "s"
    }, ${evidence.positions.length} standing positions sampled. All figures ` +
      `derived client-side from MapPLUTO; unit counts assume ~${M2_PER_UNIT} m² ` +
      `per dwelling and are indicative only.*`
  );

  return lines.join("\n");
}

export function downloadMemo() {
  const text = buildMemo();
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `spatial-futures-memo-${new Date()
    .toISOString()
    .slice(0, 16)
    .replace(/[T:]/g, "-")}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return text;
}
