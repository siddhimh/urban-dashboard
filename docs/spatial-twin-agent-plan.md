# "Ask the City" — AI + AR Spatial Planning Copilot — Concept & Execution Plan

**Status:** Planning v2 (nothing implemented yet)
**Last updated:** 2026-08-03 (v1: 2026-08-02)
**Branch:** `spatial-twin-prototype`
**Companion docs:** `PROJECT-TECHNICAL-SCRIPT.html/.pdf` (full current-codebase walkthrough), `docs/spatial-twin-buildplan.md` (original spatial-twin rescope)

---

## 1. The concept (one paragraph)

> **Ask the City** is an AI-assisted spatial planning environment where
> planners and landscape architects define goals through language and spatial
> gestures, generate transparent built-form alternatives, compare their
> effects in AR, and experience the consequences from both city and human
> scale before revising or selecting a proposal.

Tagline: *"Turn your planning goals into spatially grounded, comparable
futures — and experience their impact in AR."*

**One persona:** an urban planner / community-board member evaluating a
development or rezoning question, who needs to *feel* the impact of massing
alternatives at human scale rather than read them off a table.

**Narrative arc:** the 2D dashboard answered questions with charts → the
spatial twin *shows* the city but makes you drive it manually → the AI agent
closes the loop: language in, spatially grounded alternatives out, experienced
in AR.

## 2. Where the project stands today

The app is the **Levitating City Twin** — a WebXR digital twin of Manhattan:
~25k PLUTO buildings extruded from real NYC footprints onto a floating
tabletop, continuous scale transition to walkable human scale, scenario
massing ("what-if" floors), height probe, metric color layers, hardcoded
guided tour, full AR on Meta Quest. Complete technical reference:
`PROJECT-TECHNICAL-SCRIPT.html`.

**The gap between today and the concept:** everything is manually driven from
toolbars; there is one scenario at a time with no metrics comparison; there is
no search/entry flow; buildings are untextured extrusions; there is no AI
anywhere yet.

## 3. The end-to-end user journey (v2)

This is the target flow, merged from the concept poster and the entry-flow
requirement (borough → search → actual view → act → voice).

| # | Step | What happens | Builds on |
|---|------|--------------|-----------|
| 0 | **Choose borough** | Landing state offers the five boroughs; selecting one loads that slice of PLUTO onto the platform. Start with MN working end-to-end; the picker ships early so the UI communicates scope. | `App.js` `FOCUS_BOROUGH` becomes state, not a constant |
| 1 | **Search** | A search box accepts a building address or street name. Buildings: client-side fuzzy match over the PLUTO `address` column. Streets: geocode via Nominatim/Overpass (already a dependency for street data). Result → camera flies there. | new; `camera-rig.js` for the fly-to |
| 2 | **Actual view** | The selected building/street is shown "as it really looks": highlighted footprint + facade-textured massing in-scene, plus a **real photo** of it (Street View / Mapillary static image) in the selection panel. See §5 Visual fidelity. | `selection-panel.js`, `building-texture.js` |
| 3 | **Place & observe (AR)** | On Quest: place the block on a real surface, walk around it, existing context visible. | existing hit-test placement (`xr-interactions.js`) |
| 4 | **Define what matters** | Paint constraints onto the model: **protect** (preserve), **keep open**, **developable**. Constraint tags render as a color layer and become hard inputs to the AI. | new constraint layer; reuses cluster-brush interaction machinery |
| 5 | **Speak your goal** | Voice (desktop mic; Quest deferred) or text: *"Add ~20% more development capacity, preserve the older buildings, keep the center open, avoid one dominant tower."* | new chat/voice panel |
| 6 | **AI interprets** | The agent converts the goal into a **planning brief** — goal, hard constraints (from the painted tags + parsed text), soft preferences — displayed for **review & edit** before anything is generated. Nothing runs on an unconfirmed brief. | agent (Phase 3) |
| 7 | **Generate strategies** | The agent produces **three named alternatives** with distinct spatial logic — e.g. **Build Up** (concentrate height on fewer sites), **Build In** (lower-rise mass in available areas), **Build Across** (distribute moderate additions) — each materialized as a scenario in the ghost layer. | `scenario-store.js` extended to multiple named scenarios |
| 8 | **Compare & analyze** | A metrics table computed **locally and deterministically** (see §6): added floor area, open ground retained, protected buildings changed, max height increase, sites modified. The AI adds a **recommendation with explicit tradeoffs** ("Build Across is the closest match to your priorities because… tradeoff: more buildings modified"). Clicking a metric highlights it on the model. | new metrics engine + agent narration |
| 9 | **Experience** | Toggle Current / Proposed / Difference in AR; step into the block at human scale to feel the street-level impact (street view intact? open space still usable? where is the impact most visible?). | `scenario-ghost-layer.js`, `human-scale-mode.js` |
| 10 | **Refine together** | Priority sliders (capacity, open space, height control, preservation) and/or follow-up voice ("keep even more open space, okay with less capacity") → agent regenerates/updates scenarios in place. | agent + sliders UI |
| 11 | **Planning summary** | A clear final brief: selected strategy, achieved capacity, preserved buildings, open ground retained, main tradeoff, and an explicit "not evaluated" list. Exportable as a report. | agent-generated, from the deterministic metrics |

