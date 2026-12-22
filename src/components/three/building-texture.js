// Shared procedural facade texture so every building reads as an actual
// building (a window grid) and they all share the SAME look regardless
// of distance -- generated once on a canvas, cached, and reused.

import * as THREE from "three";

// Returns a FRESH texture each call (no shared cache) so callers can set
// their own repeat without clobbering each other -- and so we never rely
// on CanvasTexture.clone(), which was leaving box facades un-uploaded
// (black) in the headset.
export function getBuildingTexture() {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  // Facade base. Kept bright (no dark tones) so an UNLIT building never
  // reads as black -- the material shows these colors verbatim from every
  // angle/position, with no lighting or shadow to darken them.
  ctx.fillStyle = "#b9c8d8";
  ctx.fillRect(0, 0, size, size);

  // Window grid.
  const cols = 8;
  const rows = 8;
  const gap = 6;
  const cw = (size - gap * (cols + 1)) / cols;
  const ch = (size - gap * (rows + 1)) / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      // Deterministic-ish lit/unlit mix for a city-at-dusk look.
      const lit = (r * 7 + c * 3) % 5 < 2;
      ctx.fillStyle = lit ? "#ffffff" : "#94a6b8";
      ctx.fillRect(
        gap + c * (cw + gap),
        gap + r * (ch + gap),
        cw,
        ch
      );
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
