# Spatial Futures: current state of the branch

**Branch:** `spatial-twin-prototype`
**Snapshot:** commit `946eeac` ("new changes", 2026-12-21). This commit adds 56 files changed, +14,490 / −1,006 lines, on top of `38e6aeb` (2026-05-29).
**Companion docs:** `docs/spatial-twin-agent-plan.md` (the August plan), `docs/spatial-twin-demo-script.md`, `PROJECT-TECHNICAL-SCRIPT.html/.pdf` (walkthrough of the earlier Levitating City Twin).

> **Note:** this document describes the code as it is. The August plan and demo script describe an earlier direction ("Ask the City"). §7 lists where they no longer match.

---

## 1. Summary

The project has gone through three names:

1. **Levitating City Twin** (May): a WebXR tabletop model of Manhattan.
2. **Ask the City** (planned in early August): an AI planning copilot.
3. **Spatial Futures** (current): the project was repositioned and largely rebuilt under this name.

What Spatial Futures does today:

- You pick a Manhattan street.
- You see it on desktop as a photorealistic 3D view, or in Quest passthrough as a tabletop model.
- You change it in one of two ways:
  - **Talking.** An assistant turns your sentence into a list of deterministic operations.
  - **Pushing buildings down or up with your hands in AR.** An *intent engine* infers why you made the change and offers to apply the same rule along the block.

**Design rule:** the AI only translates and interprets. Client-side code executes every operation and computes every number from PLUTO fields.

## 2. How the branch got here

