// Lounge screen (swipe left from the main screen): NOT a panel layout —
// a horizontal cross-section of the ship's living deck, Minecraft-blocky:
// two decks (bunks / lounge sofa / kitchen above, greenhouse / exercise /
// hero berths below) with floors, walls, doors, a staircase, windows onto
// the stars, and the crew, visiting heroes and pets actually walking
// around inside — along the decks, up and down the stairs, then stopping
// to cook (steam), run the treadmill, chat on the sofa, tend the plants
// or sleep in a bunk. Activities rotate by time, health/morale and role;
// the latest crew-OS line follows its speaker as a speech bubble. Tapping
// a character shows their status; tapping a greenhouse plot in the scene
// plants / harvests through the existing actions. Dead crew hang as
// black-and-white memorial photos on the lounge wall. Read-only in
// spectator mode, but everyone still walks around.

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { friendlyError } from "./errorText";
import { HeroIcon, heroFactors } from "./gamePanels";
import {
  CrewPhotoFloat, CrewProfileCard, crewDisplayName, crewNickname, crewSkillEffects,
  crewTagName, findCrewByAnyName, type CrewMember,
} from "./crewProfiles";

type Data = ApiResponse<typeof api, "getState">;
type State = Data["state"];
type Catalog = Data["catalog"];
type CrewOsEntry = Data["crewOs"][number];
type Hero = Catalog["heroes"][number];

// Scene coordinate system (SVG viewBox + HTML overlays share it).
const W = 1000;
const H = 740;
const FLOOR_Y = [360, 648]; // feet level: upper deck, lower deck
const STAIR_TOP = { x: 548, y: FLOOR_Y[0] ?? 360 };
const STAIR_BOTTOM = { x: 452, y: FLOOR_Y[1] ?? 648 };

type Pose = "stand" | "sit" | "lie" | "run" | "cook" | "tend" | "exercise";
type Station = {
  id: string; room: string; x: number; y: number; deck: 0 | 1;
  pose: Pose; icon: string; activities: string[];
};
const STATIONS: Station[] = [
  { id: "bunkLow", room: "休息床鋪", x: 168, y: 324, deck: 0, pose: "lie", icon: "💤", activities: ["在下鋪睡覺", "午睡補眠", "躺著看天花板放空"] },
  { id: "bunkHigh", room: "休息床鋪", x: 168, y: 212, deck: 0, pose: "lie", icon: "💤", activities: ["在上鋪睡覺", "抱著枕頭休息"] },
  { id: "reading", room: "交流區", x: 348, y: 360, deck: 0, pose: "stand", icon: "📚", activities: ["翻任務日誌", "看地球新聞", "挑一本書"] },
  { id: "sofaA", room: "交流沙發", x: 438, y: 360, deck: 0, pose: "sit", icon: "💬", activities: ["坐沙發聊天", "下棋放鬆", "聊地球的家人"] },
  { id: "sofaB", room: "交流沙發", x: 508, y: 360, deck: 0, pose: "sit", icon: "☕", activities: ["喝熱茶聊天", "看舷窗外的星星", "聽音樂放鬆"] },
  { id: "stove", room: "廚房", x: 716, y: 360, deck: 0, pose: "cook", icon: "🍳", activities: ["煮太空拉麵", "煎馬鈴薯餅", "烤生菜捲", "燉一鍋湯"] },
  { id: "dining", room: "餐桌", x: 852, y: 360, deck: 0, pose: "sit", icon: "🍽️", activities: ["在餐桌吃飯", "邊吃邊聊任務", "喝營養湯"] },
  { id: "fridge", room: "廚房", x: 922, y: 360, deck: 0, pose: "stand", icon: "🧊", activities: ["從冰箱拿食材", "清點食物存量"] },
  { id: "tendA", room: "溫室", x: 196, y: 648, deck: 1, pose: "tend", icon: "🌿", activities: ["在溫室澆水", "檢查植物生長", "修剪番茄藤"] },
  { id: "tendB", room: "溫室", x: 336, y: 648, deck: 1, pose: "tend", icon: "💧", activities: ["調整水耕架", "聞蘋果花香", "幫植物量身高"] },
  { id: "treadmill", room: "運動區", x: 642, y: 648, deck: 1, pose: "run", icon: "🏃", activities: ["在跑步機運動", "維持骨密度訓練"] },
  { id: "weights", room: "運動區", x: 720, y: 648, deck: 1, pose: "exercise", icon: "🏋️", activities: ["舉啞鈴訓練", "拉彈力繩", "做瑜伽伸展"] },
  { id: "heroPod", room: "英雄休息艙", x: 838, y: 648, deck: 1, pose: "stand", icon: "🦸", activities: ["在休息艙放鬆", "整理裝備", "望著舷窗冥想"] },
  { id: "petBed", room: "英雄休息艙", x: 918, y: 648, deck: 1, pose: "lie", icon: "🛏️", activities: ["在寵物床打盹", "蜷著休息"] },
];
const stationById = (id: string): Station =>
  STATIONS.find((s) => s.id === id) ?? (STATIONS[3] as Station);

type ActorDef = {
  key: string;
  kind: "crew" | "hero" | "pet";
  name: string;
  shortName?: string;
  starName?: string;
  role: string;
  color: string;
  hair: string;
  hero?: Hero;
  crew?: CrewMember;
  petIcon?: string;
  health?: number;
  morale?: number;
  detail: string;
};

type Runtime = {
  x: number; y: number; deck: 0 | 1; facing: 1 | -1;
  stationId: string; activity: string; pose: Pose | "walk";
  waypoints: { x: number; y: number }[];
  targetStationId: string;
  dwellUntil: number;
  rng: number;
};

const CREW_COLORS = ["#e2574c", "#3f7fbf", "#57a773", "#e8a13c", "#8e6cc8", "#3aa6a0", "#d16ba5", "#7a9e43"];
const HAIR_COLORS = ["#2b2118", "#5a3a22", "#15151d", "#8a6a3a", "#3a3a44", "#6e2f1d"];

