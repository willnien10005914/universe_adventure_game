# Data Plan

No external web data sources: the artifact is populated by user input and its own actions.

Crew OS dialogue is generated outside the artifact on the owner's virtual PC
(Ollama at 127.0.0.1:11434, models such as qwen2.5:0.5b and llama3.2:1b,
driven by the main agent / cron from the mission record) and written back
through the `appendCrewOs` action (`batchId` for idempotent dedupe plus
`entries[]` of crewName/role/model/text/tag/createdAt). The artifact itself
never connects to localhost:11434. Funny/argument/important entries are also
recorded in the mission log as highlights; normal entries stay in the crew
OS panel only.

World economy + Earth news are injected from outside the artifact (main
agent / cron reads stock markets and world top news, summarises 1-2
important stories) through the `setWorldEconomy` action
({date, index, summary, news:[{title, summary, source, url}]}; index 100 =
neutral, higher = faster Earth rescue ship, enroute rescue ETAs rescale).
The artifact itself never fetches stock or news APIs. News is stored in
state, shown in the survival panel and spectator view, and written to the
mission log; crew dialogue about the news arrives via `appendCrewOs`
(Ollama) as above. Planet surfaces are procedurally drawn blocky textures
(no copyrighted assets or photos); diameters are real values.

Cockpit weapons and the lounge scene use only existing mission state
(tech, resources.missiles/power, greenhouse plots, temporary crew, crew
OS): no new external source. fireLaser validates research/ammo/cooldown
server-side and returns weapon/tier/damage/enemyHp/shotsLeft/cooldownMs
plus remaining missiles/power; practice aiming is client-only and
consumes nothing. Planet surfaces remain procedural (merged into the
main map); diameters are real values.

The lounge is a ship-interior cross-section scene (client/src/lounge.tsx):
crew/heroes/pets walk between activity stations purely client-side from
existing state (health/morale/role/crew time shape where they go); plot
planting/harvesting in the scene reuses plantCrop/harvestCrop/clearPlot/
exchangeSeeds. No new external source, no state-shape change.

Integrated map / explored list / flight path / treasures / beam FX (v9):
no new external source. Explored bodies (Earth by default, Moon and other
visited/scanned/landed bodies backfilled once from state + mission record
commits) are the only bodies with revealed details; unexplored planets
render as silhouettes and their rolled random style (ocean/ice/desert/
rainbow/lava/forest/gas/crystal/toxic/rocky, plus black-hole encounters
with accretion disk) is stripped from the client payload until landing,
docking, or scanning. Flight path points (planned dashed / actual solid /
deviation orange, clickable markers for exploration, treasure, black
hole, rescue, hero) and treasure points are server state; the cockpit
joystick steerShip action validates fuel, records direction/reason/
result in commits + path, and collection is server-checked when passing
the treasure. Beam color (blue/red/gold/purple/green/rainbow) is saved
in state via setBeamColor; charge/beam/explosion animation and WebAudio
synth sound are client-only (mutable, reduced-motion aware). Slitherlink
manual solve shows a success popup with reward details client-side from
the existing reward table; claiming still goes through submitExploration.

Explored list folding + horizontal scroll / planet zoom fix: no new
external source, no state-shape change. The explored list folds to its
title row (preference in localStorage) and its cards + diameter strip
scroll horizontally with snap, contained so the page never overflows
sideways. Planet/map zoom is intercepted inside the canvas (native
non-passive wheel listener so trackpad ctrl+wheel pinch cannot zoom
the whole page, Safari gesturestart/change prevention, two-pointer
pinch on the planet canvas, pan clamped to the zoom level so the
planet cannot be dragged into black space).

Friend/spectator button compact sizing: no new external source, no
state-shape change. The button drops its 12rem minimum width and uses
smaller padding/font on phones with nowrap, so it stays on one line
without squeezing neighbouring controls.

Mobile toolbar re-layout: no new external source, no state-shape change.
On phones the top status bar is two tidy rows (status badge + Taipei
time, then time-speed select + shortened "👁 朋友觀看" button; UTC hidden
on phones), spectator header likewise (short badge/time, full-width
update/back buttons), and screen-tab subtitles shorten on phones.
Desktop keeps full labels in one row.

Nearby scan + engine-specific fuel system (v10): no new external source.
The AI nearby scan lists candidate asteroids/small planets near the
current position/heading (name, distance, bearing, type hint, estimated
resource, difficulty, landing fuel cost); manual scans use ctx.inference
only for candidate names/hints with a deterministic fallback, automatic
scans every 3-6h are deterministic. Choosing a candidate creates the
same exploration task as before (1h timely window, queued at half).
Fuel is split by kind (kerosene, methane, liquid oxygen, xenon, liquid
hydrogen, helium-3, antimatter, exotic, power, waste, crude, ice);
each engine burns only compatible kinds (chem: kerosene/methane+LOX,
sail: sunlight/power, ion: xenon+power with power-plasma fallback,
nuclear: liquid hydrogen, fusion: helium-3, antimatter, warp: exotic).
Cruise/departure/deviation/landing/detour/flee burn fuel units;
weapons burn power. Waste from crew+ship, solar charging by distance
from the Sun, exploration feedstock by body style, and timed refining
recipes (waste->methane, water electrolysis, ice, crude->kerosene,
methane reforming, gas separation->xenon) replenish it; rescue/base
supply arrives in engine-compatible kinds and old stock is retained.
Legacy generic fuel converts 1:1 into the current engine's primary kind
plus a methane/LOX/waste buffer; mission never resets and empty tanks
coast at quarter speed instead of stranding.

Cockpit bridge redesign: no new external source, no state-shape change.
The window scene + HUD derive from existing state (leg/traveledKm/ETA from
App, destination + planet catalog data, nearbyCandidates, exploration
tasks, treasures, pendingEvent, crew, temporaryCrew, crewOs, fuelInfo).
The practice drone/simulated attack was removed: enemy + weak point render
only during a real aliens/alienCreature event; firing still goes through
fireLaser and steering through steerShip, both server-validated.
