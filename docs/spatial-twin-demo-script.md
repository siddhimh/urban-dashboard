# "Ask the City" — 3-Minute Demo Script (Phase 0)

**Status:** v1 — written before implementation, per the execution plan.
Every feature built for the demo must map to a beat below; anything that
doesn't serve a beat gets cut.

**Setup before the demo:** app open on desktop (projector) at the borough
landing screen; Quest 3 on the table, already on the same URL, for the AR
beat. Constraints and goal text rehearsed.

---

## Beat sheet

| ⏱ | Beat | On screen | Spoken line (gist) |
|---|------|-----------|--------------------|
| 0:00 | **Hook** | Borough landing screen — five boroughs | "Planning debates happen over spreadsheets and static renders. What if you could *ask* the city — and then stand inside the answer?" |
| 0:10 | **Enter** | Click **Manhattan** → 5,000 real PLUTO buildings rise onto the floating platform | "Every building here is real — footprints, floors, age, land use, from NYC's PLUTO data." |
| 0:25 | **Search** | Type "350 5 AVENUE" → camera flies to the Empire State Building, panel shows its data + real photo | "You start the way you'd start any planning question: with a place." |
| 0:45 | **Constrain** | Brush a block; paint **protect** on the older buildings, **keep open** on the center | "Before the AI does anything, *you* say what matters. These painted tags are hard constraints — not suggestions." |
| 1:05 | **Ask** | Type/say: *"Add about 20% more capacity, preserve the older buildings, keep the center open, no single dominant tower."* Brief appears for review; presenter edits one line, confirms | "The agent turns that into a planning brief. Nothing generates until I approve its interpretation." |
| 1:25 | **Generate** | Three named strategies materialize as ghost massing: **Build Up · Build In · Build Across** | "Three genuinely different spatial logics — not three random shapes. The AI plans; deterministic code builds." |
| 1:45 | **Compare** | Metrics table: added floor area, open ground retained, protected buildings touched (0), max height, sites modified. AI recommendation with an explicit tradeoff | "Every number is computed locally from PLUTO — the model never invents a figure. The AI's job is the tradeoff story." |
| 2:10 | **Experience (AR)** | Cut to Quest passthrough view: block on the table, toggle Current/Proposed/Difference, then **Enter Scale** — stand on the street under the proposed massing | "This is the part a table can't give you: the proposal at eye level. Is the street still a street?" |
| 2:40 | **Refine** | Back on desktop: drag the *open space* priority slider up, say "okay with less capacity" → strategies regenerate in place | "Priorities changed? The alternatives follow you — this is a dialogue, not a render farm." |
| 2:55 | **Close** | Planning summary panel: chosen strategy, achieved capacity, preserved buildings, tradeoff, "not evaluated" list | "Transparent inputs, deterministic numbers, experienced at human scale. That's asking the city." |

## What the demo must NOT show

- No zoning/feasibility/cost claims — the "not evaluated" list is on screen at the close.
- No unconfirmed generation — the brief review beat (1:05) is mandatory, never skipped for pace.
- No manual-control loss — at 1:25 the presenter manually flips a layer to show the toolbar and agent share one dispatch layer.

## Feature → beat traceability (build checklist)

| Beat | Needs (phase) |
|---|---|
| Enter | Borough picker (P1) |
| Search | Search + fly-to (P1), photo-on-selection (P2) |
| Constrain | Constraint painting (P3) |
| Ask | Chat panel + brief review (P4) |
| Generate | `generate_strategy` ×3 (P5) |
| Compare | Metrics engine (P3) + recommendation (P5) |
| Experience | Difference view (P3/P6) + existing AR/human scale |
| Refine | Priority sliders + regenerate (P5) |
| Close | Summary export (P6) |

Fallback for the AR beat if the venue network fails: pre-recorded 20 s
headset capture (the rest of the demo is fully local except geocoding and
strategy generation).