| When | Framing | What was added |
|---|---|---|
| Mar 2026 | Urban dashboard | 2D D3 dashboard and GitHub Pages hosting (`c1c1ae5` … `0b286cf`) |
| May 2026 | **Levitating City Twin** | `2cdbec5`, `38e6aeb`: WebXR tabletop of about 5k PLUTO buildings, human-scale walk mode, "what-if" scenario ghosting, colour layers |
| 2026-08-02 to 08-03 | **Ask the City** (plan) | Agent plan and demo script. Phase 1 built: central store and command bus, landing page, search, fly-to, debug console |
| 2026-08-05 | **Spatial Futures** (repositioned) | The idea that a gesture is *evidence of design intent*: hand-push, evidence store, intent engine, session memo |
| After 08-05 (not in the plan's decision log) | Spatial Futures | Photoreal desktop view (Google 3D Tiles plus the "vector twin" building layer), ops engine and assistant pill, Cloudflare Worker proxy calling Gemini, AR street model with a wipe plane, AR photoreal diorama, page-two UI redesign |
| 2026-12-21 | Commit | Everything above committed together as `946eeac` |

## 3. What a user experiences today

### Desktop

1. **Landing page** (`borough-landing.js`)
   - Shows the product name, a **Manhattan** button, and a search box for addresses and street names.
   - Addresses are matched against the bundled PLUTO sample. Street and landmark names go to Nominatim.
   - Choosing a result enters Manhattan and flies the camera to it.
   - A deep link with `?borough=MN` skips the landing page.

2. **Page two** (`spatial-twin-view.js`)
   - The 3D view fills the screen. All other controls float on top of it.
   - **Header:** street name, **Memo**, **Change Area**, **Open in AR**.
   - **Renderer choice:**
     - If `REACT_APP_GOOGLE_MAPS_KEY` is set and the browser isn't Quest, the app shows the **photoreal view** (`photoreal-view.js`).
     - Otherwise, or if the photoreal chunk fails to load, it falls back to the **massing scene** (`levitating-scene.js`).
   - The app frames a block around the searched building automatically.
   - **Building info card** (`building-info-card.js`), docked on the left:
     - year, floors, building class, zoning, FAR
     - a Street View photo of the building
     - a highlighted **capacity** row: `residfar − builtfar`
   - **Assistant pill** (`assistant-pill.js`), at the bottom:
     - undo, microphone, a text box, and three suggestions that change after each action
     - the interpreted command appears as editable text
     - a one-line reply appears above the pill and is spoken aloud when you used voice
   - **Current→proposed slider:** appears once a proposal exists.
   - **Intent line** (`intent-line.js`): the desktop view of the gesture loop. Shows the current inference or question, its confidence, and answer buttons.
   - **Memo:** downloads a one-page Markdown account of the session (`session-memo.js`) once something has happened.

### Quest (AR)

- **No photoreal view on Quest.** The Quest browser skips the photoreal view, which is heavy and has crashed the page there before. It loads the massing scene directly.
- **Open in AR:** pinch or pull the trigger to place the street on a real table, about 1.2 m across (`ar-street.js`, `xr-interactions.js`).
  - There are no camera controls; you walk around the model.
  - Push a **wipe plane** through the model with your hand to sweep from current to proposed.
- **Hand push** (`hand-push.js`): put an open hand on a roof and push down or pull up.
  - The building changes height immediately, snapped to whole storeys.
  - The AI's interpretation comes afterwards and never delays the edit.
- **Gaze and position** (`gaze-tracker.js`) are sampled about 4 times a second and stored as context. They never trigger anything by themselves.
- **Intent overlay** (`intent-overlay.js`):
  - When the system asks which reading you meant, each reading's buildings light up in amber or blue, so you can answer by pointing.
  - Before you accept a rule, its generalisation shows as a teal preview massing.
  - A positional audio cue plays at the building being discussed.
- **Voice in AR:** `ARVoiceLoop` uses voice when the browser supports speech recognition. Otherwise in-scene prompt buttons are shown (`AR_PROMPT_SETS` in `levitating-scene.js`). Replies are spoken with `speechSynthesis`.
- **Optional photoreal diorama** (`ar-photoreal-diorama.js`):
  - A toggle, available only with a Maps key.
  - Shows the real block as Google tiles at about 1:200, cut into a square slab, with the vector twin on top.
  - Falls back to massing if it errors.
- **Human scale** (`human-scale-mode.js`): walk the block at real size. It shows:
  - a georeferenced street map on the ground (`street-map-ground.js`)
  - road ribbons and street names from OpenStreetMap's Overpass service (`street-labels.js`)
  - an overhead minimap (`street-minimap.js`)
- **Input debugging:** add `?debugxr` to the URL for an in-headset HUD that shows controller and hand input.

## 4. Architecture

```
            DATA                          STATE (src/state/)                    RENDERING
 ┌────────────────────────┐      ┌───────────────────────────────┐     ┌──────────────────────────┐
 │ public/pluto_3d_sample │─────▶│ app-store                     │────▶│ levitating-scene         │
 │ .csv (bundled PLUTO)   │      │  dispatch(), borough, cluster,│     │  massing / AR / human    │
 └────────────────────────┘      │  selection, flyTo, layers     │     │  ar-street, hand-push,   │
 ┌────────────────────────┐      └───────────────────────────────┘     │  intent-overlay          │
 │ NYC Open Data          │      ┌───────────────────────────────┐     ├──────────────────────────┤
 │  DOITT footprints      │─────▶│ ops-engine                    │────▶│ vector-twin (invisible,  │
 │  MapPLUTO (by BBL)     │ twin │  envelope stack + undo/redo,  │     │  raycastable, has BBLs)  │
 │  via utils/twin-data   │ -data│  highlights, ghosts, dim,     │     ├──────────────────────────┤
 └────────────────────────┘      │  preserve, camera, scrub      │     │ photoreal-view (desktop) │
 ┌────────────────────────┐      └──────────────▲────────────────┘     │ ar-photoreal-diorama     │
 │ Google Photoreal 3D    │─────────────────────┼────────────────────▶│  (context only, no IDs)  │
 │ Tiles (context only)   │                     │                      └──────────────────────────┘
 └────────────────────────┘                     │
                                                │  JSON envelope
  text / voice ──▶ assistant ───────────────────┘
                      │  1. Cloudflare Worker → Gemini 2.5 Flash
                      │  2. local parser   3. demo reel
  hands / gaze ──▶ hand-push, gaze-tracker ──▶ evidence-store ──▶ intent-engine ──▶ scenario-store
                                                       │               │ (worker mode:"infer"
                                                       ▼               │  or local inducer)
                                                 session-memo ◀────────┘
```

### 4.1 Two layers: photographs for context, the vector twin for interaction

Google's Photorealistic 3D Tiles are a single mesh with no building IDs, so nothing in them can be selected. The app therefore stacks two layers:

- **Context layer:** the Google tiles. They look real and are never interactive.
- **Twin layer** (`vector-twin.js`, built by `utils/twin-data.js`):
  - Built from DOITT building footprints (with real roof heights), joined to MapPLUTO on BBL.
  - Covers everything within **200 m** of the searched address.
  - Invisible at rest, but it can be clicked or pinched and every building carries its BBL.
  - Every operation acts on this layer.
- **Derived capacity field:** `capacityFar = residfar − builtfar`. This one subtraction powers the whole "where could this grow" feature.
- **Offline fallback:** if NYC Open Data hasn't responded within **8 s**, `buildLocalTwin()` builds a coarser twin from the bundled sample.
  - Heights come from floor counts.
  - FAR limits are approximated from the zoning-district prefix.
- **Data source indicator:** the headset shows where the twin came from (`live` / `local` / `failed`). A blocked network then looks like a data problem rather than a broken AI.

### 4.2 Loop A: language → operations (`assistant.js` → `ops-engine.js`)

The model returns **one JSON envelope** (`{ ops: [...], say: "one sentence", question?: {...} }`), not a free-form tool loop.

**Operations** (exactly 8):

| Op | Effect |
|---|---|
| `highlight` | Colours buildings that match a PLUTO filter |
| `ghost` | Translucent proposed massing (`floors: {add}` or `{absolute}`) |
| `select` | Selects a building |
| `preserve` | Locks buildings against further change |
| `camera` | Moves the camera: `street`, `opposite`, `overhead` or `orbit` |
| `dim` | Greys out everything outside the filter |
| `revert` | Undoes all, the last change, or a target |
| `annotate` | Adds a text label to a building |

**Filters** test these fields: `yearbuilt`, `numfloors`, `bldgclass`, `bldgarea`, `lotarea`, `builtfar`, `residfar`, `commfar`, `capacity`, `landuse`, `unitsres`, `heightM`.

**Where envelopes come from**, in priority order:

1. The Cloudflare Worker, if `REACT_APP_ASSISTANT_URL` is set.
2. A local parser that handles the phrasings the demo depends on.
3. A five-step **demo reel**, which runs when there is no endpoint or the quota is spent.

**Undo is exact.** The visible state is recomputed from the stack of applied envelopes, so undo removes the last one and recomputes.

**Ambiguity:** if a request is ambiguous ("this building" with nothing selected), the engine applies nothing. It lights two candidates in amber and blue and asks which one you meant. You can answer by tapping or by saying the colour.

### 4.3 Loop B: gesture → inferred principle (`hand-push` → `evidence-store` → `intent-engine`)

1. The hand-push controller records each touch. It captures the building, its PLUTO attributes, the start and end floor, the order, timing and any reversals, where you were standing, and what you looked at beforehand.
2. Once your hands have been out of the model for **1.2 s**, the finished episode is sent for inference. It goes to the Worker (`mode: "infer"`) if one is configured. Otherwise a deterministic local inducer handles it.
3. The inferred principle comes back with a confidence level. Examples: *view corridor*, *light*, *neighbourhood scale*, *unused capacity*.
4. If two readings are about equally likely, the engine asks which you meant instead of guessing.
5. **Accept** applies ghost massing to up to 14 more lots that the engine picks. **Correcting** it ("no, it's about the light") changes the rule and reapplies it, with a visibly different result.
6. Rules, corrections, declined suggestions and constraints you mention in passing all go into session memory. That memory is sent with every assistant request and feeds the downloadable memo.

**Desktop testing without a headset** (dev builds only): `window.__intent.simulate(...)`, `.accept()`, `.correct()`, `.dismiss()` and `.state()`.

### 4.4 Two state systems that coexist

- **`app-store.js` + `commands.js`**
  - The Phase 1 command bus: a `dispatch()` with an activity log, a `useSyncExternalStore` hook, and a registry of tool-style commands.
  - Still drives borough, selection, cluster, fly-to and view mode.
- **`ops-engine.js`**
  - The newer layer that the AI talks to.
  - Handles highlights, ghosts, preserve and the slider.
  - Writes through to `app-store` and `scenario-store` (the "legacy bridge") so the AR massing scene shows the same changes.

## 5. Configuration and services

| Variable | Read by | Enables | If missing |
|---|---|---|---|
| `REACT_APP_GOOGLE_MAPS_KEY` | `photoreal-view`, `ar-photoreal-diorama`, `utils/building-photo`, `spatial-twin-view` | 3D Tiles view and Street View photos | Massing scene only, no photos |
| `REACT_APP_ASSISTANT_URL` | `assistant.js`, `intent-engine.js` | LLM interpretation through the Worker | Local parser, demo reel and local inducer |
| `REACT_APP_MAPBOX_TOKEN` | `street-map-ground.js` | Mapbox basemap in human scale | Free Carto basemap |

**Worker** (`workers/assistant/`):

- A Cloudflare Worker that calls **`gemini-2.5-flash`**.
- Rate-limited to 20 requests per 60 s per IP.
- To deploy:
  1. `npx wrangler secret put GEMINI_KEY`
  2. `npx wrangler deploy`
  3. Put the Worker URL in `.env.local` as `REACT_APP_ASSISTANT_URL`.

**Secrets:**

- `.env` and `.env.local` exist locally and are git-ignored. They are **not** in the commit.
- Every `REACT_APP_*` value is compiled into the public bundle.
  - The Google key is safe only if it is HTTP-referrer-restricted in Google Cloud.
  - The Mapbox token in the bundle is what previously blocked the GitHub Pages deploy.
  - This is why the Gemini key lives only in the Worker.

**Network dependencies at runtime:**

- NYC Open Data (twin)
- Nominatim (search)
- Overpass (street labels)
- Google tiles and Street View
- Carto or Mapbox tiles
- The Worker

Each has a fallback or fails quietly. If streets or names are missing on Quest, the usual cause is that the headset can't reach these hosts, not a styling problem.

**New dependency:** `3d-tiles-renderer@^0.5.0`. It is lazy-loaded so it stays out of the main bundle.

## 6. File map

**New: state** (`src/state/`)
- `app-store.js`: central store and dispatch (Phase 1)
- `commands.js`: tool-style command registry, used only by the debug console
- `ops-engine.js`: deterministic operation engine, undo/redo, slider
- `assistant.js`: language → envelope (Worker / local parser / demo reel)
- `evidence-store.js`: gesture, gaze and dwell records, plus session memory
- `intent-engine.js`: principle induction, questions, generalisation
- `session-memo.js`: Markdown memo export

**New: page UI** (`src/components/layout/`)
- `borough-landing.js`: landing page and search
- `assistant-pill.js`, `intent-line.js`, `building-info-card.js`, `building-photo.js`: floating controls on page two
- `search-box.js`, `debug-console.js`: **not mounted** (see §8)

**New: 3D** (`src/components/three/`)
- `photoreal-view.js`, `vector-twin.js`: desktop two-layer view
- `ar-street.js`, `ar-photoreal-diorama.js`: AR tabletop street, wipe plane, contact shadow, diorama
- `ar-ui.js`: in-headset controls built from WebGL meshes, because browser page elements don't show inside the headset
- `hand-push.js`, `gaze-tracker.js`, `intent-overlay.js`: the gesture loop in AR
- `fly-to-controller.js`: camera fly-to on desktop
- `street-map-ground.js`, `street-labels.js`, `street-minimap.js`: ground context for human scale
- `building-texture.js`: shared procedural window-grid facade

**New: utilities and services**
- `utils/twin-data.js`: DOITT + MapPLUTO loader and offline twin
- `utils/search-index.js`: address and street search
- `utils/building-photo.js`: Street View lookup
- `workers/assistant/`: Cloudflare Worker

**Heavily modified**
- `spatial-twin-view.js`: rewritten as the full-screen page two
- `spatial-twin.css`: +2.8k lines
- `levitating-scene.js`: AR street, diorama, hand push, intent overlay
- `human-scale-mode.js`, `xr-interactions.js`, `footprint-building-layer.js` (reductions now squash the merged mesh in place)
- `spatial-colors.js`: muted "planning studio" palette
- `App.js`: now driven by the store and the landing page

## 7. The August plan vs. what's built

| Plan (`spatial-twin-agent-plan.md`) | In the code now |
|---|---|
| Picker for all five boroughs | **Manhattan only** on the landing page |
| Search + fly-to | ✅ Built (search lives on the landing page) |
| Hidden debug console (backtick key) | File exists but **isn't mounted** |
| Tier 1: facades driven by land use and age | ⚠️ Partial: one shared window-grid texture for every building |
| Tier 2: real photo on selection | ✅ Street View Static in the info card |
| Tier 3: Google 3D Tiles (stretch, desktop only) | ✅ **Now the default desktop view**, plus an optional AR diorama |
| Constraint painting (protect / keep open / developable) | ❌ Not built as painting. Replaced by the `preserve` op and constraints picked up from speech |
| Deterministic metrics engine + compare table | ❌ No compare table. The memo computes approximate units and floor area locally |
| Three named strategies (Build Up / In / Across) | ❌ Replaced by rules inferred from gestures and generalised along the block |
| Review & edit brief before generating | Replaced by: the command is echoed as editable text, and the engine asks when unsure |
| Agent on `claude-opus-5`, about 20 tools, client-side tool loop | Proxy built as a Cloudflare Worker, but it calls **Gemini 2.5 Flash** and returns **one envelope of 8 ops** |
| Voice output first, voice input deferred on Quest | `speechSynthesis` everywhere. Speech recognition on desktop and in `ARVoiceLoop` where supported. Prompt buttons in AR otherwise |
| Priority sliders, planning summary export | Summary → **session memo**. No sliders |

The **demo script** still describes the Ask the City storyline (constraints → brief → three strategies → compare). It doesn't match the current Spatial Futures flow (search → talk or push → inferred principle → generalise → wipe → memo).

## 8. Loose ends

- **The docs are out of date.**
  - The agent plan's header still reads "Status: Planning v2 (nothing implemented yet)", even though its own decision log records Phases 0–1 and the core loop as implemented.
  - Nothing after 2026-08-05 is recorded: the photoreal view, ops engine, Gemini Worker and page-two redesign are all missing.
- **Dead code.** These are not imported or mounted anywhere:
  - `debug-console.js`
  - `search-box.js`
  - `commands.js` (only the debug console uses it)
  - `selection-panel.js`
  - `cluster-summary-panel.js`
  - `layer-legend.js`

  They are left over from the Phase 1 layout and the earlier side-panel layout.
- **Overlapping state.** `app-store` (highlight and preserved IDs) and `ops-engine` (highlights and preserved BBLs) both hold emphasis state, kept in step by the bridge. Expect to reconcile them eventually.
- **Contradictory Quest comments.** Comments in `spatial-twin-view.js` say Quest can't stream Google tiles, but `levitating-scene.js` offers the diorama toggle in AR. Treat the diorama as experimental on Quest.
- **One very large commit.** `946eeac` bundles 56 files, including the binary `PROJECT-TECHNICAL-SCRIPT.pdf`, under the message "new changes". It's harder to bisect or review than smaller commits.
- **Not checked:** this document comes from reading the code. The build, tests and a headset run were not executed while writing it.