### Input modes (use what feels natural)
Voice · touch/controller gestures · text · gaze/pointing. Spatial references
("these buildings", "this area") resolve against the current selection,
painted region, or gaze/controller target.

### Output modes (always spatial)
3D massing · highlights · paths & viewpoints · labels · metrics-in-context ·
reports.

## 4. What the AI does — and explicitly does not do

**Does:** interprets intent (even vague/incomplete goals) into actionable
constraints; generates meaningful alternatives (planning strategies, not
random shapes); explains tradeoffs in plain language tied to space; adapts
through dialogue as priorities change.

**Does NOT:** determine zoning approval · assess structural feasibility or
cost · predict affordability or housing outcomes · replace expert judgment.
This list is shown in the product (transparency panel), not just in docs.

**Data & transparency principle:** all metric calculations are local and
deterministic; the AI only interprets, explains, and recommends. The model
never invents a number — every figure in the UI is reproducible from PLUTO
fields by client-side code.

## 5. Visual fidelity — "actual looks of the buildings" (decision)

Three tiers, chosen for what each device can carry:

| Tier | What | Cost / risk | Verdict |
|---|---|---|---|
| **1. Enhanced procedural facades** (in-scene, all devices) | Drive `building-texture.js` facades by land use, age, and building class (pre-war masonry vs glass curtain wall vs rowhouse), real roof heights from footprints API already in use. | Low — pure enhancement of existing code, Quest-safe. | **Do now** — baseline look of the whole model |
| **2. Real photo on selection** (the "actual view") | When a building/street is searched or selected, show a real photograph in the panel: Google **Street View Static API** (key can be HTTP-referrer-restricted → bundle-safe) or **Mapillary** (free, open). | Low — one image fetch; no rendering cost. | **Do now** — this is the "provide the actual view of it" step |
| **3. Photorealistic 3D city** (desktop mode) | Google **Photorealistic 3D Tiles** rendered via `3d-tiles-renderer` in the same Three.js scene — true photogrammetry of NYC. | Medium — API cost/quota, and **too heavy for Quest Browser**; desktop-only mode. | **Stretch goal**, behind a toggle, after the core loop works |

Recommendation locked into this plan: **Tier 1 + Tier 2 now, Tier 3 later.**
The interactive planning model stays lightweight extrusions (that's also what
makes ghost-scenario comparison legible); realism comes from facades +
photography, not from making the whole sim photoreal.

## 6. Deterministic metrics engine (no AI involved)

Pure functions over PLUTO rows + scenario state — computed client-side,
identical every run:

- **Added modeled floor area** — Σ (scenario floors − current floors) × footprint area
- **Open ground retained** — % of painted "keep open" area with no new massing
- **Protected buildings changed** — count of "protect"-tagged buildings any scenario touches (target: 0)
- **Max height increase** — per scenario, absolute + banded (Low/Med/High)
- **# of modified sites** — buildings touched per scenario

These feed the compare table, the AI's recommendation prompt, and the final
report. The AI reads them; it never computes them.

## 7. Why the codebase is already agent-ready

Every interaction is already a discrete state change. The agent never touches
Three.js — it emits typed commands; existing components execute them.