function hashCode(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function nextRandom(rt: Runtime): number {
  rt.rng = (Math.imul(rt.rng, 1664525) + 1013904223) >>> 0;
  return rt.rng / 4294967296;
}

function stationWeight(
  def: ActorDef, station: Station, crewHour: number, occupancy: number,
): number {
  let w = 1;
  const id = station.id;
  if (def.kind === "pet") {
    w = id === "petBed" ? 4 : id === "sofaA" || id === "sofaB" ? 2.5
      : id === "dining" || id === "tendA" || id === "bunkLow" ? 1.8
      : id === "treadmill" || id === "stove" ? 0.15 : 0.7;
  } else if (def.kind === "hero") {
    const hid = def.hero?.id ?? "";
    if ((hid === "witch" || hid === "strange") && (id === "tendA" || id === "tendB")) w = 4.5;
    else if ((hid === "captain" || hid === "hulk" || hid === "thor") && (id === "treadmill" || id === "weights")) w = 3.5;
    else if (hid === "ironman" && (id === "stove" || id === "fridge")) w = 2.5;
    else if ((hid === "spiderman" || hid === "hawkeye") && (id === "sofaB" || id === "reading")) w = 2.5;
    else if ((hid === "widow" || hid === "panther") && id === "reading") w = 2.5;
    else if (id === "heroPod") w = 2.2;
    else if (id === "bunkLow" || id === "bunkHigh" || id === "petBed") w = 0.25;
  } else {
    if ((def.health ?? 100) < 50) {
      w = id === "bunkLow" || id === "bunkHigh" ? 6 : id === "sofaA" || id === "sofaB" ? 4
        : id === "treadmill" || id === "weights" ? 0.05 : 0.4;
    } else if ((def.morale ?? 100) < 40) {
      w = id === "sofaA" || id === "sofaB" || id === "reading" || id === "dining" ? 3.2 : 0.7;
    }
    if (def.role.includes("廚") && (id === "stove" || id === "dining" || id === "fridge")) w *= 3;
    if ((def.role.includes("農") || def.role.includes("植物") || def.role.includes("生物")) && (id === "tendA" || id === "tendB")) w *= 3;
    if (def.role.includes("醫") && (id === "sofaA" || id === "bunkLow")) w *= 1.8;
    if ((def.role.includes("工程") || def.role.includes("維修")) && (id === "weights" || id === "fridge")) w *= 1.6;
    if (id === "petBed" || id === "heroPod") w *= 0.3;
  }
  const night = crewHour >= 23 || crewHour < 6;
  if (night && def.kind !== "pet") {
    if (id === "bunkLow" || id === "bunkHigh") w *= 5;
    else if (id !== "sofaA" && id !== "sofaB") w *= 0.35;
  }
  if (occupancy >= 2) w *= 0.12;
  else if (occupancy === 1) w *= 0.55;
  return w;
}

function pickNextStation(
  def: ActorDef, rt: Runtime, runtimes: Map<string, Runtime>, crewHour: number,
): Station {
  const occupancy = new Map<string, number>();
  for (const other of runtimes.values()) {
    occupancy.set(other.targetStationId, (occupancy.get(other.targetStationId) ?? 0) + 1);
  }
  let total = 0;
  const weights = STATIONS.map((s) => {
    if (s.id === rt.stationId) return 0;
    const w = stationWeight(def, s, crewHour, occupancy.get(s.id) ?? 0);
    total += w;
    return w;
  });
  let roll = nextRandom(rt) * total;
  for (let i = 0; i < STATIONS.length; i++) {
    roll -= weights[i] ?? 0;
    if (roll <= 0) return STATIONS[i] as Station;
  }
  return stationById("sofaA");
}

function buildWaypoints(rt: Runtime, target: Station, jitterX: number): { x: number; y: number }[] {
  const points: { x: number; y: number }[] = [];
  const myFloor = FLOOR_Y[rt.deck] ?? 360;
  if (Math.abs(rt.y - myFloor) > 4) points.push({ x: rt.x, y: myFloor });
  if (rt.deck !== target.deck) {
    points.push(rt.deck === 0 ? { ...STAIR_TOP } : { ...STAIR_BOTTOM });
    points.push(rt.deck === 0 ? { ...STAIR_BOTTOM } : { ...STAIR_TOP });
  }
  const targetFloor = FLOOR_Y[target.deck] ?? 360;
  if (Math.abs(target.y - targetFloor) > 4) {
    points.push({ x: target.x + jitterX, y: targetFloor });
  }
  points.push({ x: target.x + jitterX, y: target.y });
  return points;
}

const INITIAL_SPOTS = [
  "stove", "sofaA", "treadmill", "tendA", "dining", "reading",
  "weights", "sofaB", "tendB", "fridge", "heroPod", "bunkLow",
];

function plantStage(
  state: State,
  catalog: Catalog,
  plant: NonNullable<State["greenhouse"]["plots"][number]>,
  nowMs: number,
  fetchedAt: number,
): { crop: Catalog["crops"][number]; stage: number; mature: boolean; progress: number } {
  const crop = catalog.crops.find((c) => c.id === plant.cropId) ?? (catalog.crops[0] as Catalog["crops"][number]);
  const engine = catalog.engines.find((e) => e.id === state.engineId);
  const beta = engine ? Math.min(engine.speedKmS / 299792.458, 0.999) : 0;
  const dilation = Math.sqrt(1 - beta * beta);
  const rate =
    state.speed * dilation *
    (state.tech.includes("greenhouse") ? 1.5 : 1) *
    heroFactors(state, catalog).plantFactor;
  const matureSec = crop.growDays * 86400;
  const growth = Math.min(
    matureSec * 1.5,
    plant.growthSec + Math.max(0, (nowMs - fetchedAt) / 1000) * rate,
  );
  const progress = Math.min(1, growth / matureSec);
  const mature = growth >= matureSec;
  const stage = mature ? 4 : progress < 0.08 ? 0 : progress < 0.28 ? 1 : progress < 0.55 ? 2 : 3;
  return { crop, stage, mature, progress };
}

const STAGE_LABELS = ["種子", "發芽", "幼苗", "植株", "成熟・可收成"];
// Greenhouse plot slots inside the lower-deck greenhouse room:
// 3 on the upper shelf, 3 on the floor.
const PLOT_SLOTS = [
  { x: 128, y: 516 }, { x: 248, y: 516 }, { x: 368, y: 516 },
  { x: 128, y: 648 }, { x: 248, y: 648 }, { x: 368, y: 648 },
];

// ------------------------------------------------------------ ship interior
// Static architecture + furniture as one memoised SVG; actors and plots
// are HTML overlays on top so they stay tappable and crisp at any size.

const STARS = Array.from({ length: 90 }, (_, i) => {
  const h = hashCode(`star-${i}`);
  return { x: h % W, y: (h >> 8) % H, r: 1 + ((h >> 16) % 3) * 0.7, o: 0.35 + ((h >> 20) % 60) / 100 };
});

function RoomLabel(props: { x: number; y: number; text: string; color?: string }) {
  const width = props.text.length * 24 + 22;
  return (
    <g aria-hidden>
      <rect x={props.x} y={props.y} width={width} height={32} fill="#0a1024" stroke={props.color ?? "#5fc94e"} strokeWidth={2.5} />
      <text x={props.x + width / 2} y={props.y + 23} textAnchor="middle" fontSize={20} fontWeight={800} fill="#e8eefc">
        {props.text}
      </text>
    </g>
  );
}

const ShipInterior = memo(function ShipInterior(props: {
  shipName: string;
  traveling: boolean;
  magic: boolean;
  deadKey: string;
}) {
  const dead = props.deadKey ? props.deadKey.split("|") : [];
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className="absolute inset-0 h-full w-full"
      role="img"
      aria-label={`「${props.shipName}」船內剖面：上層休息床鋪、交流沙發與廚房餐桌，下層溫室、運動區與英雄休息艙，船員在走道與樓梯間走動`}
    >
      {/* space outside the hull */}
      <rect x={0} y={0} width={W} height={H} fill="#05081a" />
      {STARS.map((s, i) => (
        <circle key={i} cx={s.x} cy={s.y} r={s.r} fill="#dfe8ff" opacity={s.o} />
      ))}
      <circle cx={952} cy={52} r={30} fill="#2c4a7c" />
      <circle cx={940} cy={42} r={9} fill="#3f6aa8" />
      <circle cx={962} cy={62} r={6} fill="#3f6aa8" />
      {props.traveling && (
        <g aria-hidden>
          <polygon points="26,470 2,500 26,530" fill="#ff8a3c" className="launch-flame" />
          <polygon points="26,488 10,500 26,512" fill="#ffd23c" className="launch-flame" />
        </g>
      )}

      {/* hull shell */}
      <path
        d="M46,84 L880,84 Q962,84 978,300 Q986,420 962,612 Q950,700 860,700 L46,700 Q26,700 26,660 L26,124 Q26,84 46,84 Z"
        fill="#1b2745" stroke="#8fa5cc" strokeWidth={7}
      />
      <path
        d="M46,84 L880,84 Q962,84 978,300 Q986,420 962,612 Q950,700 860,700 L46,700 Q26,700 26,660 L26,124 Q26,84 46,84 Z"
        fill="none" stroke="#0a1024" strokeWidth={2}
      />
      {/* antenna + beacon + fins */}
      <line x1={820} y1={84} x2={820} y2={44} stroke="#8fa5cc" strokeWidth={5} />
      <circle cx={820} cy={40} r={7} fill="#ff5252" className="blink" />
      <polygon points="880,700 940,700 972,736 900,736" fill="#2c3d68" stroke="#8fa5cc" strokeWidth={3} />
      <text x={70} y={72} fontSize={23} fontWeight={800} fill="#f2c94c">
        「{props.shipName}」生活甲板
      </text>
      <text x={930} y={72} textAnchor="end" fontSize={19} fontWeight={700} fill="#93a4c8">
        {props.traveling ? "航行中・星流後退" : "停靠中・靜靜的星空"}
      </text>

      {/* room back walls */}
      <rect x={46} y={96} width={262} height={264} fill="#232f52" />
      <rect x={308} y={96} width={328} height={264} fill="#2b3358" />
      <rect x={636} y={96} width={318} height={264} fill="#26383a" />
      <rect x={46} y={384} width={406} height={264} fill="#17301f" />
      <rect x={452} y={384} width={96} height={264} fill="#1d2745" />
      <rect x={548} y={384} width={212} height={264} fill="#2e2a4a" />
      <rect x={760} y={384} width={194} height={264} fill="#3a2f22" />
      {/* wall panel seams */}
      {[150, 240, 420, 540, 720, 840].map((x) => (
        <line key={`u${x}`} x1={x} y1={96} x2={x} y2={360} stroke="#ffffff" strokeOpacity={0.05} strokeWidth={8} />
      ))}
      {[150, 300, 620, 700, 840].map((x) => (
        <line key={`l${x}`} x1={x} y1={384} x2={x} y2={648} stroke="#ffffff" strokeOpacity={0.05} strokeWidth={8} />
      ))}

      {/* ceiling light strips */}
      {[70, 340, 660, 70, 575, 785].map((x, i) => (
        <rect key={i} x={x} y={i < 3 ? 102 : 390} width={i === 3 ? 350 : 180} height={9} fill="#ffe9a8" opacity={0.9} />
      ))}

      {/* ---- upper deck: bunks ---- */}
      <g aria-hidden>
        <circle cx={272} cy={150} r={26} fill="#05081a" stroke="#8fa5cc" strokeWidth={6} />
        <circle cx={264} cy={142} r={3} fill="#fff" />
        <circle cx={282} cy={158} r={2.4} fill="#fff" />
        {/* bunk frame */}
        <rect x={66} y={140} width={12} height={220} fill="#6b4a2a" />
        <rect x={238} y={140} width={12} height={220} fill="#6b4a2a" />
        <rect x={66} y={216} width={184} height={14} fill="#6b4a2a" />
        <rect x={66} y={328} width={184} height={14} fill="#6b4a2a" />
        <rect x={78} y={196} width={160} height={22} fill="#3f7fbf" />
        <rect x={78} y={308} width={160} height={22} fill="#e2574c" />
        <rect x={82} y={188} width={44} height={16} fill="#e8eefc" />
        <rect x={82} y={300} width={44} height={16} fill="#e8eefc" />
        <rect x={150} y={196} width={88} height={22} fill="#2c5f96" />
        <rect x={150} y={308} width={88} height={22} fill="#b23c34" />
        {/* ladder + locker + lamp */}
        {[248, 276, 304].map((y) => (
          <rect key={y} x={252} y={y} width={34} height={7} fill="#8fa5cc" />
        ))}
        <rect x={262} y={250} width={36} height={110} fill="#3a4560" stroke="#0a1024" strokeWidth={3} />
        <line x1={280} y1={250} x2={280} y2={360} stroke="#0a1024" strokeWidth={3} />
        <circle cx={282} cy={122} r={10} fill="#ffd23c" opacity={0.9} />
      </g>
      <RoomLabel x={58} y={104} text="休息床鋪" color="#8fa5cc" />

      {/* ---- upper deck: lounge ---- */}
      <g aria-hidden>
        {/* big window onto the stars */}
        <rect x={376} y={144} width={188} height={92} fill="#05081a" stroke="#8fa5cc" strokeWidth={7} />
        <line x1={470} y1={144} x2={470} y2={236} stroke="#8fa5cc" strokeWidth={5} />
        <circle cx={420} cy={150} r={3.4} fill="#fff" />
        <circle cx={510} cy={140} r={2.8} fill="#fff" />
        <circle cx={440} cy={196} r={2.6} fill="#fff" />
        <circle cx={528} cy={186} r={16} fill="#7a9e43" />
        <circle cx={522} cy={180} r={5} fill="#93bd5c" />
        {props.traveling && (
          <g stroke="#8fd8e8" strokeWidth={3} strokeLinecap="round" opacity={0.8}>
            <line x1={392} y1={168} x2={428} y2={168} />
            <line x1={486} y1={206} x2={524} y2={206} />
            <line x1={404} y1={130} x2={432} y2={130} />
          </g>
        )}
        {/* bookshelf */}
        <rect x={318} y={196} width={44} height={164} fill="#5a3d22" />
        {[214, 252, 290].map((y) => (
          <g key={y}>
            <rect x={322} y={y + 22} width={36} height={6} fill="#3d2812" />
            <rect x={324} y={y} width={8} height={22} fill="#e2574c" />
            <rect x={334} y={y + 3} width={8} height={19} fill="#f2c94c" />
            <rect x={344} y={y} width={8} height={22} fill="#3f7fbf" />
          </g>
        ))}
        {/* rug + coffee table + sofa */}
        <rect x={382} y={336} width={196} height={22} fill="#5c2e4a" />
        <rect x={392} y={336} width={176} height={22} fill="#7a3b5e" />
        <rect x={448} y={318} width={64} height={12} fill="#6b4a2a" />
        <rect x={456} y={330} width={10} height={18} fill="#4a3018" />
        <rect x={494} y={330} width={10} height={18} fill="#4a3018" />
        <rect x={486} y={304} width={16} height={14} fill="#e8eefc" />
        <rect x={396} y={282} width={168} height={52} fill="#8e4a7a" />
        <rect x={388} y={296} width={26} height={56} fill="#743a63" />
        <rect x={546} y={296} width={26} height={56} fill="#743a63" />
        <rect x={414} y={318} width={62} height={26} fill="#a55c8f" />
        <rect x={484} y={318} width={62} height={26} fill="#a55c8f" />
        {/* floor lamp */}
        <line x1={596} y1={262} x2={596} y2={360} stroke="#8fa5cc" strokeWidth={5} />
        <polygon points="578,262 614,262 604,232 588,232" fill="#ffd23c" />
      </g>
      <RoomLabel x={320} y={104} text="交流沙發" color="#d16ba5" />
      {/* memorial wall: black-and-white photos of dead crew */}
      {dead.length > 0 && (
        <g aria-label={`紀念牆：${dead.join("、")}`}>
          <text x={596} y={138} textAnchor="middle" fontSize={17} fontWeight={800} fill="#c9d4ee">🕯紀念牆</text>
          {dead.slice(0, 4).map((name, i) => {
            const fx = 572 + (i % 2) * 40;
            const fy = 148 + Math.floor(i / 2) * 52;
            return (
              <g key={`${name}-${i}`}>
                <rect x={fx} y={fy} width={36} height={44} fill="#d8d8d8" stroke="#555" strokeWidth={3} />
                <circle cx={fx + 18} cy={fy + 17} r={9} fill="#888" />
                <rect x={fx + 7} y={fy + 27} width={22} height={12} fill="#666" />
                <text x={fx + 18} y={fy + 42} textAnchor="middle" fontSize={11} fontWeight={700} fill="#333">
                  {name.slice(0, 3)}
                </text>
              </g>
            );
          })}
        </g>
      )}

      {/* ---- upper deck: kitchen / dining ---- */}
      <g aria-hidden>
        <rect x={648} y={152} width={86} height={62} fill="#05081a" stroke="#8fa5cc" strokeWidth={6} />
        <circle cx={676} cy={152} r={3} fill="#fff" />
        <circle cx={706} cy={172} r={2.6} fill="#fff" />
        {/* counter + stove + pot with steam */}
        <rect x={650} y={300} width={150} height={60} fill="#46536e" stroke="#0a1024" strokeWidth={3} />
        <rect x={650} y={288} width={150} height={14} fill="#8fa5cc" />
        <rect x={688} y={256} width={58} height={34} fill="#c9d4ee" stroke="#0a1024" strokeWidth={3} />
        <rect x={682} y={248} width={70} height={10} fill="#8fa5cc" />
        <circle cx={668} cy={322} r={9} fill="#0a1024" />
        <circle cx={700} cy={322} r={9} fill="#0a1024" />
        <circle cx={732} cy={322} r={9} fill="#ff8a3c" className="blink" />
        <g fill="#e8eefc">
          <circle cx={704} cy={232} r={7} className="steam" opacity={0.8} />
          <circle cx={722} cy={222} r={9} className="steam" opacity={0.65} />
          <circle cx={712} cy={208} r={6} className="steam" opacity={0.5} />
        </g>
        {/* hanging pans + shelf */}
        <rect x={756} y={150} width={90} height={8} fill="#6b4a2a" />
        <circle cx={776} cy={176} r={15} fill="#8fa5cc" stroke="#0a1024" strokeWidth={3} />
        <circle cx={816} cy={176} r={12} fill="#c9d4ee" stroke="#0a1024" strokeWidth={3} />
        {/* dining table + chairs */}
        <rect x={806} y={306} width={118} height={14} fill="#8a5a30" />
        <rect x={818} y={320} width={12} height={40} fill="#6b4a2a" />
        <rect x={900} y={320} width={12} height={40} fill="#6b4a2a" />
        <ellipse cx={852} cy={302} rx={20} ry={7} fill="#e8eefc" />
        <ellipse cx={892} cy={302} rx={15} ry={6} fill="#f2c94c" />
        <rect x={788} y={316} width={16} height={44} fill="#5a3d22" />
        <rect x={926} y={316} width={16} height={44} fill="#5a3d22" />
        {/* fridge */}
        <rect x={928} y={212} width={24} height={148} fill="#b8c6de" stroke="#0a1024" strokeWidth={3} />
        <line x1={928} y1={262} x2={952} y2={262} stroke="#0a1024" strokeWidth={3} />
        {/* pendant lamp */}
        <line x1={865} y1={96} x2={865} y2={150} stroke="#8fa5cc" strokeWidth={4} />
        <polygon points="842,178 888,178 876,150 854,150" fill="#ffd23c" />
      </g>
      <RoomLabel x={648} y={104} text="廚房・餐桌" color="#ff8a3c" />

      {/* ---- deck slab + staircase ---- */}
      <rect x={46} y={360} width={454} height={24} fill="#3a4560" />
      <rect x={560} y={360} width={394} height={24} fill="#3a4560" />
      {[90, 180, 270, 360, 450, 640, 730, 820, 900].map((x) => (
        <circle key={x} cx={x} cy={372} r={4} fill="#8fa5cc" />
      ))}
      <g aria-hidden>
        {Array.from({ length: 9 }, (_, i) => {
          const sx = STAIR_BOTTOM.x + i * 12;
          const sy = STAIR_BOTTOM.y - i * 36;
          return <rect key={i} x={sx - 8} y={sy - 8} width={34} height={9} fill="#c9a86a" stroke="#0a1024" strokeWidth={2} />;
        })}
        <line x1={STAIR_BOTTOM.x - 16} y1={STAIR_BOTTOM.y - 66} x2={STAIR_TOP.x + 6} y2={STAIR_TOP.y - 66} stroke="#f2c94c" strokeWidth={6} />
        {[0, 3, 6, 8].map((i) => (
          <line
            key={i}
            x1={STAIR_BOTTOM.x + i * 12}
            y1={STAIR_BOTTOM.y - i * 36 - 8}
            x2={STAIR_BOTTOM.x + i * 12 - 8}
            y2={STAIR_BOTTOM.y - i * 36 - 70}
            stroke="#f2c94c" strokeWidth={4}
          />
        ))}
        <text x={500} y={560} textAnchor="middle" fontSize={17} fontWeight={800} fill="#f2c94c" transform="rotate(-71 500 560)">
          樓梯
        </text>
      </g>

      {/* ---- lower deck: greenhouse ---- */}
      <g aria-hidden>
        {/* grow lights */}
        {[218, 70].map((x, i) => (
          <g key={i}>
            <rect x={x} y={i === 0 ? 396 : 528} width={i === 0 ? 216 : 364} height={10} fill="#ff8fb3" opacity={0.95} />
            <rect x={x} y={i === 0 ? 406 : 538} width={i === 0 ? 216 : 364} height={26} fill="#ff8fb3" opacity={0.12} />
          </g>
        ))}
        {props.magic && (
          <text x={245} y={424} textAnchor="middle" fontSize={26} className="sparkle">✨ ✨ ✨</text>
        )}
        {/* shelf boards under the plot rows */}
        <rect x={58} y={516} width={376} height={12} fill="#5a3d22" />
        <rect x={58} y={528} width={12} height={120} fill="#4a3018" />
        <rect x={422} y={528} width={12} height={120} fill="#4a3018" />
        {/* water tank + pipes */}
        <rect x={426} y={420} width={22} height={84} fill="#1d4d7a" stroke="#8fd8e8" strokeWidth={3} />
        <rect x={426} y={448} width={22} height={56} fill="#2f7fc4" />
        <path d="M426,436 L70,436 L70,500" fill="none" stroke="#8fd8e8" strokeWidth={5} />
        <circle cx={437} cy={436} r={5} fill="#8fd8e8" className="blink" />
      </g>
      <RoomLabel x={58} y={392} text="溫室種植區" color="#5fc94e" />

      {/* ---- lower deck: exercise ---- */}
      <g aria-hidden>
        <circle cx={592} cy={456} r={24} fill="#05081a" stroke="#8fa5cc" strokeWidth={6} />
        <circle cx={584} cy={448} r={2.8} fill="#fff" />
        {/* treadmill */}
        <rect x={592} y={630} width={104} height={16} fill="#26262f" stroke="#0a1024" strokeWidth={3} />
        <line x1={602} y1={639} x2={688} y2={639} stroke="#57a773" strokeWidth={5} strokeDasharray="10 7" className="treadmill-belt" />
        <rect x={682} y={556} width={12} height={76} fill="#46536e" />
        <rect x={656} y={544} width={52} height={20} fill="#0a1024" stroke="#5fc94e" strokeWidth={3} />
        <text x={682} y={559} textAnchor="middle" fontSize={14} fontWeight={800} fill="#5fc94e">RUN</text>
        {/* weights rack + mat */}
        <rect x={706} y={600} width={46} height={10} fill="#46536e" />
        <circle cx={716} cy={592} r={12} fill="#26262f" stroke="#8fa5cc" strokeWidth={3} />
        <circle cx={740} cy={592} r={10} fill="#26262f" stroke="#8fa5cc" strokeWidth={3} />
        <rect x={700} y={638} width={54} height={9} fill="#8e6cc8" />
        {/* wall chart */}
        <rect x={640} y={420} width={96} height={64} fill="#e8eefc" />
        <polyline points="648,468 668,448 686,456 706,432 728,438" fill="none" stroke="#e2574c" strokeWidth={4} />
        <text x={688} y={438} textAnchor="middle" fontSize={15} fontWeight={800} fill="#2b3358">體能表</text>
      </g>
      <RoomLabel x={560} y={392} text="運動區" color="#8e6cc8" />

      {/* ---- lower deck: hero berths + pet corner ---- */}
      <g aria-hidden>
        {[782, 852].map((x) => (
          <g key={x}>
            <rect x={x} y={452} width={54} height={196} fill="#46536e" stroke="#f2c94c" strokeWidth={4} />
            <rect x={x + 8} y={466} width={38} height={120} fill="#0e2a3a" />
            <rect x={x + 8} y={466} width={38} height={34} fill="#8fd8e8" opacity={0.35} />
            <circle cx={x + 27} cy={606} r={8} fill="#5fc94e" className="blink" />
            <rect x={x + 10} y={624} width={34} height={12} fill="#f2c94c" />
          </g>
        ))}
        <text x={809} y={444} textAnchor="middle" fontSize={16} fontWeight={800} fill="#f2c94c">休息艙</text>
        <text x={879} y={444} textAnchor="middle" fontSize={16} fontWeight={800} fill="#f2c94c">休息艙</text>
        {/* pet bed + bowl + crates */}
        <ellipse cx={918} cy={636} rx={34} ry={13} fill="#b23c34" />
        <ellipse cx={918} cy={630} rx={26} ry={10} fill="#e2574c" />
        <path d="M884,644 L902,644 L898,656 L888,656 Z" fill="#f2c94c" />
        <rect x={770} y={612} width={36} height={36} fill="#7a5a30" stroke="#0a1024" strokeWidth={3} />
        <line x1={770} y1={612} x2={806} y2={648} stroke="#0a1024" strokeWidth={3} />
        <line x1={806} y1={612} x2={770} y2={648} stroke="#0a1024" strokeWidth={3} />
      </g>
      <RoomLabel x={772} y={392} text="英雄・寵物" color="#f2c94c" />

      {/* walls with door gaps (drawn last, over room edges) */}
      <g fill="#8fa5cc" aria-hidden>
        <rect x={302} y={96} width={12} height={150} />
        <rect x={302} y={330} width={12} height={30} />
        <rect x={630} y={96} width={12} height={150} />
        <rect x={630} y={330} width={12} height={30} />
        <rect x={754} y={384} width={12} height={150} />
        <rect x={754} y={618} width={12} height={30} />
      </g>
      {/* open door panels */}
      <g fill="#5b6f96" stroke="#0a1024" strokeWidth={2} aria-hidden>
        <rect x={314} y={252} width={10} height={108} transform="rotate(24 314 360)" />
        <rect x={642} y={252} width={10} height={108} transform="rotate(-24 642 360)" />
        <rect x={766} y={540} width={10} height={108} transform="rotate(24 766 648)" />
      </g>

      {/* floors */}
      <rect x={46} y={352} width={454} height={8} fill="#57688c" />
      <rect x={560} y={352} width={394} height={8} fill="#57688c" />
      <rect x={46} y={640} width={908} height={8} fill="#57688c" />
      {/* engineering band under the lower deck */}
      <rect x={46} y={648} width={908} height={52} fill="#141d33" />
      {[120, 300, 480, 660, 840].map((x) => (
        <g key={x} aria-hidden>
          <rect x={x} y={660} width={90} height={28} fill="#24304f" stroke="#3a4560" strokeWidth={3} />
          <circle cx={x + 16} cy={674} r={6} fill="#5fc94e" className="blink" />
          <rect x={x + 30} y={668} width={48} height={6} fill="#3a4560" />
          <rect x={x + 30} y={678} width={34} height={6} fill="#3a4560" />
        </g>
      ))}
      <text x={500} y={694} textAnchor="middle" fontSize={16} fontWeight={700} fill="#5b6f96">
        ── 引擎・維生系統甲板 ──
      </text>
    </svg>
  );
});

