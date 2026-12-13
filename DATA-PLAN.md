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

Dynamic beam colors: no new external source, no state-shape change. The
cockpit color picker was removed; beam color is assigned per selected
weapon and weapon-research stage (laser blue->purple->gold, missile tail
flame red->gold->purple, ki wave gold->red->blue, all rainbow at the
antimatter/warp stage; stage advances with missileSys/shield/solarArray,
then fusion or 4 weapon/defense techs). The panel shows the current
weapon + its beam color name and next recolor hint; weapon buttons show
each weapon's assigned color swatch. Legacy state.beamColor is kept for
save compatibility and ignored; setBeamColor is a no-op compat action.
Mission never resets.

Unified AI scan + Earth news folding/scroll: no new external source, no
state-shape change. The old free scanPlanet (AI-generated new planet straight
into the explored list, no cost/cooldown) and scanNearby (power 8, 15-min
cooldown, nearby landable candidates) merged into one manual scan
(runUnifiedScan; both legacy action names delegate to it): one inference call
returns the new planet + 3 candidate names/hints with deterministic fallback,
power/cooldown unified, automatic 3-6h scans still only refresh candidates.
The duplicate button in 任務行動 was removed; the exploration panel is now
"AI 掃描與附近探測". Earth news/economy panel folds (preference in
localStorage) and its content scrolls vertically in a height-limited
container (shows up to 12 received stories). Mission never resets.

Map interaction (green route default + single info bubble): no new
external source, no state-shape change, client-only. The main map
defaults to only the current leg's green target route (faint full leg,
solid flown portion, arrowhead at target); deviation record lines
(actual path, orange deviation segments, past planned blue dashed,
event markers) and a short gold dashed heading-prediction arrow ahead
of the rocket (easing back to the route as shipLateral decays, pixel
capped) show only while the rocket is selected, toggled by tapping the
rocket again or blank space. Every map icon (rocket, planets/
destinations, explored bodies, treasures, pending black hole/planet,
bases, rescue/supply ships, path markers, layer center) opens one
info bubble at a time near the icon: tap same icon or ✕ to close, tap
another to replace; explored planets show info first with a zoom-to-
surface button in the bubble. Spectator mode can tap for info but not
control. Mission never resets.


Star crew profiles + skills (v11): no new external source and no real
photos, film stills or official artwork. Each crew member maps to a
Hollywood / Taiwan / China / Korea / Japan / K-pop star-style persona
(e.g. Robert Downey Jr. as commander, Jisoo as pilot, Chris Hemsworth as
engineer, Jennifer Lawrence the archer as doctor, IU as doctor) with a
self-drawn Minecraft-like pixel avatar stored as colours/hair style/
accessory only; original nicknames, roles, health and morale are
preserved and the mission never resets. Profiles carry crew age,
2-3 personality traits, a catchphrase, a habit, an Earth-actor/K-pop
joke note and professional skills (leadership, navigation, repair,
medical, research, botany, weapons, refining, mining, communication,
performance/singing). Skill XP (50 per level, Lv10 cap) rises from
mission actions and crew teaching and really affects speed/fuel,
repair, healing, research cost, plant growth/yield, weapon
damage/radius/cooldown, refining yield/time, exploration rewards,
scan/answer costs and morale, all capped server-side. Built-in daily
skill lessons write crew-OS entries and mission commits; external
llama/Ollama dialogue via appendCrewOs may attach
skillLesson{teacherName,studentName,skillId,xp} (aliases resolved,
per-entry cap 20, per-batch cap 60, batchId dedupe prevents double XP)
and external llama profiles are written back via updateCrewProfiles
(model + age/personality/catchphrase/habit/earthActorNote/skills;
server validates ranges and never lowers earned XP). Default profiles
are labelled as awaiting llama update until that action runs. Rescue /
Earth-ship newcomers are drawn randomly from the unused star pool with
their own profile and icon.