| Capability | Existing code | Agent tool |
|---|---|---|
| Color layers (height / density / age) | `spatial-twin-view.js` state | `set_layer(metric)` |
| Cluster radius brush | `cluster-controller.js` | `brush_cluster(lat, lng, radius_m)` |
| What-if massing | `scenario-store.js` + `scenario-ghost-layer.js` | `apply_scenario(scenario_id, filter, floors)` |
| Building selection / tooltip | `selection-panel.js`, `building-tooltip.js` | `select_building(query)` |
| Camera presets / lerp | `camera-rig.js` | `fly_to(target)` |
| Human-scale mode | `human-scale-mode.js` | `enter_human_scale(location)` / `exit_human_scale()` |
| Guided walkthrough | `guided-walkthrough.js` (hardcoded `walkthrough-data.js`) | `start_tour(waypoints[])` — agent-generated |
| 25k PLUTO rows in memory | `App.js`, `layer-stats.js` | `query_buildings(filter, aggregate)` |
| UI surface (panels, legend, minimap, toolbars) | `spatial-twin-view.js` overlays, `layer-legend.js`, `ar-ui.js` | `set_ui`, `set_toolbar_mode`, `focus_panel` |
| *(new)* Borough + search | — | `set_borough(code)`, `search_place(query)` |
| *(new)* Constraint painting | brush machinery | `paint_constraint(area, tag)`, `get_constraints()` |
| *(new)* Multi-scenario + metrics | scenario-store v2 + metrics engine | `generate_strategy(id, massing_plan)`, `compare_scenarios()`, `set_view_mode(current\|proposed\|difference)` |
| *(new)* Actual view | Street View / Mapillary fetch | `show_actual_view(building)` |

### Tool surface (v2 — ~20 tools)

| Category | Tools |
|---|---|
| Entry & navigation | `set_borough`, `search_place`, `fly_to`, `show_actual_view` |
| Scene | `set_layer`, `select_building`, `highlight_buildings`, `brush_cluster`, `enter_human_scale`, `exit_human_scale`, `set_view_mode` |
| Constraints | `paint_constraint`, `get_constraints` |
| Analysis | `query_buildings`, `compare_scenarios` |
| Strategy | `generate_strategy`, `clear_scenario` |
| Tour | `start_tour`, `stop_tour` |
| UI | `set_ui`, `set_toolbar_mode`, `focus_panel` |

Note on strategy generation: the agent doesn't invent geometry. It emits a
**massing plan** (which buildings, how many floors each, under which logic —
up/in/across) and `generate_strategy` materializes it through the scenario
store; the metrics engine then scores it. AI plans, deterministic code builds
and measures.

## 8. UI control principles (user requirement, 2026-08-02)

1. **The agent can drive the UI** — panels, legend, minimap, toolbar mode,
   focus — via the same tools listed above, so "hide everything and just show
   the skyline" works by voice/text.