// ------------------------------------------------------------ actor figure

function PixelPerson(props: { def: ActorDef; pose: Pose | "walk"; facing: 1 | -1 }) {
  const { def, pose, facing } = props;
  const walking = pose === "walk";
  const running = pose === "run";
  const legClass = walking || running ? "actor-leg" : undefined;
  const legStyle = running ? { animationDuration: "0.16s" } : undefined;
  if (def.kind === "pet") {
    return (
      <span aria-hidden className="block text-center leading-none" style={{ transform: `scaleX(${facing})` }}>
        <span
          className={`block ${walking ? "actor-bob" : ""}`}
          style={{ fontSize: "clamp(24px, 4.6cqw, 44px)" }}
        >
          {def.petIcon ?? "🐾"}
        </span>
      </span>
    );
  }
  return (
    <span aria-hidden className="relative block" style={{ transform: `scaleX(${facing})` }}>
     <span className={`block ${walking ? "actor-bob" : ""}`}>
      {def.kind === "hero" && def.hero ? (
        <span className="flex flex-col items-center">
          <HeroIcon hero={def.hero} size={44} />
          <svg viewBox="0 0 40 22" className="block w-[72%]" shapeRendering="crispEdges">
            <rect x={9} y={0} width={9} height={20} fill={def.color} className={legClass} style={legStyle} />
            <rect x={22} y={0} width={9} height={20} fill={def.color} className={legClass ? "actor-leg actor-leg-alt" : undefined} style={legStyle} />
            <rect x={8} y={18} width={12} height={4} fill="#15151d" />
            <rect x={21} y={18} width={12} height={4} fill="#15151d" />
          </svg>
        </span>
      ) : (
        <svg viewBox="0 0 40 58" className="block w-full" shapeRendering="crispEdges">
          {/* legs */}
          {pose === "sit" ? (
            <>
              <rect x={8} y={40} width={16} height={8} fill="#2b3358" />
              <rect x={18} y={46} width={8} height={10} fill="#2b3358" />
              <rect x={16} y={54} width={13} height={4} fill="#15151d" />
            </>
          ) : (
            <>
              <rect x={10} y={38} width={8} height={17} fill="#2b3358" className={legClass} style={legStyle} />
              <rect x={22} y={38} width={8} height={17} fill="#232a4a" className={legClass ? "actor-leg actor-leg-alt" : undefined} style={legStyle} />
              <rect x={8} y={53} width={12} height={5} fill="#15151d" />
              <rect x={21} y={53} width={12} height={5} fill="#15151d" />
            </>
          )}
          {/* torso: star outfit + accent */}
          <rect x={8} y={20} width={24} height={20} fill={def.color} />
          <rect x={8} y={34} width={24} height={5} fill="#0a1024" opacity={0.35} />
          <rect x={17} y={24} width={7} height={7} fill={def.crew?.avatar?.accent ?? "#e8eefc"} />
          <circle cx={20.5} cy={27.5} r={2.2} fill="#5fc94e" />
          {/* arms: forward when cooking / tending / exercising */}
          {pose === "cook" || pose === "tend" || pose === "exercise" ? (
            <>
              <rect x={28} y={24} width={12} height={7} fill={def.color} className={pose === "exercise" ? "actor-arm" : undefined} />
              <rect x={38} y={24} width={5} height={7} fill="#f0c297" />
              <rect x={2} y={22} width={7} height={15} fill={def.color} />
            </>
          ) : (
            <>
              <rect x={1} y={22} width={7} height={16} fill={def.color} className={walking || running ? "actor-arm" : undefined} style={legStyle} />
              <rect x={32} y={22} width={7} height={16} fill={def.color} className={walking || running ? "actor-arm actor-arm-alt" : undefined} style={legStyle} />
            </>
          )}
          {/* head + star hair style */}
          <rect x={11} y={2} width={18} height={18} fill={def.crew?.avatar?.skin ?? "#f0c297"} />
          <rect x={11} y={2} width={18} height={7} fill={def.hair} />
          <rect x={11} y={2} width={4} height={13} fill={def.hair} />
          {(def.crew?.avatar?.hairStyle === "long" || def.crew?.avatar?.hairStyle === "bob") && (
            <rect x={25} y={2} width={4} height={16} fill={def.hair} />
          )}
          {def.crew?.avatar?.hairStyle === "braid" && (
            <>
              <rect x={25} y={8} width={4} height={6} fill={def.hair} />
              <rect x={27} y={14} width={4} height={6} fill={def.hair} />
            </>
          )}
          {def.crew?.avatar?.hairStyle === "curly" && (
            <>
              <rect x={10} y={0} width={7} height={6} fill={def.hair} />
              <rect x={23} y={0} width={7} height={6} fill={def.hair} />
            </>
          )}
          {def.crew?.avatar?.accessory === "mic" && (
            <>
              <circle cx={31} cy={17} r={3} fill="#15151d" />
              <line x1={31} y1={20} x2={35} y2={28} stroke="#15151d" strokeWidth={2.4} />
            </>
          )}
          {def.crew?.avatar?.accessory === "bow" && (
            <path d="M31 4 Q38 12 31 22" stroke="#8a5a30" strokeWidth={2.6} fill="none" />
          )}
          {def.crew?.avatar?.accessory === "glasses" && (
            <>
              <rect x={15} y={11} width={6} height={5} fill="none" stroke="#15151d" strokeWidth={1.6} />
              <rect x={23} y={11} width={6} height={5} fill="none" stroke="#15151d" strokeWidth={1.6} />
            </>
          )}
          {(def.crew?.avatar?.accessory === "beard" || def.crew?.avatar?.accessory === "goatee") && (
            <rect x={15} y={17} width={11} height={4} fill={def.hair} opacity={0.9} />
          )}
          {pose === "lie" ? (
            <>
              <rect x={17} y={13} width={5} height={2} fill="#15151d" />
              <rect x={25} y={13} width={5} height={2} fill="#15151d" />
            </>
          ) : (
            <>
              <rect x={17} y={12} width={3} height={4} fill="#15151d" />
              <rect x={25} y={12} width={3} height={4} fill="#15151d" />
              <rect x={20} y={17} width={6} height={2} fill="#9c5a3c" />
            </>
          )}
        </svg>
      )}
     </span>
    </span>
  );
}