Crew Earth photos: tapping a crew avatar (lounge, cockpit, crew list,
spectator view) opens the crew file card led by that star's real Earth
photo, with a source-page link; stars without a photo yet (or a failed
load) fall back to the Minecraft pixel icon labelled 地球形象待補.
Photos were found with the image-search skill, preflighted and
downloaded once at build time, visually verified as the named person,
downscaled to max 900px wide, and stored as owned copies in
client/src/assets/crew-earth/<starId>.jpg (no hotlinking). Current five:
- rdj 小勞勃·道尼: replaced 2026-12-13 after the user reported only
  half a face showed (the wide short object-cover crop sliced the
  portrait headshot). New centred full-face headshot, visually
  verified full face: media https://image.tmdb.org/t/p/original/i6LNGZNOYF2I1DiqhDIiQtk26Ov.jpg source https://nerdspin.com/db/titles/1522/1969
  (600x900 owned copy). The other four photos were re-checked and are
  all full-face in file; the display now uses natural aspect ratio,
  centred, height-capped object-contain for every crew photo so no
  face is ever cover-cropped. Tapping a star crew member in the list
  below / lounge first pops a floating small Earth-photo card (full
  face, name/role, fixed at the bottom, no layout shift); tapping the
  small photo or its file button opens the full crew file, tapping
  elsewhere or the same crew again closes it, tapping another crew
  swaps it. No state-shape change; mission never resets.
- jisoo 金智秀 Jisoo: media https://i.pinimg.com/736x/61/83/5e/61835ec4bbe1899555c04741f77ad752.jpg source https://printablepro.net/jisoo-amortage-review-by-jotabrasil2-album-of-the-year/
- hemsworth 克里斯·漢斯沃: media https://i.pinimg.com/originals/04/c7/6d/04c76dd344b3a97f6e6157b41c765e25.jpg source https://www.artofit.org/image-gallery/715298353350450718/
- jlaw 珍妮佛·勞倫斯: media https://images6.alphacoders.com/337/thumb-1920-337808.jpg source https://wall.alphacoders.com/big.php?i=337808
- iu IU 李知恩: the first candidate (koreajoongangdaily) returned 404, so
  a replacement from image search was used: media https://thanhnienviet.mediacdn.vn/91575133199802368/2025/11/7/loai-nuoc-kem-duong-am-tu-nhien-tang-collagen-cua-iu4-17624913083821775786662.jpg source https://thanhnienviet.vn/loai-nuoc-kem-duong-am-tu-nhien-co-gia-re-beo-giup-iu-xung-danh-my-nhan-da-khong-tuoi-mat-moc-van-cang-mong-collagen-20925110711563607.htm
No state-shape change; mission never resets. Future pool stars get a
photo by adding one owned file plus one EARTH_PHOTOS entry in
client/src/crewProfiles.tsx.

Crew naming (nickname primary): no new external source, no state-shape
change. The original nickname (阿哲、小芸、大熊、米亞、小晴, and each
newcomer's nickname) is the primary crew name again — crew.name is
normalized back to originalName on load so roster, lounge, cockpit,
floating photo card, full file, crew OS and newly generated mission-log
entries read consistently with the pre-star log — with the star's real
name beside it as a subtitle (阿哲 · 小勞勃·道尼; compact scene tags
use the star short name, 阿哲・道尼). appendCrewOs still accepts
nickname / star name / short name, stores the nickname, and its
highlight + skill-lesson log lines carry the star name beside the
nickname; updateCrewProfiles reports the same way. Old log entries are
not rewritten. Mission never resets.

Galaxy-scale map layers (ported from the original static game
yu-zhou-ren-wu-you-xi, whose index.html LAYERS/drawMap the owner asked to
import because the new map's galaxy layers rendered only as small dots):
no new external source, no state-shape change, client-only. The 9
log-scale layers (Earth/Moon, inner solar system + asteroid belt, outer
solar system + Pluto/Kuiper belt, heliosphere/Oort cloud, nearby stars
incl. Proxima 4.24 ly, Milky Way ~100k ly with Orion-arm Sun position and
Sagittarius A*, Local Group with Andromeda ~2.5M ly, Virgo/Laniakea
supercluster ~500M ly, observable universe ~93B ly with CMB particle
horizon) now draw the original scenes: spiral-galaxy star arms, galaxy
clusters, cosmic web, Oort shell, star crosses, with per-layer
scale/ruler/description labelled log-scale not-to-scale and tappable
scene:<name> info bubbles. Layer switching is a horizontally scrollable
chip row (galaxy layers highlighted) plus a "拉遠看銀河系" quick button;
at far layers the rocket is ringed with its position named （太陽系・獵戶臂 /
銀河系內 / 本星系群內） and its label shows the current leg, green target
route / deviation-on-rocket-tap / single info bubble unchanged. Future
galaxy destinations already exist as selectable destinations （比鄰星，
銀河系中心） in the route list. Mission never resets. GitHub sync of this
change is done by the main agent (repo willnien10005914/universe_adventure_game).