2. **The user always keeps manual control.** The agent shares the exact same
   dispatch layer as the toolbars — no private channel:
   - Every agent action is mirrored in visible UI state (agent switches layer
     → the toolbar shows it selected).
   - Every agent action is manually reversible; the agent can never lock,
     hide, or disable the manual controls themselves.
   - A visible activity line ("🤖 set layer → age") shows each agent action.
   - The **review & edit brief** step (journey #6) extends this principle to
     planning: the AI never generates from an unconfirmed interpretation.

## 9. Architecture

```
Browser (React/R3F app)                    Serverless proxy              Anthropic API
┌──────────────────────────┐              ┌─────────────────┐
│ Search box / borough UI  │              │  holds API key  │
│ Chat/voice input panel   │──user text──▶│  (env var)      │──────▶ claude-opus-5
│ Agent loop (client-side) │◀──SSE stream─│                 │◀────── streaming +
│ Tool executor:           │              └─────────────────┘        tool_use blocks
│   dispatch({type,payload})│
│   → scene + UI state     │              Imagery: Street View/Mapillary
│ Metrics engine (local,   │              (referrer-restricted key, direct)
│   deterministic)         │
│ Constraint store         │
└──────────────────────────┘
```

- **API key in a tiny serverless proxy** (Vercel function / Cloudflare Worker,
  ~30 lines). Anything in the CRA bundle is public — same lesson as the Mapbox
  token that blocked the gh-pages deploy. GitHub Pages keeps hosting the
  static app.
- **Tool-use loop runs in the browser** because the tools execute there.
  Loop: message + tool defs → `tool_use` blocks → dispatch → `tool_result`s →
  repeat until `end_turn`. Anthropic TypeScript SDK (works in plain JS); its
  tool runner can drive the loop.
- **Model: `claude-opus-5`**, streaming, stable system prompt + tool defs
  under prompt caching. Optionally a `claude-haiku-4-5` fast path for trivial
  commands later — start with one model.
- **The model never sees the 25k rows** — compact scene-state summary (mode,
  layer, selection, constraints summary, current metrics) + `query_buildings`
  aggregates only.
- **Voice:** output via `speechSynthesis` from day one (works on Quest).
  Input: Web Speech API on desktop; Quest has no `SpeechRecognition`, so
  in-headset voice input (push-to-talk → server transcription) is deferred.

## 10. Execution plan (v2)

Phases are ordered so that **every phase is demoable on its own** and the AI
arrives only after the substrate is solid.

| Phase | Scope | Est. | AI? |
|---|---|---|---|
| **0. Story** | 3-minute demo script written first; every build decision judged by "does the demo need it?" | 0.5 d | — |
| **1. Command bus + entry flow** | Refactor `spatial-twin-view.js` state into one dispatchable action store (scene + UI); borough picker; search box (PLUTO fuzzy + Nominatim streets) with fly-to; hidden debug console firing actions. | 3–4 d | no |
| **2. Actual view + facades** | Street View/Mapillary photo in selection panel (Tier 2); land-use/age-driven facade upgrade in `building-texture.js` (Tier 1). | 2 d | no |
| **3. Constraints + metrics** | Paint protect / keep-open / developable; constraint color layer; deterministic metrics engine; scenario-store v2 (multiple named scenarios + difference view). | 3 d | no |
| **4. Agent core** | Proxy + system prompt + tool defs + streaming chat panel; voice out; features: NL scene control, narrated cluster/selection analysis, brief interpretation with review-&-edit. | 3 d | yes |
| **5. Strategy loop** | `generate_strategy` ×3 (Build Up / In / Across), compare table wired to metrics engine, AI recommendation with tradeoffs, priority sliders → regenerate. **The heart of the product.** | 4 d | yes |
| **6. Experience & report** | Current/Proposed/Difference in AR; human-scale inspection prompts (street view intact? open space usable?); final planning summary export; generated tours. | 3 d | yes |
| **7. In-headset polish** | Agent output in `ar-ui.js` WebGL panels + spoken; canned prompt buttons in AR (no typing in headset). | 2–3 d | yes |

Use the **Plan agent** before Phases 1 and 5 — the two structural decisions
(store shape; strategy-generation contract between agent and scenario store)
deserve a design pass before code.

### Deliberate cut list

- No other cities (five boroughs of NYC max; MN first)
- No live data feeds
- No RAG over zoning-law documents (stretch)
- No fine-tuning / training
- No multi-user
- No in-headset voice *input* until Phases 0–5 are done
- No photoreal 3D tiles until the core loop works (Tier 3 stretch)
- No real zoning/feasibility/cost claims — ever (see §4 "does NOT")

### Cost reality check

With caching, a typical command ≈ a few thousand cached-read input tokens +
a few hundred output tokens — cents per interaction on Opus 5. Strategy
generation turns are bigger (brief + constraints + metrics context) but still
well under $0.10 each. A full demo day costs dollars.

## 11. Decision log

| Date | Decision | Reason |
|---|---|---|
| 2026-08-02 | Concept framed as "Ask the City" planning copilot | Ties all features into one thesis; agent is the connective layer |
| 2026-08-02 | Agent tools = thin wrappers over a dispatch/command bus | Features are already discrete state changes; AI stays decoupled from Three.js |
| 2026-08-02 | API key in serverless proxy, never in bundle | CRA bundle is public (Mapbox token lesson) |
| 2026-08-02 | Tool loop client-side, `claude-opus-5`, streaming + caching | Tools execute in the browser; one model to start |
| 2026-08-02 | Agent gets UI-control tools; user always retains manual control | User requirement — §8 |
| 2026-08-02 | Voice output day one, voice input deferred | Quest Browser lacks `SpeechRecognition` |
| 2026-08-03 | Full concept v2: borough → search → actual view → constraints → goal → 3 strategies → compare → AR → refine | User's concept poster + entry-flow requirement |
| 2026-08-03 | Visual fidelity = procedural facades + real photos on selection now; Google 3D Tiles desktop-only stretch | "Actual looks" without breaking Quest performance or the legibility of scenario ghosts |
| 2026-08-03 | Metrics are local & deterministic; AI interprets/recommends only | Transparency principle from the concept; AI never invents numbers |
| 2026-08-03 | AI emits massing *plans*; scenario store builds; metrics engine scores | Keeps generation meaningful, checkable, and reproducible |
| 2026-08-03 | Planning brief gets a review-&-edit step before generation | Trust: never act on an unconfirmed interpretation |
| 2026-08-03 | **Phase 0 + Phase 1 implemented.** Store = hand-rolled reducer + `useSyncExternalStore` (`src/state/app-store.js`), matching the proven `scenario-store.js` idiom — no new deps | Structural decision from §10; dataset + projector live in the store so commands are self-sufficient for the Phase-4 agent |
| 2026-08-03 | Command registry (`src/state/commands.js`) = the literal future agent tool surface: JSON args in, result string out, throws readable errors. Debug console (backtick key) is its dry-run harness | "If the console can't drive it, the agent can't either" |
| 2026-08-03 | Fly-to = keyed request in the store (`flyTo.key`), consumed by an in-canvas lerp controller; desktop tabletop only, never in XR/human scale | Camera is headset-owned in XR, PointerLock-owned in human scale |
| 2026-08-05 | **Repositioned as "Spatial Futures": gesture as EVIDENCE of design intent, not as an edit command.** CityScope senses but doesn't judge; Delve/Forma generate but have no body; Arkio has hands but infers nothing — this project sits in that hole. Massing stays deliberately crude; the sophistication is in what the system infers from how the user moved | User's positioning brief |
| 2026-08-05 | **Core loop implemented.** `hand-push.js` (joint-tracked open-hand push/pull, storey-snapped, instant — inference never blocks manipulation), `evidence-store.js` (full gesture record: order, timing, reversals, standing position, gaze-before; dwell/visits; session memory of rules/corrections/constraints), `intent-engine.js` (episode → induced principle with calibrated confidence; ASKS with amber/blue building sets when two readings are similarly plausible — answerable by pointing; accept generalises as ghost massing across lots it picks itself; "no, it's about the light" revises and visibly reapplies), `gaze-tracker.js`, `intent-overlay.js` (in-headset panel + reading highlights + positional audio cue at the discussed building), `session-memo.js` (downloadable account of the embodied session). Worker gained `mode:"infer"` with a calibrated-confidence induction prompt; deterministic local inducer keeps the loop demonstrable with zero quota. Reductions squash the merged mesh in place (`footprint-building-layer.js`) so mass drops the same frame the palm does | The core loop IS the project; built first per build order |
| 2026-08-05 | Desktop dev harness: `window.__intent.simulate([ids], floors)` fabricates a push episode so the inference loop is exercisable without a headset. Desktop fallback UI (drag-to-teach) deliberately NOT built yet | Build order: nothing on the desktop side until the loop works on Quest |

## 12. Next actions

1. ~~**Phase 0:** write `docs/spatial-twin-demo-script.md`~~ ✅ done 2026-08-03.
2. ~~**Phase 1:** command bus + borough picker + search/fly-to + debug console~~
   ✅ done 2026-08-03 (`src/state/`, `borough-landing.js`, `search-box.js`,
   `debug-console.js`, `fly-to-controller.js`).
3. **Phase 2:** procedural facade upgrade (`building-texture.js`) + real photo
   on selection. Blocked on choice of imagery source (Street View Static vs
   Mapillary) — needs the user's API keys either way; Mapillary token also
   works and is free.
4. **Phase 3:** constraint painting + deterministic metrics engine +
   scenario-store v2 (multiple named scenarios).
5. Choose proxy host (Vercel vs Cloudflare Worker) for the Anthropic key —
   needed at Phase 4.