// ------------------------------------------------------------ plot fixture

function PlotFixture(props: {
  index: number;
  state: State;
  catalog: Catalog;
  nowMs: number;
  fetchedAt: number;
  magic: boolean;
  selected: boolean;
  onSelect: (index: number) => void;
}) {
  const { index, state, catalog, nowMs, fetchedAt, magic, selected, onSelect } = props;
  const slot = PLOT_SLOTS[index] ?? { x: 128, y: 648 };
  const plant = state.greenhouse.plots[index] ?? null;
  const info = plant ? plantStage(state, catalog, plant, nowMs, fetchedAt) : null;
  const label = !plant || !info
    ? `溫室第 ${index + 1} 格空位，點選種植`
    : `溫室第 ${index + 1} 格${info.crop.name}，成長 ${Math.round(info.progress * 100)}%${info.mature ? "，成熟可收成" : ""}，點選查看`;
  const icon = info ? (info.crop.stageIcons[info.stage] ?? "🌱") : null;
  const iconSize = info
    ? `clamp(${16 + info.stage * 4}px, ${2.6 + info.stage * 0.9}cqw, ${30 + info.stage * 9}px)`
    : undefined;
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={selected}
      onClick={() => onSelect(index)}
      className={`absolute flex flex-col items-center justify-end rounded-sm px-0.5 pb-0.5 text-center transition-shadow ${
        selected ? "shadow-[0_0_0_3px_var(--gold)]" : ""
      } ${info?.mature ? "shadow-[0_0_0_3px_var(--accent)]" : ""}`}
      style={{
        left: `${(slot.x / W) * 100}%`,
        top: `${(slot.y / H) * 100}%`,
        width: "11.6%",
        height: "16.5%",
        transform: "translate(-50%, -100%)",
        background: "rgba(8, 18, 12, 0.45)",
        zIndex: 6,
      }}
    >
      {magic && plant && (
        <span className="sparkle pointer-events-none absolute inset-x-0 top-0 text-[11px]" aria-hidden>✨✨</span>
      )}
      {!plant || !info ? (
        <span aria-hidden className="flex flex-col items-center">
          <span className="flex h-[3.2cqw] min-h-6 items-end text-lg opacity-50">🕳️</span>
          <span className="mt-0.5 w-full rounded-sm border-2 border-dashed border-[#5fc94e]/70 bg-[#2e2118] px-0.5 py-0.5 text-[10px] font-bold text-[#b7e4a8] sm:text-[11px]">
            ＋ 種植
          </span>
        </span>
      ) : (
        <span aria-hidden className="flex w-full flex-col items-center">
          {info.crop.id === "lettuce" ? (
            <span className="w-full px-0.5">
              {[0, 1].map((row) => (
                <span key={row} className="mb-0.5 flex justify-center gap-0.5 rounded-sm bg-[#1d4d7a] px-0.5 py-0.5 leading-none">
                  {[0, 1, 2].map((n) => (
                    <span key={n} style={{ fontSize: `clamp(11px, 2.2cqw, 20px)`, lineHeight: 1 }}>{icon}</span>
                  ))}
                </span>
              ))}
              <span className="block text-[9px] font-bold text-[#8fd8e8]">💧水耕架</span>
            </span>
          ) : info.crop.id === "potato" ? (
            <span className="flex flex-col items-center">
              <span style={{ fontSize: iconSize, lineHeight: 1 }}>{icon}</span>
              <span className="block h-[1.4cqw] min-h-2 w-[70%] rounded-b-md bg-[#7a4a21]" />
              <span className="text-[9px] font-bold text-[#c9a86a]">🪴土盆</span>
            </span>
          ) : info.crop.id === "tomato" ? (
            <span className="relative flex w-full flex-col items-center">
              <span className="flex w-[62%] justify-between">
                <span className="block h-[7cqw] max-h-16 min-h-8 w-1 bg-[#8a6a3a]" />
                <span className="block h-[7cqw] max-h-16 min-h-8 w-1 bg-[#8a6a3a]" />
              </span>
              <span className="absolute inset-x-0 top-0" style={{ fontSize: iconSize, lineHeight: 1 }}>{icon}</span>
              <span className="text-[9px] font-bold text-[#7ee8a2]">🎋藤架</span>
            </span>
          ) : (
            <span className="relative flex flex-col items-center">
              <span
                className="flex items-end justify-center"
                style={{ fontSize: iconSize, lineHeight: 1, transition: "font-size 0.6s ease" }}
              >
                {icon}
              </span>
              {info.mature && <span className="absolute -right-1 top-0 text-sm">🍎</span>}
              <span className="text-[9px] font-bold text-[#7ee8a2]">🌳果樹</span>
            </span>
          )}
          <span className="mt-0.5 block h-1.5 w-full overflow-hidden rounded-sm bg-black/70">
            <span
              className="block h-full"
              style={{
                width: `${Math.round(info.progress * 100)}%`,
                background: info.mature ? "var(--accent)" : "var(--gold)",
              }}
            />
          </span>
          <span className="mt-0.5 rounded-sm bg-black/65 px-1 text-[10px] font-bold leading-tight text-white sm:text-[11px]">
            {info.crop.name.replace("太空", "")}
            <span className={info.mature ? "text-[var(--accent)]" : "text-[var(--gold)]"}>
              {info.mature ? "・成熟🧺" : `・${Math.round(info.progress * 100)}%`}
            </span>
          </span>
        </span>
      )}
    </button>
  );
}

// ------------------------------------------------------------ lounge scene

export function LoungeScene(props: {
  state: State;
  catalog: Catalog;
  nowMs: number;
  fetchedAt: number;
  crewOs: CrewOsEntry[];
  readOnly: boolean;
}) {
  const { state, catalog, nowMs, fetchedAt, crewOs, readOnly } = props;
  const [selectedActor, setSelectedActor] = useState<string | null>(null);
  // Tapping a crew member first pops the floating small Earth photo;
  // tapping that photo opens the full file in the HUD strip below.
  const [floatActor, setFloatActor] = useState<string | null>(null);
  const [showFullProfile, setShowFullProfile] = useState(false);
  const [selectedPlot, setSelectedPlot] = useState<number | null>(null);
  useEffect(() => {
    if (!floatActor) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-crew-float], [data-crew-tap]")) return;
      setFloatActor(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFloatActor(null);
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [floatActor]);
  const [notice, setNotice] = useState("");
  const [frameNow, setFrameNow] = useState(() => Date.now());
  const runtimesRef = useRef(new Map<string, Runtime>());
  const queryClient = useQueryClient();
  const mut = useMutation({
    mutationFn: async (fn: () => Promise<{ message: string }>) => await fn(),
    onSuccess: (r) => {
      setNotice(r.message);
      queryClient.invalidateQueries({ queryKey: ["mission"] });
    },
    onError: (e) => setNotice(friendlyError(e)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["mission"] }),
  });

  const alive = state.crew.filter((c) => c.alive !== false);
  const dead = state.crew.filter((c) => c.alive === false);
  const magicHero = state.temporaryCrew.some(
    (h) => h.heroId === "witch" || h.heroId === "strange",
  );
  const plantedCount = state.greenhouse.plots.filter(Boolean).length;

  const defs = useMemo<ActorDef[]>(() => {
    const list: ActorDef[] = [];
    alive.forEach((crew, i) => {
      list.push({
        key: `crew-${crew.starId ?? crew.name}`,
        kind: "crew",
        // Nickname is the primary name (log-consistent); the scene tag
        // adds the star short name beside it, HUD shows the full star name.
        name: crewNickname(crew),
        shortName: crewTagName(crew),
        starName: crew.starName,
        role: crew.role,
        color: crew.avatar?.outfit ?? CREW_COLORS[i % CREW_COLORS.length] ?? "#e2574c",
        hair: crew.avatar?.hair ?? HAIR_COLORS[i % HAIR_COLORS.length] ?? "#2b2118",
        crew,
        health: crew.health,
        morale: crew.morale,
        detail: crew.health < 50
          ? "健康警戒，盡量休息養傷"
          : crew.morale < 40
            ? "心情低落，需要放鬆交流"
            : `${crew.age ?? ""} 歲・${(crew.personality ?? []).join("、")}`,
      });
    });
    state.temporaryCrew.forEach((h) => {
      const hero = catalog.heroes.find((x) => x.id === h.heroId);
      if (!hero) return;
      const remainingDays = Math.max(0, (h.expiresAtCrewSec - state.crewGameSec) / 86400);
      list.push({
        key: `hero-${h.heroId}`,
        kind: "hero",
        name: hero.name,
        role: `${hero.title}・臨時船員`,
        color: hero.color,
        hair: "#15151d",
        hero,
        detail: `${hero.ability}・來自${h.sourceName}・剩餘停留約 ${remainingDays.toFixed(1)} 遊戲日`,
      });
    });
    state.pets.forEach((pet) => {
      list.push({
        key: `pet-${pet.name}`,
        kind: "pet",
        name: pet.name,
        role: `${pet.species}・船上寵物`,
        color: "#f2c94c",
        hair: "#15151d",
        petIcon: pet.icon,
        detail: `來自${pet.sourceName}，在船上到處逛，提升船員心情`,
      });
    });
    return list;
    // alive/dead derive from state.crew; recompute when the roster changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.crew, state.temporaryCrew, state.pets, state.crewGameSec, catalog]);

  // Latest OS line per crew member -> speech bubble over their head.
  const latestOs = useMemo(() => {
    const map = new Map<string, CrewOsEntry>();
    for (const entry of crewOs) {
      // Entries may carry nickname, star name or short name; map them
      // onto the crew member's nickname (the primary name).
      const key = findCrewByAnyName(state, entry.crewName)?.name ?? entry.crewName;
      if (!map.has(key)) map.set(key, entry);
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crewOs, state.crew]);
  const speakers = defs.filter((d) => d.kind === "crew" && latestOs.has(d.name));
  const speakerKey = speakers.length > 0
    ? speakers[Math.floor(frameNow / 7000) % speakers.length]?.key
    : undefined;

  // Ensure a runtime for every actor (idempotent; survives refetches so
  // nobody teleports when new state arrives).
  const runtimes = runtimesRef.current;
  defs.forEach((def, index) => {
    if (runtimes.has(def.key)) return;
    const spotId = def.kind === "pet"
      ? "petBed"
      : def.kind === "hero"
        ? (["heroPod", "sofaB", "weights", "tendA"][index % 4] as string)
        : (def.health ?? 100) < 50
          ? "bunkLow"
          : (INITIAL_SPOTS[index % INITIAL_SPOTS.length] as string);
    const station = stationById(spotId);
    const jitter = ((hashCode(def.key) % 5) - 2) * 7;
    runtimes.set(def.key, {
      x: station.x + jitter,
      y: station.y,
      deck: station.deck,
      facing: jitter >= 0 ? 1 : -1,
      stationId: station.id,
      targetStationId: station.id,
      activity: station.activities[hashCode(def.key) % station.activities.length] ?? station.room,
      pose: station.pose,
      waypoints: [],
      dwellUntil: Date.now() + 2500 + index * 2200,
      rng: hashCode(def.key) || 1,
    });
  });
  for (const key of [...runtimes.keys()]) {
    if (!defs.some((d) => d.key === key)) runtimes.delete(key);
  }

  const defsRef = useRef(defs);
  defsRef.current = defs;
  const crewHourRef = useRef(12);
  crewHourRef.current = ((state.crewGameSec / 3600) % 24 + 24) % 24;

  // Walking engine: ~30fps rAF, pauses automatically when hidden,
  // fully static under prefers-reduced-motion.
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    const step = (t: number) => {
      raf = requestAnimationFrame(step);
      const dtMs = Math.min(100, t - last);
      last = t;
      acc += dtMs;
      if (acc < 33) return;
      const dt = acc / 1000;
      acc = 0;
      const now = Date.now();
      const map = runtimesRef.current;
      for (const def of defsRef.current) {
        const rt = map.get(def.key);
        if (!rt) continue;
        if (rt.waypoints.length === 0 && now >= rt.dwellUntil) {
          const target = pickNextStation(def, rt, map, crewHourRef.current);
          const jitter = target.pose === "lie" || target.pose === "run"
            ? 0
            : ((hashCode(def.key + target.id) % 5) - 2) * 8;
          rt.targetStationId = target.id;
          rt.waypoints = buildWaypoints(rt, target, jitter);
          rt.pose = "walk";
          rt.activity = `前往${target.room}`;
        }
        const next = rt.waypoints[0];
        if (next) {
          const dx = next.x - rt.x;
          const dy = next.y - rt.y;
          const dist = Math.hypot(dx, dy);
          const speed = def.kind === "pet" ? 165 : def.kind === "hero" ? 132 : 112;
          const move = speed * dt;
          if (Math.abs(dx) > 3) rt.facing = dx > 0 ? 1 : -1;
          if (dist <= move) {
            rt.x = next.x;
            rt.y = next.y;
            rt.waypoints.shift();
            if (rt.waypoints.length === 0) {
              const station = stationById(rt.targetStationId);
              rt.stationId = station.id;
              rt.deck = station.deck;
              rt.pose = station.pose;
              rt.activity =
                station.activities[Math.floor(nextRandom(rt) * station.activities.length)] ??
                station.room;
              const base = station.pose === "lie" ? 20000 : def.kind === "pet" ? 8000 : 13000;
              rt.dwellUntil = now + base + nextRandom(rt) * 9000;
            }
          } else {
            rt.x += (dx / dist) * move;
            rt.y += (dy / dist) * move;
            // deck follows the staircase midpoint so z-order stays sane
            rt.deck = rt.y < (FLOOR_Y[0] ?? 360) + 130 ? 0 : 1;
          }
        }
      }
      setFrameNow(now);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);

  const selectedDef = defs.find((d) => d.key === selectedActor) ?? null;
  const floatDef = defs.find((d) => d.key === floatActor && d.kind === "crew" && d.crew) ?? null;
  const selectedRt = selectedDef ? runtimes.get(selectedDef.key) : undefined;
  const plotPlant = selectedPlot !== null ? (state.greenhouse.plots[selectedPlot] ?? null) : null;
  const plotInfo = plotPlant ? plantStage(state, catalog, plotPlant, nowMs, fetchedAt) : null;
  const seeds = Math.floor(state.resources.seeds ?? 0);
  const water = Math.floor(state.resources.water ?? 0);
  const parts = Math.floor(state.resources.parts ?? 0);

  return (
    <section aria-label="船內休息室剖面場景" className="mt-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-0.5">
        <h2 className="pixel-font text-lg font-bold">🛋️ 船內休息室・「{state.shipName}」生活甲板</h2>
        <span className="text-sm text-[var(--dim)]">
          {readOnly
            ? "朋友觀看模式（唯讀）：角色照樣走動，只能看不能操作"
            : "點角色看狀態，點溫室種植格種植／收成"}
        </span>
        <span className="ml-auto flex flex-wrap gap-1.5 text-xs font-bold">
          <span className="rounded bg-[var(--surface2)] px-2 py-1">⭐ 船員 {alive.length} 人</span>
          <span className="rounded bg-[var(--surface2)] px-2 py-1">🦸 英雄 {state.temporaryCrew.length} 位</span>
          <span className="rounded bg-[var(--surface2)] px-2 py-1">🌿 溫室 {plantedCount}/{state.greenhouse.plots.length} 格</span>
          {state.pets.length > 0 && (
            <span className="rounded bg-[var(--surface2)] px-2 py-1">
              {state.pets.map((p) => `${p.icon}${p.name}`).join("・")}
            </span>
          )}
        </span>
      </div>

      {/* the ship cross-section, full-bleed */}
      <div className="-mx-3 mt-2 sm:-mx-4">
        <div
          className="relative mx-auto w-[min(100%,108vh)] overflow-hidden border-y-4 border-black bg-[#05081a] [container-type:inline-size]"
          style={{ aspectRatio: `${W} / ${H}` }}
        >
          <ShipInterior
            shipName={state.shipName}
            traveling={Boolean(state.leg)}
            magic={magicHero}
            deadKey={dead.map((c) => crewNickname(c)).join("|")}
          />

          {/* greenhouse plots inside the scene */}
          {state.greenhouse.plots.map((_, i) => (
            <PlotFixture
              key={i}
              index={i}
              state={state}
              catalog={catalog}
              nowMs={nowMs}
              fetchedAt={fetchedAt}
              magic={magicHero}
              selected={selectedPlot === i}
              onSelect={(idx) => {
                setSelectedPlot(idx);
                setSelectedActor(null);
                setNotice("");
              }}
            />
          ))}

          {/* walking characters */}
          {defs.map((def) => {
            const rt = runtimes.get(def.key);
            if (!rt) return null;
            const station = stationById(rt.targetStationId);
            const os = def.kind === "crew" ? latestOs.get(def.name) : undefined;
            const showBubble = Boolean(os) && (speakerKey === def.key || selectedActor === def.key);
            const lying = rt.pose === "lie";
            return (
              <button
                key={def.key}
                type="button"
                data-crew-tap
                aria-label={def.kind === "crew"
                  ? `查看船員${def.crew ? crewDisplayName(def.crew) : def.name}地球小照片（${def.role}），目前${rt.activity}`
                  : `查看${def.kind === "hero" ? "英雄" : "寵物"}${def.name}（${def.role}），目前${rt.activity}`}
                aria-pressed={selectedActor === def.key}
                onClick={() => {
                  setSelectedPlot(null);
                  if (def.kind === "crew" && def.crew) {
                    if (floatActor === def.key) {
                      // Second tap on the same crew member closes it.
                      setFloatActor(null);
                      setSelectedActor(null);
                      setShowFullProfile(false);
                      return;
                    }
                    setSelectedActor(def.key);
                    setFloatActor(def.key);
                    setShowFullProfile(false);
                    return;
                  }
                  setFloatActor(null);
                  setShowFullProfile(false);
                  setSelectedActor(def.key);
                }}
                className="absolute flex flex-col items-center justify-end"
                style={{
                  left: `${(rt.x / W) * 100}%`,
                  top: `${(rt.y / H) * 100}%`,
                  width: "clamp(40px, 7cqw, 72px)",
                  height: "clamp(52px, 10.5cqw, 104px)",
                  transform: "translate(-50%, -100%)",
                  zIndex: 10 + Math.round(rt.y / 12),
                }}
              >
                {showBubble && os && (
                  <span
                    className="pointer-events-none absolute bottom-full z-20 mb-5 w-28 rounded-lg rounded-bl-none border-2 border-black bg-white px-2 py-1 text-left text-[10px] font-bold leading-snug text-[#14213d] shadow-[0_3px_0_rgba(0,0,0,0.5)] sm:w-44 sm:text-xs"
                    style={{
                      transform: `translateX(${rt.x < 190 ? "38%" : rt.x > 810 ? "-38%" : "0"})`,
                    }}
                    aria-label={`${def.name}的船員 OS`}
                  >
                    💭 {os.text.length > 38 ? `${os.text.slice(0, 38)}…` : os.text}
                  </span>
                )}
                <span
                  className={`pointer-events-none absolute bottom-full mb-0.5 whitespace-nowrap rounded px-1.5 py-px text-[10px] font-bold leading-tight sm:text-[11px] ${
                    selectedActor === def.key
                      ? "bg-[var(--gold)] text-black"
                      : "bg-black/65 text-white"
                  }`}
                >
                  {def.shortName ?? def.name}
                </span>
                <span
                  aria-hidden
                  className="pointer-events-none absolute bottom-1 left-1/2 h-2 w-[72%] -translate-x-1/2 rounded-full bg-black/45"
                />
                <span
                  className="relative block w-[78%]"
                  style={
                    lying
                      ? { transform: "rotate(-82deg) translateY(38%)", transformOrigin: "50% 85%" }
                      : rt.pose === "sit"
                        ? { transform: "translateY(16%)" }
                        : rt.pose === "run"
                          ? { transform: `rotate(${rt.facing * 5}deg)` }
                          : undefined
                  }
                >
                  <PixelPerson def={def} pose={rt.pose} facing={rt.facing} />
                  {rt.pose !== "walk" && (
                    <span
                      aria-hidden
                      className={`absolute -right-2 top-0 rounded-full bg-black/65 px-1 text-[11px] leading-tight ${
                        lying ? "zzz-float" : ""
                      }`}
                    >
                      {station.icon}
                    </span>
                  )}
                </span>
              </button>
            );
          })}

          {defs.length === 0 && (
            <p className="absolute inset-x-0 top-[42%] z-20 text-center text-sm font-bold text-white [text-shadow:0_2px_0_#000]">
              {state.phase === "prelaunch"
                ? "尚未發射：生活甲板已布置好，船員上船後會在這裡走動生活。"
                : "船上目前沒有船員……"}
            </p>
          )}
        </div>
      </div>

      {/* HUD strip under the scene: selected character / plot / hint */}
      <div className="mt-2 min-h-16 rounded border-[3px] border-[var(--border)] bg-[var(--surface)] px-3 py-2">
        {notice && (
          <p className="mb-1.5 rounded border-2 border-[var(--accent)] bg-[var(--surface2)] px-2.5 py-1.5 text-sm font-bold" role="status">
            {notice}
          </p>
        )}
        {selectedDef ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <p className="text-base font-bold">
              {selectedDef.kind === "pet" ? `${selectedDef.petIcon ?? "🐾"} ` : ""}
              {selectedDef.name}
              {selectedDef.starName && selectedDef.starName !== selectedDef.name && (
                <span className="ml-1.5 text-sm font-normal text-[var(--dim)]">· {selectedDef.starName}</span>
              )}
              <span className="ml-2 text-sm text-[var(--gold)]">{selectedDef.role}</span>
            </p>
            <p className="text-sm">
              目前：<strong>{selectedRt?.activity ?? "在船內活動"}</strong>
              {selectedRt && selectedRt.pose !== "walk" && (
                <span className="text-[var(--dim)]">（{stationById(selectedRt.stationId).room}）</span>
              )}
            </p>
            {selectedDef.kind === "crew" && (
              <span className="flex items-center gap-3 text-sm">
                <span>健康 <strong className="pixel-font">{Math.round(selectedDef.health ?? 0)}%</strong></span>
                <span>心情 <strong className="pixel-font">{Math.round(selectedDef.morale ?? 0)}%</strong></span>
              </span>
            )}
            <p className="text-sm text-[var(--dim)]">{selectedDef.detail}</p>
            {selectedDef.kind === "crew" && selectedDef.crew && !showFullProfile && (
              <p className="w-full text-xs text-[var(--dim)]">
                📸 已跳出{selectedDef.name}的浮動地球小照片，點小照片或「完整檔案」看年紀、個性與技能；點其他地方關閉。
              </p>
            )}
            {selectedDef.kind === "crew" && selectedDef.crew && showFullProfile && (
              <div className="w-full">
                <CrewProfileCard
                  crew={selectedDef.crew}
                  catalog={catalog}
                  activity={selectedRt?.activity ?? "在船內活動"}
                  latestOs={latestOs.get(selectedDef.name)?.text}
                />
              </div>
            )}
            <button
              type="button"
              className="block-btn ml-auto bg-[var(--surface2)] px-2.5 py-1 text-xs"
              onClick={() => {
                setSelectedActor(null);
                setFloatActor(null);
                setShowFullProfile(false);
              }}
            >
              關閉
            </button>
          </div>
        ) : selectedPlot !== null ? (
          <div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <p className="font-bold">
                🌿 溫室第 {selectedPlot + 1} 格
                {plotInfo
                  ? `・${plotInfo.crop.name}（${STAGE_LABELS[plotInfo.stage]}，成長 ${Math.round(plotInfo.progress * 100)}%）`
                  : "・空位"}
              </p>
              <span className="text-xs text-[var(--dim)]">
                種子 {seeds} 包・水 {water} 公升・零件 {parts}
                {magicHero ? "・✨ 英雄魔法催生中" : ""}
                {state.tech.includes("greenhouse") ? "・太空溫室加速中" : ""}
              </span>
              <button
                type="button"
                className="block-btn ml-auto bg-[var(--surface2)] px-2.5 py-1 text-xs"
                onClick={() => setSelectedPlot(null)}
              >
                關閉
              </button>
            </div>
            {readOnly ? (
              <p className="mt-1 text-sm text-[var(--dim)]">
                觀看模式只能看植物長大，種植與收成由船長操作。
                {plotInfo && !plotInfo.mature ? `約再 ${((1 - plotInfo.progress) * plotInfo.crop.growDays).toFixed(1)} 遊戲日成熟。` : ""}
              </p>
            ) : !plotPlant ? (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {catalog.crops.map((crop) => {
                  const afford = seeds >= crop.seedCost && water >= crop.waterCost && parts >= crop.partsCost;
                  return (
                    <button
                      key={crop.id}
                      type="button"
                      disabled={mut.isPending || !afford || state.phase === "prelaunch"}
                      aria-label={`在場景溫室第 ${selectedPlot + 1} 格種植${crop.name}`}
                      className="block-btn bg-[var(--accent)] px-2.5 py-1.5 text-left text-xs text-[var(--on-accent)] sm:text-sm"
                      onClick={() =>
                        mut.mutate(async () => await api.plantCrop({ plotIndex: selectedPlot, cropId: crop.id }))
                      }
                    >
                      {crop.stageIcons[4]} 種{crop.name}
                      <span className="block text-[11px] font-normal opacity-85">
                        {crop.growDays} 日成熟・食物 +{crop.foodYield}・種子 {crop.seedCost}・水 {crop.waterCost}
                        {crop.partsCost > 0 ? `・零件 ${crop.partsCost}` : ""}
                        {!afford ? "・資源不足" : ""}
                      </span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  disabled={mut.isPending || parts < 10}
                  className="block-btn bg-[var(--surface2)] px-2.5 py-1.5 text-xs sm:text-sm"
                  onClick={() => mut.mutate(async () => await api.exchangeSeeds({}))}
                >
                  零件 -10 換種子 +1 包
                </button>
                {state.phase === "prelaunch" && (
                  <span className="self-center text-sm text-[var(--dim)]">發射後才能種植。</span>
                )}
              </div>
            ) : plotInfo ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span className="text-sm text-[var(--dim)]">
                  {plotInfo.mature
                    ? `成熟了！收成食物 +${Math.round(plotInfo.crop.foodYield * (state.tech.includes("greenhouse") ? 1.25 : 1) * (1 + crewSkillEffects(state, catalog).botanyYield))}${plotInfo.crop.regrowDays > 0 ? `，留株每 ${plotInfo.crop.regrowDays} 日再結果` : "，並留種 +1 包"}。`
                    : `約再 ${((1 - plotInfo.progress) * plotInfo.crop.growDays).toFixed(1)} 遊戲日成熟（離線也繼續長）。`}
                </span>
                <button
                  type="button"
                  disabled={mut.isPending || !plotInfo.mature}
                  aria-label={`收成場景溫室第 ${selectedPlot + 1} 格的${plotInfo.crop.name}`}
                  className="block-btn bg-[var(--gold)] px-3 py-1.5 text-sm text-black"
                  onClick={() => mut.mutate(async () => await api.harvestCrop({ plotIndex: selectedPlot }))}
                >
                  🧺 收成{plotInfo.crop.name}
                </button>
                <button
                  type="button"
                  disabled={mut.isPending}
                  aria-label={`移除場景溫室第 ${selectedPlot + 1} 格的${plotInfo.crop.name}`}
                  className="block-btn bg-[var(--bg)] px-2.5 py-1.5 text-xs text-[var(--red)]"
                  onClick={() => mut.mutate(async () => await api.clearPlot({ plotIndex: selectedPlot }))}
                >
                  移除
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-[var(--dim)]">
            船員、英雄與寵物在甲板間走動：煮飯冒煙、跑步機運動、沙發聊天、照顧植物、回床鋪睡覺，
            OS 氣泡會跟著說話的人。
            {magicHero ? "✨ 英雄魔法正在催生溫室植物。" : ""}
            {dead.length > 0
              ? `🕯 紀念牆上掛著 ${dead.map((c) => crewDisplayName(c)).join("、")} 的黑白紀念照片。`
              : ""}
            {readOnly ? "（唯讀觀看，點船員可看地球小照片）" : "點船員先跳出浮動地球小照片、點種植格互動；往下滑看船員狀態、物資與船員 OS。"}
          </p>
        )}
      </div>
      {floatDef?.crew && (
        <CrewPhotoFloat
          key={floatDef.key}
          crew={floatDef.crew}
          onOpenProfile={() => {
            setFloatActor(null);
            setShowFullProfile(true);
          }}
          onClose={() => setFloatActor(null)}
        />
      )}
    </section>
  );
}
