// 宇宙任務遊戲（單線程版）— server actions.
//
// One global mission row (id = 1) is the only timeline: every viewer reads
// the same state, a reload or a new device resumes the same progress, and
// nothing ever forks. Control is fully open for now (owner's decision
// 2026-12-12): no key/token gate on mutations. The auth table and the
// unlock/lock actions are kept intact so locking can be re-enabled later
// without a data migration; the optional `token` request field stays
// accepted so older clients keep working. Progress advances from real
// timestamps on every read, so the mission keeps flying while nobody is
// watching, and a hazard event left unanswered past its deadline is
// auto-bypassed instead of stalling the mission forever.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import * as schema from "./schema";
import { generateSlitherlink, validateSlitherlink } from "./slitherlink";
import {
  EXPLORATION_REWARDS,
  EXPLORATION_SIZES,
  EXPLORATION_WINDOW_MS,
  explorationReward,
  explorationStatus,
  type ExplorationTask,
} from "./exploration";

// ---------------------------------------------------------------- catalog

const C_KM_S = 299_792.458;

export const ENGINES = [
  { id: "chem", name: "化學火箭引擎", speedKmS: 11, initial: true, desc: "可靠的傳統推進，台北發射台的標準配備。" },
  { id: "sail", name: "太陽光帆", speedKmS: 24, initial: true, desc: "不耗燃料，靠陽光推著走，離太陽越遠越慢。" },
  { id: "ion", name: "離子引擎", speedKmS: 32, initial: true, desc: "推力小但極省燃料，長途巡航的好選擇。" },
  { id: "nuclear", name: "核熱引擎", speedKmS: 55, initial: true, desc: "反應爐加熱推進劑，初始引擎中最快，也最重。" },
  { id: "fusion", name: "核融合引擎", speedKmS: 0.05 * C_KM_S, initial: false, desc: "以月球氦-3 為燃料，0.05 倍光速。" },
  { id: "antimatter", name: "反物質引擎", speedKmS: 0.7 * C_KM_S, initial: false, desc: "反物質湮滅推進，0.7 倍光速；船員時間會明顯變慢（相對論時間膨脹）。" },
  { id: "warp", name: "曲速引擎（科幻）", speedKmS: 10 * C_KM_S, initial: false, desc: "以奇異物質扭曲時空，等效 10 倍光速。此為科幻設定，現實物理不允許。" },
] as const;

export const ITEMS = [
  { id: "food", name: "太空食物包", unit: "箱", weightKg: 18, maxQty: 40, resource: "food", amount: 30, desc: "每箱約 30 公斤可食份量。" },
  { id: "water", name: "飲用水", unit: "桶", weightKg: 25, maxQty: 40, resource: "water", amount: 50, desc: "每桶 50 公升，回收系統會讓它更耐用。" },
  { id: "oxygen", name: "氧氣瓶", unit: "瓶", weightKg: 14, maxQty: 40, resource: "oxygen", amount: 20, desc: "每瓶 20 公斤氧氣。" },
  { id: "fuel", name: "推進燃料", unit: "槽", weightKg: 60, maxQty: 20, resource: "fuel", amount: 100, desc: "繞行、逃離與機動都要燒燃料。" },
  { id: "medicine", name: "醫療包", unit: "組", weightKg: 6, maxQty: 20, resource: "medicine", amount: 5, desc: "治療傷病，維持船員健康。" },
  { id: "parts", name: "備用零件", unit: "箱", weightKg: 22, maxQty: 20, resource: "parts", amount: 10, desc: "維修與研發的基礎材料。" },
  { id: "solar", name: "太陽能板", unit: "組", weightKg: 30, maxQty: 10, resource: "power", amount: 60, desc: "提供電力儲備，採礦與武器都要用電。" },
  { id: "seeds", name: "溫室種子", unit: "包", weightKg: 4, maxQty: 10, resource: "seeds", amount: 1, desc: "在船艙溫室種植食物植物，也用於研發太空溫室。" },
  { id: "drill", name: "採礦鑽頭", unit: "組", weightKg: 45, maxQty: 6, resource: "drill", amount: 1, desc: "沒有鑽頭就挖不到元素。" },
  { id: "armorplate", name: "裝甲板", unit: "片", weightKg: 35, maxQty: 12, resource: "armorplate", amount: 1, desc: "研發船體裝甲的材料。" },
  { id: "laserparts", name: "雷射組件", unit: "組", weightKg: 16, maxQty: 8, resource: "laserparts", amount: 1, desc: "研發雷射武器的核心組件。" },
  { id: "missiles", name: "飛彈", unit: "枚", weightKg: 28, maxQty: 12, resource: "missiles", amount: 1, desc: "迎戰外星人時的一次性火力。" },
  { id: "comms", name: "通訊陣列", unit: "組", weightKg: 12, maxQty: 6, resource: "comms", amount: 1, desc: "掃描新行星的訊號品質更好。" },
  { id: "books", name: "娛樂與書籍", unit: "箱", weightKg: 8, maxQty: 10, resource: "books", amount: 1, desc: "長途航行維持士氣。" },
] as const;

export const DESTINATIONS = [
  { id: "earth", name: "地球・台北", distFromEarthKm: 0, color: "#4da3ff", mine: "", mineName: "", diameterKm: 12742, bodyType: "岩石行星・海洋與大陸", ring: "無環", desc: "任務起點：台北發射場。" },
  { id: "moon", name: "月球", distFromEarthKm: 384_400, color: "#cfd6e4", mine: "he3", mineName: "氦-3", diameterKm: 3474, bodyType: "岩石衛星・隕石坑", ring: "無環", desc: "第一站。月壤富含氦-3，是核融合的理想燃料。" },
  { id: "mars", name: "火星", distFromEarthKm: 225_000_000, color: "#ff7a4d", mine: "iron", mineName: "鐵礦與水冰", diameterKm: 6779, bodyType: "岩石行星・極冠與峽谷", ring: "無環", desc: "第二站。平均距離約 2.25 億公里（實際隨軌道變化）。" },
  { id: "belt", name: "黃帶區（小行星帶）", distFromEarthKm: 400_000_000, color: "#f2c94c", mine: "rareMetal", mineName: "稀有金屬", diameterKm: 0, bodyType: "小行星帶（代表天體穀神星直徑約 940 km）", ring: "無環", desc: "火星與木星之間的小行星帶，稀有金屬的寶庫。" },
  { id: "jupiter", name: "木星", distFromEarthKm: 778_000_000, color: "#e0a878", mine: "hydrogen", mineName: "氫燃料", diameterKm: 139820, bodyType: "氣態巨行星・條紋與大紅斑", ring: "極淡環（塵埃環）", desc: "太陽系最大的行星，輻射強烈但燃料豐富。" },
  { id: "saturn", name: "土星", distFromEarthKm: 1_430_000_000, color: "#e8d29a", mine: "hydrogen", mineName: "氫與氦", diameterKm: 116460, bodyType: "氣態巨行星・明顯冰粒光環", ring: "明顯光環", desc: "光環由冰粒組成，可採集水冰補給。" },
  { id: "kuiper", name: "古柏帶", distFromEarthKm: 6_000_000_000, color: "#8fd8e8", mine: "ice", mineName: "甲烷冰", diameterKm: 0, bodyType: "古柏帶（代表天體冥王星直徑約 2,377 km）", ring: "無環", desc: "海王星外側的冰質天體帶，冥王星的家。" },
  { id: "oort", name: "歐特雲", distFromEarthKm: 15_000_000_000_000, color: "#b8c8ff", mine: "antimatter", mineName: "反物質微粒", diameterKm: 0, bodyType: "彗星雲（非單一天體）", ring: "—", desc: "太陽系最外圍的彗星雲，極稀有的反物質在此被偵測到（遊戲設定）。" },
  { id: "proxima", name: "比鄰星", distFromEarthKm: 40_100_000_000_000, color: "#ff9a8a", mine: "exotic", mineName: "奇異物質", diameterKm: 214500, bodyType: "紅矮星", ring: "—", desc: "離太陽最近的恆星，4.246 光年外。" },
  { id: "galactic", name: "銀河系中心", distFromEarthKm: 246_000_000_000_000_000, color: "#ffe9a8", mine: "exotic", mineName: "奇異物質", diameterKm: 0, bodyType: "超大質量黑洞人馬座 A*", ring: "吸積盤", desc: "約 26,000 光年外，超大質量黑洞人馬座 A* 所在之處。" },
] as const;


// Solar-system bodies for the proportional planet explorer. diameterKm is
// the real mean diameter; the client renders a true linear comparison
// strip (Jupiter ~11x Earth) plus a log-scaled map so small bodies stay
// visible, and draws every surface procedurally (blocky Minecraft-style
// texture: continents, craters, bands, red spot, rings, polar caps).
export const PLANETS = [
  { id: "sun", name: "太陽", diameterKm: 1392700, color: "#ffd23c", accent: "#ff8a3c", type: "恆星", ring: "—", features: "光球與日冕，太陽系 99.86% 質量" },
  { id: "mercury", name: "水星", diameterKm: 4879, color: "#b8a89a", accent: "#6e6257", type: "岩石行星", ring: "無環", features: "滿布隕石坑，晝夜溫差極大" },
  { id: "venus", name: "金星", diameterKm: 12104, color: "#e8c88a", accent: "#c98a4b", type: "岩石行星", ring: "無環", features: "濃厚硫酸雲層，表面高溫高壓" },
  { id: "earth", name: "地球", diameterKm: 12742, color: "#4da3ff", accent: "#5fc94e", type: "岩石行星", ring: "無環", features: "海洋、大陸、雲層與極冠，台北在這裡" },
  { id: "moon", name: "月球", diameterKm: 3474, color: "#cfd6e4", accent: "#8a94a8", type: "岩石衛星", ring: "無環", features: "隕石坑與月海，氦-3 藏在月壤" },
  { id: "mars", name: "火星", diameterKm: 6779, color: "#ff7a4d", accent: "#a83c1e", type: "岩石行星", ring: "無環", features: "紅色沙漠、極冠、水手號峽谷" },
  { id: "jupiter", name: "木星", diameterKm: 139820, color: "#e0a878", accent: "#c0392b", type: "氣態巨行星", ring: "極淡塵埃環", features: "雲帶條紋與大紅斑（比地球還大的風暴）" },
  { id: "saturn", name: "土星", diameterKm: 116460, color: "#e8d29a", accent: "#b89a5a", type: "氣態巨行星", ring: "明顯冰粒光環", features: "光環寬約 28 萬 km、厚僅約 10 公尺量級" },
  { id: "uranus", name: "天王星", diameterKm: 50724, color: "#8fd8e8", accent: "#4a9ab8", type: "冰巨行星", ring: "淡環（側躺自轉）", features: "甲烷大氣呈青色，自轉軸幾乎躺平" },
  { id: "neptune", name: "海王星", diameterKm: 49244, color: "#5a7dff", accent: "#2c3d9e", type: "冰巨行星", ring: "淡環", features: "深藍色，太陽系最強的風" },
] as const;

export const TECHS = [
  { id: "shield", name: "能量防護罩", desc: "抵擋太空風暴與外星人反擊，座艙戰鬥時反擊傷害大幅減少。", cost: { rareMetal: 2, parts: 20 } },
  { id: "armor", name: "強化船體裝甲", desc: "以裝甲板與鐵礦加固船體。", cost: { armorplate: 3, iron: 4 } },
  { id: "laser", name: "雷射武器", desc: "座艙武器：連發低傷、每發耗電力 5，迎戰時不再只靠飛彈。", cost: { laserparts: 2, rareMetal: 1 } },
  { id: "missileSys", name: "飛彈發射系統", desc: "座艙武器升級：飛彈命中半徑與傷害提升，精準鎖定弱點。", cost: { parts: 15, iron: 3 } },
  { id: "greenhouse", name: "太空溫室", desc: "種植成長加速 1.5 倍、收成 +25%，食物消耗減半、士氣提升。", cost: { seeds: 2, parts: 10 } },
  { id: "recycler", name: "高效回收系統", desc: "水與氧氣消耗減半。", cost: { parts: 20 } },
  { id: "fusionEngine", name: "核融合引擎", desc: "以氦-3 驅動，0.05 倍光速。", cost: { he3: 5, rareMetal: 2 } },
  { id: "antimatterEngine", name: "反物質引擎", desc: "0.7 倍光速，船員時間膨脹效應明顯。", cost: { antimatter: 3, rareMetal: 3 } },
  { id: "warpEngine", name: "曲速引擎（科幻）", desc: "等效 10 倍光速，邁向銀河深處。", cost: { exotic: 2, antimatter: 2 } },
] as const;

export const ROLES = ["指揮官", "駕駛員", "工程師", "醫生", "科學家", "植物學家", "通訊官", "礦工"] as const;

// Greenhouse crops. Growth is tracked in crew game-seconds (see advance()),
// so plants keep growing offline and at whatever time multiplier is set.
// stageIcons: 種子 → 發芽 → 幼苗 → 植株 → 成熟/結果 (the client also scales
// the icon up as the plant grows). Repeat crops (tomato, fruit tree) stay
// planted after harvest and regrow fruit; others return a seed pack when
// harvested so planting is sustainable.
export const PLOT_COUNT = 6;
export const CROPS = [
  {
    id: "lettuce", name: "太空生菜", growDays: 3, regrowDays: 0,
    seedCost: 1, waterCost: 8, partsCost: 0, foodYield: 18, oxygenYield: 2,
    stageIcons: ["🌰", "🌱", "🌿", "🥬", "🥬"],
    desc: "長得快的水耕生菜，3 個遊戲日收成。",
  },
  {
    id: "potato", name: "太空馬鈴薯", growDays: 7, regrowDays: 0,
    seedCost: 1, waterCost: 12, partsCost: 0, foodYield: 42, oxygenYield: 3,
    stageIcons: ["🌰", "🌱", "🌿", "🪴", "🥔"],
    desc: "熱量扎實的主食，7 個遊戲日收成。",
  },
  {
    id: "tomato", name: "太空番茄", growDays: 10, regrowDays: 4,
    seedCost: 1, waterCost: 16, partsCost: 2, foodYield: 55, oxygenYield: 4,
    stageIcons: ["🌰", "🌱", "🌿", "🪴", "🍅"],
    desc: "10 個遊戲日結果，之後每 4 天再收一輪。",
  },
  {
    id: "appleTree", name: "蘋果果樹", growDays: 24, regrowDays: 8,
    seedCost: 2, waterCost: 30, partsCost: 5, foodYield: 85, oxygenYield: 10,
    stageIcons: ["🌰", "🌱", "🌿", "🌳", "🌳"],
    desc: "從種子長成大樹要 24 個遊戲日，之後每 8 天結果一輪，成熟時還會產氧。",
  },
] as const;
const cropOf = (id: string) => CROPS.find((c) => c.id === id);

// Avengers temporary crew. Encountered at asteroid / small-planet
// exploration tasks; inviting costs supplies (the cost covers their stay,
// so they add no daily consumption) and they leave after stayDays of crew
// game-time — offline time counts, at whatever time multiplier is set.
// Icons are drawn client-side from representative colors/symbols only;
// no official artwork or logos. Ability bonuses stack with hard caps
// (see heroEffects / advance).
export const HEROES = [
  { id: "ironman", name: "鋼鐵人", title: "天才工程師", ability: "航行速度 +25%、燃料消耗 -30%", desc: "改裝推進系統，讓火箭飛得更快更省燃料。", inviteCost: { food: 20, parts: 15 }, stayDays: 14, color: "#c0392b", accent: "#f2c94c" },
  { id: "captain", name: "美國隊長", title: "精神領袖", ability: "船員心情目標 +15、健康恢復更快且上限更高", desc: "帶隊訓練與鼓舞士氣，船員精神和體力都提升。", inviteCost: { food: 25, water: 20 }, stayDays: 14, color: "#2456a6", accent: "#e8eefc" },
  { id: "thor", name: "雷神索爾", title: "雷電之神", ability: "事件傷害 -50%、電力持續補充、維修更便宜有效", desc: "以雷電為船供電，風暴與攻擊也傷不了我們太多。", inviteCost: { food: 30, water: 15 }, stayDays: 12, color: "#7a4a21", accent: "#ffd23c" },
  { id: "hulk", name: "浩克", title: "力量擔當", ability: "採礦產量 ×2、探險物資 +20%", desc: "一拳碎岩，採礦與搬運補給都事半功倍。", inviteCost: { food: 40, water: 25 }, stayDays: 10, color: "#3f9e4d", accent: "#1d4d26" },
  { id: "widow", name: "黑寡婦", title: "情報專家", ability: "數迴看答案成本 -50%", desc: "先行偵察探險地形，解謎答案的代價大幅降低。", inviteCost: { food: 15, parts: 8 }, stayDays: 14, color: "#22242e", accent: "#ff5252" },
  { id: "hawkeye", name: "鷹眼", title: "神射手", ability: "探險物資獎勵 +30%", desc: "眼力精準，總能找到更多可用物資。", inviteCost: { food: 18, water: 15 }, stayDays: 12, color: "#5b3a8e", accent: "#c3a6ff" },
  { id: "strange", name: "奇異博士", title: "至尊法師", ability: "植物成長速度 ×2", desc: "以魔法加速溫室時間，植物長得飛快。", inviteCost: { food: 20, water: 25 }, stayDays: 12, color: "#8e2f2f", accent: "#f2c94c" },
  { id: "witch", name: "緋紅女巫", title: "混沌魔法", ability: "植物成長 ×1.8、船員心情 +5", desc: "混沌魔法催生植物，也讓船艙氣氛更溫暖。", inviteCost: { food: 20, water: 20 }, stayDays: 12, color: "#a61e4d", accent: "#ff8fb3" },
  { id: "spiderman", name: "蜘蛛人", title: "鄰家英雄", ability: "船員心情目標 +12", desc: "笑話不斷，長途航行也不無聊。", inviteCost: { food: 15, water: 12 }, stayDays: 10, color: "#c22f2f", accent: "#2456a6" },
  { id: "panther", name: "黑豹", title: "瓦干達國王", ability: "研發材料成本 -25%", desc: "帶來先進科技，研發所需材料大幅減少。", inviteCost: { food: 20, parts: 12 }, stayDays: 14, color: "#15151d", accent: "#cfd6e4" },
] as const;
const heroOf = (id: string) => HEROES.find((h) => h.id === id);
// Cockpit weapons. Availability and ammo come from research + resources:
// laser needs the 雷射武器 tech and burns power per shot (fast, low
// damage); missiles are finite carried ammo (slow, high damage, wider
// hit radius, boosted further by 飛彈發射系統). The server validates and
// deducts every shot — ammo/power can never go negative.
export const WEAPONS = [
  {
    id: "laser", name: "雷射炮", requiresTech: "laser", ammoResource: "power",
    ammoCost: 5, cooldownMs: 800, radius: 0.13, bodyRadius: 0.3,
    damageWeak: 30, damageCritical: 45, damageGraze: 10,
    desc: "連發低傷：冷卻 0.8 秒、每發耗電力 5，需先研發雷射武器。",
  },
  {
    id: "missile", name: "飛彈", requiresTech: "", ammoResource: "missiles",
    ammoCost: 1, cooldownMs: 2500, radius: 0.19, bodyRadius: 0.34,
    damageWeak: 65, damageCritical: 100, damageGraze: 30,
    desc: "高傷範圍：冷卻 2.5 秒、每發耗飛彈 1 枚（數量有限）；研發飛彈發射系統後命中半徑與傷害提升。",
  },
] as const;
export const MAX_TEMPORARY_CREW = 3;
export const WEIGHT_LIMIT_KG = 2200;
export const CREW_WEIGHT_KG = 90; // per crew member incl. suit & personal gear
export const SPEEDS = [1, 60, 3600, 86400] as const;

// ------------------------------------------------------------------- state

type Crew = {
  name: string; role: string; health: number; morale: number;
  // v7: a crew member who dies when supplies run out stays on the roster
  // as a black-and-white memorial portrait; alive=false stops consumption.
  alive?: boolean; diedAt?: number | null; deathCause?: string | null;
};
type Pet = { name: string; species: string; icon: string; joinedAt: number; sourceName: string };
type Base = {
  id: string; name: string; locationId: string | null; sourceName: string;
  distFromEarthKm: number; establishedAt: number; level: number;
};
type SupplyMission = {
  id: string; source: "earth" | "base"; sourceName: string;
  calledAt: number; etaAt: number; status: "enroute" | "arrived" | "cancelled";
  extra: boolean; economyIndex: number | null; shipName: string | null;
};
type EarthNews = {
  id: string; date: string; title: string; summary: string;
  source: string; url: string; receivedAt: number;
};
type Planet = { id: string; name: string; type: string; desc: string; resource: string; color: string };
type GameEvent = {
  id: string; kind: string; title: string; desc: string; createdAt?: number; deadlineAt?: number;
  // v7 alien aiming: weak-point centre in 0..1 panel coordinates + shots.
  weakPoint?: { x: number; y: number }; shotsLeft?: number; enemyName?: string;
  // v8 cockpit combat: enemy HP, a moving weak point (position = weakPoint
  // reflected inside its bounds by velocity since weakPointAt, computed
  // identically by server and client), and a server-enforced cooldown.
  enemyHp?: number; enemyMaxHp?: number;
  weakPointVel?: { x: number; y: number }; weakPointAt?: number;
  cooldownUntil?: number;
};
// One greenhouse plot. growthSec accumulates crew game-seconds in advance();
// mature when growthSec >= crop.growDays * 86400.
type Plant = { cropId: string; growthSec: number; plantedAt: number; harvestCount: number };
// A hero encountered at an exploration task. The offer rides along with the
// task (including while it sits in the deferred queue), so missing the
// 1-hour window never loses the invitation; it ends when invited, declined,
// or the task is completed/removed.
type HeroOffer = {
  heroId: string;
  status: "offered" | "invited" | "declined";
  inviteCost: Record<string, number>;
  stayDays: number;
};
// An invited hero aboard as temporary crew. Departure is measured in crew
// game-seconds (expiresAtCrewSec), so offline time and the time multiplier
// both count exactly like plant growth and travel.
type TemporaryCrew = {
  heroId: string;
  joinedAt: number; // real timestamp
  expiresAtCrewSec: number;
  stayDays: number;
  sourceName: string;
};

type State = {
  version: number;
  phase: "prelaunch" | "traveling" | "arrived";
  launchedAt: number | null;
  lastTickAt: number;
  speed: number;
  crew: Crew[];
  engineId: string;
  resources: Record<string, number>;
  elements: Record<string, number>;
  tech: string[];
  hull: number;
  currentId: string;
  leg: { fromId: string; toId: string; distanceKm: number; traveledKm: number; departedAt: number } | null;
  discovered: Planet[];
  pendingEvent: GameEvent | null;
  eventFlags: string[];
  earthGameSec: number;
  crewGameSec: number;
  lastSummary: string | null;
  minigameLastAt: number;
  mineCount: number;
  scanCount: number;
  seed: number;
  // v4: greenhouse planting + exploration (Slitherlink) tasks. Older saves
  // lack these; loadState fills the defaults below.
  greenhouse: { plots: (Plant | null)[] };
  explorationTasks: ExplorationTask[];
  nextExplorationAt: number; // real timestamp of the next encounter
  explorationSolvedCount: number;
  harvestCount: number;
  // v5: Avengers temporary crew + paid answer reveal on exploration tasks.
  temporaryCrew: TemporaryCrew[];
  heroOfferCount: number;
  heroInvitedCount: number;
  // v6: crew OS dialogue. Generated outside the artifact (Ollama models on
  // the owner's VM, driven by the main agent / cron) and appended through
  // the appendCrewOs action; the artifact itself never calls localhost.
  // crewOsBatchIds makes re-sent batches idempotent.
  crewOs: CrewOsEntry[];
  crewOsBatchIds: string[];
  // v7: survival / rescue / bases / earth news / weapons.
  shipName: string;
  shipGeneration: number;
  pets: Pet[];
  bases: Base[];
  supplyMissions: SupplyMission[];
  waitingForRescue: boolean;
  rescueCount: number;
  alienVictories: number;
  missionEnded: boolean;
  endedAt: number | null;
  endReason: string | null;
  // Injected from outside (main agent / cron reads markets + world news);
  // the artifact never fetches stock or news APIs itself. index: 100 is
  // neutral, higher = stronger economy = faster Earth rescue ship.
  worldEconomy: { date: string; index: number; summary: string; updatedAt: number } | null;
  earthNews: EarthNews[];
};

type CrewOsTag = "normal" | "funny" | "argument" | "important";
type CrewOsEntry = {
  id: string;
  batchId: string;
  crewName: string;
  role: string;
  model: string;
  text: string;
  tag: CrewOsTag;
  createdAt: number; // epoch ms
};
// Storage caps: dialogue is flavor/review material, not mission-critical,
// so the oldest entries and batch ids roll off instead of growing forever.
const CREW_OS_MAX_ENTRIES = 600;
const CREW_OS_MAX_BATCH_IDS = 300;
const CREW_OS_RECENT = 20;

// Bump when the state shape grows. loadState merges stored JSON over
// freshState defaults, so missing fields from older saves get defaults,
// unknown fields are preserved untouched, and no save ever needs a reset.
const STATE_VERSION = 8;
// Real-time window to answer a hazard event (asteroid etc.) before the
// ship auto-bypasses it. Stored as an absolute deadline timestamp so a
// frozen/backgrounded client or an offline return still resolves it.
const EVENT_RESPONSE_MS = 60_000;

function freshState(now: number): State {
  return {
    version: STATE_VERSION,
    phase: "prelaunch",
    launchedAt: null,
    lastTickAt: now,
    speed: 60,
    crew: [],
    engineId: "chem",
    resources: {},
    elements: {},
    tech: [],
    hull: 100,
    currentId: "earth",
    leg: null,
    discovered: [],
    pendingEvent: null,
    eventFlags: [],
    earthGameSec: 0,
    crewGameSec: 0,
    lastSummary: null,
    minigameLastAt: 0,
    mineCount: 0,
    scanCount: 0,
    seed: Math.floor(Math.random() * 2 ** 31),
    greenhouse: { plots: Array.from({ length: PLOT_COUNT }, () => null) },
    explorationTasks: [],
    // 0 = an encounter is due on the next tick after launch, so the crew
    // meets a first asteroid/small planet soon after this update ships.
    nextExplorationAt: 0,
    explorationSolvedCount: 0,
    harvestCount: 0,
    temporaryCrew: [],
    heroOfferCount: 0,
    heroInvitedCount: 0,
    crewOs: [],
    crewOsBatchIds: [],
    shipName: "台北號",
    shipGeneration: 1,
    pets: [],
    bases: [],
    supplyMissions: [],
    waitingForRescue: false,
    rescueCount: 0,
    alienVictories: 0,
    missionEnded: false,
    endedAt: null,
    endReason: null,
    worldEconomy: null,
    earthNews: [],
  };
}

function rng(state: State): number {
  // mulberry32, state carried in the mission row so every viewer agrees.
  state.seed = (state.seed + 0x6d2b79f5) | 0;
  let t = state.seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const engineOf = (id: string) => ENGINES.find((e) => e.id === id) ?? ENGINES[0];
const destOf = (id: string) => DESTINATIONS.find((d) => d.id === id) ?? DESTINATIONS[0];
const res = (s: State, k: string) => s.resources[k] ?? 0;
const elem = (s: State, k: string) => s.elements[k] ?? 0;

const EVENT_POOL: { kind: string; title: string; desc: string }[] = [
  { kind: "blackhole", title: "偵測到黑洞引力異常", desc: "前方出現小型黑洞的引力透鏡效應，航線正被拉偏。繞行要燒燃料，硬闖可能撕裂船體。" },
  { kind: "storm", title: "太空風暴來襲", desc: "恆星風暴帶著高能粒子撲向火箭，電子設備與船員都暴露在輻射下。" },
  { kind: "aliens", title: "不明飛行物接近", desc: "一艘外星飛行器與我們保持平行，訊號無法解讀，武器系統開始充能。" },
  { kind: "planet", title: "發現未登錄行星", desc: "感測器掃到一顆未登錄的行星，表面疑似有水冰與礦脈。停靠補給，或繼續趕路？" },
  { kind: "asteroid", title: "小行星群擋路", desc: "一片小行星群橫在航線上，撞擊風險很高。繞行要燒燃料，迎戰可用雷射／飛彈擊碎。" },
  { kind: "debris", title: "碎片雲擋路", desc: "一片高速碎片雲橫在航線上，撞擊風險很高。" },
  { kind: "alienCreature", title: "外星生物逼近", desc: "一隻巨大的太空生物朝火箭游來，觸手拍打船體。研發的雷射武器可以瞄準牠的弱點發射；沒有武器就只能逃跑或丟出物資引開牠。" },
];

const ASTEROID_CODES = ["XK", "QZ", "MR", "TW", "VB", "HJ", "KP", "ND"];
const SMALL_PLANET_NAMES = ["玉兔", "黑潮", "蘭嶼", "澎湖", "阿里山", "墾丁", "福爾摩沙", "新竹"];

const heroPresent = (s: State, id: string) => s.temporaryCrew.some((h) => h.heroId === id);

/** Instantaneous ability factors for actions taken right now (mine,
 *  research, submit, answer reveal). Caps keep stacking bounded. */
function heroEffects(s: State) {
  return {
    speedFactor: heroPresent(s, "ironman") ? 1.25 : 1,
    plantFactor: Math.min(2.2, (heroPresent(s, "strange") ? 2 : 1) * (heroPresent(s, "witch") ? 1.8 : 1)),
    moraleBonus: Math.min(25, (heroPresent(s, "captain") ? 15 : 0) + (heroPresent(s, "spiderman") ? 12 : 0) + (heroPresent(s, "witch") ? 5 : 0)),
    explorationBonus: Math.min(0.5, (heroPresent(s, "hulk") ? 0.2 : 0) + (heroPresent(s, "hawkeye") ? 0.3 : 0)),
    answerDiscount: heroPresent(s, "widow") ? 0.5 : 0,
    researchDiscount: heroPresent(s, "panther") ? 0.25 : 0,
    mineFactor: heroPresent(s, "hulk") ? 2 : 1,
  };
}

/** Pick a hero not already aboard and not already offered on another task. */
function makeHeroOffer(s: State): HeroOffer | null {
  if (s.temporaryCrew.length >= MAX_TEMPORARY_CREW) return null;
  const offeredIds = new Set(
    s.explorationTasks.map((t) => t.heroOffer?.status === "offered" ? t.heroOffer.heroId : null).filter(Boolean),
  );
  const candidates = HEROES.filter((h) => !heroPresent(s, h.id) && !offeredIds.has(h.id));
  if (candidates.length === 0) return null;
  const hero = candidates[Math.floor(rng(s) * candidates.length)] ?? candidates[0]!;
  s.heroOfferCount += 1;
  return { heroId: hero.id, status: "offered", inviteCost: { ...hero.inviteCost }, stayDays: hero.stayDays };
}

const RESOURCE_NAMES: Record<string, string> = {
  food: "食物", water: "飲用水", oxygen: "氧氣", fuel: "燃料", parts: "零件", seeds: "種子",
};
const costText = (cost: Record<string, number>) =>
  Object.entries(cost).map(([k, v]) => `${RESOURCE_NAMES[k] ?? k} ${v}`).join("＋");
/** Missing-supplies description, or null when affordable. Never deducts. */
function missingText(s: State, cost: Record<string, number>): string | null {
  const missing = Object.entries(cost)
    .filter(([k, v]) => res(s, k) < v)
    .map(([k, v]) => `${RESOURCE_NAMES[k] ?? k}需要 ${v}，目前 ${Math.floor(res(s, k))}`);
  return missing.length ? missing.join("；") : null;
}
function deductCost(s: State, cost: Record<string, number>): void {
  for (const [k, v] of Object.entries(cost)) s.resources[k] = res(s, k) - v;
}

/** Encounter: a nearby asteroid / small planet becomes an exploration task
 *  with a 1-hour landing window. Distinct from hazard events — travel never
 *  waits for it, and missing the window only queues it at half reward. */
function spawnExploration(s: State, now: number): string {
  const isPlanet = rng(s) < 0.45;
  let sourceName: string;
  if (isPlanet) {
    const known = s.discovered.length > 0 && rng(s) < 0.5 ? s.discovered[0] : undefined;
    sourceName = known
      ? `小星球「${known.name}」`
      : `小星球「${SMALL_PLANET_NAMES[Math.floor(rng(s) * SMALL_PLANET_NAMES.length)] ?? "玉兔"}星」`;
  } else {
    const code = ASTEROID_CODES[Math.floor(rng(s) * ASTEROID_CODES.length)] ?? "XK";
    sourceName = `小行星 2026-${code}${1 + Math.floor(rng(s) * 89)}`;
  }
  const task: ExplorationTask = {
    id: `exp-${now}-${Math.floor(rng(s) * 1e9)}`,
    sourceKind: isPlanet ? "planet" : "asteroid",
    sourceName,
    createdAt: now,
    deadlineAt: now + EXPLORATION_WINDOW_MS,
    status: "offered",
    queuedNotified: false,
    size: null,
    clues: [],
    solution: [],
    startedAt: null,
    timelyLocked: false,
    hintsUsed: 0,
    answerRevealed: false,
    answerCostPaid: null,
    // First encounter after this update always brings a hero; later ones
    // usually do (65%) while a berth is free.
    heroOffer: s.heroOfferCount === 0 || rng(s) < 0.65 ? makeHeroOffer(s) : null,
  };
  s.explorationTasks = [...s.explorationTasks, task].slice(-12);
  s.nextExplorationAt = now + Math.round((3 + rng(s) * 3) * 3600_000);
  const hero = task.heroOffer ? heroOf(task.heroOffer.heroId) : undefined;
  return `偵測到${sourceName}！1 小時內降落探險（數迴解謎）可得完整物資，逾時會自動存入待處理探險任務、物資減半。航行不會因此停下。` +
    (hero ? `另外，${hero.name}也在那裡，可以邀請他／她上船幫忙（邀請機會會隨任務暫存，不會因逾時消失）。` : "");
}


// ------------------------------------------------- v7 survival helpers

const aliveCrew = (s: State) => s.crew.filter((c) => c.alive !== false);
/** World-economy speed factor for Earth rescue ships: index 100 = neutral. */
const economyFactor = (s: State) =>
  clamp((s.worldEconomy?.index ?? 100) / 100, 0.5, 1.8);
function currentDistFromEarthKm(s: State): number {
  if (s.leg) {
    const from = destOf(s.leg.fromId).distFromEarthKm;
    const to = destOf(s.leg.toId).distFromEarthKm;
    const f = clamp(s.leg.traveledKm / Math.max(1, s.leg.distanceKm), 0, 1);
    return from + (to - from) * f;
  }
  return destOf(s.currentId).distFromEarthKm;
}
/** Days of food/water/oxygen left for the living crew (min of the three). */
function enduranceDays(s: State): number {
  const n = Math.max(1, aliveCrew(s).length);
  const food = res(s, "food") / (n * (s.tech.includes("greenhouse") ? 0.45 : 0.9));
  const recycle = s.tech.includes("recycler") ? 0.5 : 1;
  const water = res(s, "water") / (n * 2.2 * recycle);
  const oxygen = res(s, "oxygen") / (n * 0.84 * recycle);
  return Math.min(food, water, oxygen);
}
const NEW_CREW_POOL = [
  { name: "小晴", role: "醫生" }, { name: "阿拓", role: "工程師" },
  { name: "奈奈", role: "植物學家" }, { name: "子維", role: "通訊官" },
  { name: "阿樺", role: "礦工" }, { name: "依庭", role: "科學家" },
  { name: "建宏", role: "駕駛員" }, { name: "小筑", role: "指揮官" },
];
const PET_POOL = [
  { name: "麻糬", species: "太空貓", icon: "🐱" },
  { name: "豆豆", species: "太空狗", icon: "🐶" },
  { name: "泡泡", species: "太空兔", icon: "🐰" },
  { name: "小藍", species: "太空鸚鵡", icon: "🦜" },
];
const SHIP_NAMES = ["台北號", "福爾摩沙號", "玉山號", "黑潮號", "蘭嶼號", "澎湖號", "阿里山號", "墾丁號", "新竹號", "星塵號"];

/** Mark crew at 0 health as deceased (memorial roster), log + mourning OS. */
function processDeaths(s: State, now: number, cause: string, commits: string[]): void {
  for (const c of s.crew) {
    if (c.alive === false || c.health > 0) continue;
    c.alive = false;
    c.health = 0;
    c.morale = 0;
    c.diedAt = now;
    c.deathCause = cause;
    commits.push(`船員過世：${c.name}（${c.role}）${cause}，全船默哀，遺照已以黑白紀念形式留在船艙`);
    const speaker = aliveCrew(s)[0];
    s.crewOs = [
      ...s.crewOs,
      {
        id: `mourning-${now}-${c.name}`,
        batchId: "ship-record",
        crewName: speaker?.name ?? "任務紀錄",
        role: speaker?.role ?? "船上紀錄",
        model: "船上紀錄",
        text: `${c.name}走了……我們會帶著他／她的份繼續飛下去。${cause}，這筆帳我們記在心裡，救援一定要趕上。`,
        tag: "important" as const,
        createdAt: now,
      },
    ].slice(-CREW_OS_MAX_ENTRIES);
    s.lastSummary = `🕯 ${c.name}（${c.role}）過世了（${cause}）。船艙裡留下了黑白紀念照片。請盡快求救或補給，別再失去任何人。`;
  }
  if (s.crew.length > 0 && aliveCrew(s).length === 0 && !s.missionEnded) {
    s.missionEnded = true;
    s.endedAt = now;
    s.endReason = "全體船員過世";
    s.waitingForRescue = false;
    commits.push("任務結束：全體船員過世，火箭成為宇宙中的紀念碑");
    s.lastSummary = "全體船員過世，任務結束。火箭靜靜漂流，成為宇宙中的紀念碑。可以選擇重新開始一條新任務線。";
  }
}

const ENGINE_TIERS = ["chem", "sail", "ion", "nuclear", "fusion", "antimatter", "warp"];
/** A supply mission reaches the ship. First arrival wins the race and (from
 *  Earth) swaps in a new ship with new crew or a pet; later arrivals are
 *  extra supply only. */
function deliverSupply(s: State, m: SupplyMission, now: number, commits: string[]): void {
  m.status = "arrived";
  const isFirst = !m.extra;
  if (m.source === "earth" && isFirst) {
    const add = { food: 180, water: 250, oxygen: 120, fuel: 200, parts: 30, medicine: 10, seeds: 2 };
    for (const [k, v] of Object.entries(add)) s.resources[k] = res(s, k) + v;
    s.shipGeneration += 1;
    const oldShip = s.shipName;
    s.shipName = SHIP_NAMES[Math.min(s.shipGeneration - 1, SHIP_NAMES.length - 1)] ?? `星塵${s.shipGeneration}號`;
    s.hull = 100;
    // Earth sometimes invents a newer ship: upgrade chance rises with the
    // world economy (strong markets fund faster, better rescue ships).
    let upgradeText = "";
    const tier = ENGINE_TIERS.indexOf(s.engineId);
    const nextEngine = ENGINE_TIERS[tier + 1];
    const upgradeChance = clamp(0.35 + (economyFactor(s) - 1) * 0.5, 0.15, 0.85);
    if (nextEngine && rng(s) < upgradeChance) {
      s.engineId = nextEngine;
      const techFor: Record<string, string> = { fusion: "fusionEngine", antimatter: "antimatterEngine", warp: "warpEngine" };
      const t = techFor[nextEngine];
      if (t && !s.tech.includes(t)) s.tech.push(t);
      upgradeText = `地球最新發明的${engineOf(nextEngine).name}也裝上了，新船更快！`;
    }
    // New crew member or a pet joins (pet when the roster is full).
    let joinText = "";
    const wantPet = aliveCrew(s).length >= 8 || rng(s) < 0.4;
    if (wantPet) {
      const pet = PET_POOL[Math.floor(rng(s) * PET_POOL.length)] ?? PET_POOL[0]!;
      if (!s.pets.some((x) => x.name === pet.name)) {
        s.pets.push({ ...pet, joinedAt: now, sourceName: m.sourceName });
        joinText = `新船還帶來寵物${pet.icon}${pet.name}（${pet.species}），船員心情提升。`;
      }
    } else {
      const cand = NEW_CREW_POOL.find((c) => !s.crew.some((x) => x.name === c.name)) ??
        { name: `新船員${s.shipGeneration}`, role: "科學家" };
      s.crew.push({ name: cand.name, role: cand.role, health: 100, morale: 85, alive: true, diedAt: null, deathCause: null });
      joinText = `新船員${cand.name}（${cand.role}）加入任務。`;
    }
    s.waitingForRescue = false;
    const msg = `🚀 地球救援船抵達！全員換上新飛船「${s.shipName}」（第 ${s.shipGeneration} 代，取代${oldShip}），船體全新、物資補給：食物 +180、水 +250、氧氣 +120、燃料 +200、零件 +30。${upgradeText}${joinText}`;
    s.lastSummary = msg;
    commits.push(`救援抵達：換乘新飛船${s.shipName}（第 ${s.shipGeneration} 代）${upgradeText ? `，換裝${engineOf(s.engineId).name}` : ""}`);
  } else if (m.source === "base" && isFirst) {
    const add = { food: 90, water: 120, oxygen: 60, fuel: 80, parts: 15, medicine: 5, seeds: 1 };
    for (const [k, v] of Object.entries(add)) s.resources[k] = res(s, k) + v;
    s.waitingForRescue = false;
    s.lastSummary = `📦 基地物資艙抵達（${m.sourceName}）：食物 +90、水 +120、氧氣 +60、燃料 +80、零件 +15。先撐過去了！`;
    commits.push(`基地物資艙抵達：${m.sourceName}`);
  } else {
    const add = { food: 60, water: 80, oxygen: 40, fuel: 60, parts: 10 };
    for (const [k, v] of Object.entries(add)) s.resources[k] = res(s, k) + v;
    s.lastSummary = `📦 額外補給抵達（${m.sourceName}）：食物 +60、水 +80、氧氣 +40、燃料 +60、零件 +10。`;
    commits.push(`額外補給抵達：${m.sourceName}`);
  }
  // Race settled: anything still enroute becomes extra supply.
  for (const other of s.supplyMissions) {
    if (other.status === "enroute" && !other.extra) {
      other.extra = true;
      commits.push(`補給競速結果：${m.sourceName}先到，${other.sourceName}改為額外補給（預計 ${new Date(other.etaAt).toISOString()} 抵達）`);
    }
  }
}
function processSupplyArrivals(s: State, now: number, commits: string[]): void {
  const due = s.supplyMissions
    .filter((m) => m.status === "enroute" && now >= m.etaAt)
    .sort((a, b) => a.etaAt - b.etaAt);
  for (const m of due) deliverSupply(s, m, now, commits);
  // Keep the list bounded: enroute + most recent finished.
  s.supplyMissions = [
    ...s.supplyMissions.filter((m) => m.status === "enroute"),
    ...s.supplyMissions.filter((m) => m.status !== "enroute").slice(-6),
  ];
}

// ------------------------------------------------------ v8 cockpit combat

export const WEAK_BOUNDS = { minX: 0.2, maxX: 0.8, minY: 0.25, maxY: 0.75 };
/** Reflect a coordinate inside [lo, hi] (triangle wave) so the weak point
 *  bounces around the cockpit viewport deterministically. */
function reflect(v: number, lo: number, hi: number): number {
  const span = hi - lo;
  if (span <= 0) return lo;
  let t = (v - lo) % (2 * span);
  if (t < 0) t += 2 * span;
  return lo + (t <= span ? t : 2 * span - t);
}
/** Current weak-point position at `now` — the client mirrors this exact
 *  formula so the glowing weak point it shows is where the server judges. */
function weakPointAtTime(ev: GameEvent, now: number): { x: number; y: number } {
  const base = ev.weakPoint ?? { x: 0.5, y: 0.5 };
  const vel = ev.weakPointVel ?? { x: 0, y: 0 };
  const dt = Math.max(0, (now - (ev.weakPointAt ?? now)) / 1000);
  return {
    x: reflect(base.x + vel.x * dt, WEAK_BOUNDS.minX, WEAK_BOUNDS.maxX),
    y: reflect(base.y + vel.y * dt, WEAK_BOUNDS.minY, WEAK_BOUNDS.maxY),
  };
}
/** Fill v8 combat fields on an alien event (new spawns and legacy saves
 *  alike) without touching anything else about the mission. */
function ensureCombat(ev: GameEvent, now: number, rand: () => number): void {
  if (ev.kind !== "aliens" && ev.kind !== "alienCreature") return;
  if (ev.enemyHp === undefined) {
    ev.enemyMaxHp = 100;
    ev.enemyHp = 100;
    ev.shotsLeft = Math.max(ev.shotsLeft ?? 3, 8);
  }
  ev.enemyMaxHp = ev.enemyMaxHp ?? 100;
  ev.weakPoint = ev.weakPoint ?? { x: 0.5, y: 0.5 };
  if (!ev.weakPointVel) {
    const speed = 0.05 + rand() * 0.06;
    const angle = rand() * Math.PI * 2;
    ev.weakPointVel = { x: Math.cos(angle) * speed, y: Math.sin(angle) * speed * 0.7 };
  }
  ev.weakPointAt = ev.weakPointAt ?? ev.createdAt ?? now;
  ev.enemyName = ev.enemyName ?? (ev.kind === "aliens" ? "外星飛船" : "外星生物");
}

/** Advance the mission by real elapsed time. Returns commit messages. */
function advance(s: State, now: number): string[] {
  const commits: string[] = [];
  if (s.phase === "prelaunch" || s.missionEnded) {
    s.lastTickAt = now;
    return commits;
  }
  const realElapsed = Math.max(0, (now - s.lastTickAt) / 1000);
  const eventExpired = !!s.pendingEvent?.deadlineAt && now >= s.pendingEvent.deadlineAt;
  const explorationDue = now >= s.nextExplorationAt;
  const supplyDue = s.supplyMissions.some((m) => m.status === "enroute" && now >= m.etaAt);
  const queueDue = s.explorationTasks.some(
    (t) => t.status === "offered" && !t.queuedNotified && now > t.deadlineAt,
  );
  // Rollout guarantee: a mission already mid-flight when heroes shipped
  // gets its first hero attached to an existing exploration task.
  const heroBackfillDue =
    s.heroOfferCount === 0 &&
    s.temporaryCrew.length === 0 &&
    s.explorationTasks.length > 0 &&
    !s.explorationTasks.some((t) => t.heroOffer?.status === "offered");
  if (realElapsed < 0.5 && !eventExpired && !explorationDue && !queueDue && !heroBackfillDue && !supplyDue) return commits;
  const capGameSec = 90 * 86400; // offline progress cap per read
  const rawGame = realElapsed * s.speed;
  const gameSec = Math.min(rawGame, capGameSec);
  s.lastTickAt = now;
  // Rescue / supply-pod arrivals (Earth vs base race) settle first, so a
  // ship that arrives in time can still save a starving crew.
  if (supplyDue) processSupplyArrivals(s, now, commits);

  // Exploration encounters: spawn when due (including the first tick after
  // launch/update), and auto-queue offered tasks whose 1-hour landing
  // window passed — including while the player was offline. Queued tasks
  // stay playable at half reward; they never block travel.
  if (explorationDue) {
    if (s.explorationTasks.length < 12) {
      const msg = spawnExploration(s, now);
      commits.push(`探險機會：${s.explorationTasks[s.explorationTasks.length - 1]?.sourceName ?? "未知天體"}（1 小時內降落物資完整）`);
      if (realElapsed <= 600) s.lastSummary = msg;
    } else {
      s.nextExplorationAt = now + 3600_000;
    }
  }
  if (heroBackfillDue) {
    const target = s.explorationTasks.find((t) => t.status === "active") ?? s.explorationTasks[0];
    const offer = target ? makeHeroOffer(s) : null;
    if (target && offer) {
      target.heroOffer = offer;
      const hero = heroOf(offer.heroId);
      commits.push(`英雄遭遇：${hero?.name ?? "英雄"}在${target.sourceName}等待邀請`);
      if (realElapsed <= 600) {
        s.lastSummary = `${hero?.name ?? "一位英雄"}正在${target.sourceName}，可以邀請上船成為臨時船員（能力：${hero?.ability ?? ""}）。邀請機會會隨探險任務暫存，航行不會停下。`;
      }
    }
  }
  for (const t of s.explorationTasks) {
    if (t.status === "offered" && !t.queuedNotified && now > t.deadlineAt) {
      t.queuedNotified = true;
      commits.push(`探險任務逾時，自動存入待處理清單：${t.sourceName}（延後探險，物資減半）`);
    }
  }

  // Hazard auto-bypass: an unanswered event past its deadline is bypassed
  // automatically (fuel permitting, but never blocked by empty tanks) and
  // travel resumes for the time since the deadline — including when the
  // player was offline the whole time. A legacy event saved before
  // deadlines existed gets a fresh response window from this read.
  let travelGameSec = s.pendingEvent || s.waitingForRescue ? 0 : gameSec;
  if (s.pendingEvent && !s.pendingEvent.deadlineAt) {
    s.pendingEvent.createdAt = s.pendingEvent.createdAt ?? now;
    s.pendingEvent.deadlineAt = now + EVENT_RESPONSE_MS;
  }
  const eventDeadline = s.pendingEvent?.deadlineAt;
  if (s.pendingEvent && eventDeadline && now >= eventDeadline) {
    const ev = s.pendingEvent;
    const fuelCost = Math.min(30, Math.max(0, res(s, "fuel")));
    s.resources.fuel = res(s, "fuel") - fuelCost;
    if (s.leg) s.leg.traveledKm = Math.max(0, s.leg.traveledKm - s.leg.distanceKm * 0.03);
    s.pendingEvent = null;
    travelGameSec = s.waitingForRescue ? 0 : Math.min(gameSec, ((now - eventDeadline) / 1000) * s.speed);
    const msg = `逾時未回應，自動繞過「${ev.title}」${fuelCost > 0 ? `，消耗 ${fuelCost} 燃料` : "（燃料不足，靠慣性滑行繞過）"}，航行繼續。`;
    s.lastSummary = msg;
    commits.push(`事件自動繞過：${ev.title}`);
  }

  const engine = engineOf(s.engineId);
  const beta = Math.min(engine.speedKmS / C_KM_S, 0.999);
  const dilation = Math.sqrt(1 - beta * beta); // crew time per earth time
  // Hero abilities apply only for the part of this interval each hero is
  // still aboard (a hero may depart mid-interval while offline), so every
  // factor below is weighted by that hero's active fraction.
  const crewElapsedSec = gameSec * dilation;
  const heroFraction = (id: string): number => {
    const h = s.temporaryCrew.find((x) => x.heroId === id);
    if (!h) return 0;
    const remaining = h.expiresAtCrewSec - s.crewGameSec;
    if (remaining <= 0) return 0;
    return crewElapsedSec > 0 ? Math.min(1, remaining / crewElapsedSec) : 1;
  };
  const fx = {
    speedFactor: 1 + 0.25 * heroFraction("ironman"),
    fuelFactor: 1 - 0.3 * heroFraction("ironman"),
    plantFactor: Math.min(
      2.2,
      (1 + heroFraction("strange")) * (1 + 0.8 * heroFraction("witch")),
    ),
    moraleBonus: Math.min(
      25,
      15 * heroFraction("captain") + 12 * heroFraction("spiderman") + 5 * heroFraction("witch"),
    ),
    captain: heroFraction("captain"),
    thor: heroFraction("thor"),
  };
  s.earthGameSec += gameSec;
  s.crewGameSec += gameSec * dilation;
  const crewDays = (gameSec * dilation) / 86400;
  // Heroes whose stay ended during this interval leave now.
  const departed = s.temporaryCrew.filter((h) => h.expiresAtCrewSec <= s.crewGameSec);
  if (departed.length > 0) {
    s.temporaryCrew = s.temporaryCrew.filter((h) => h.expiresAtCrewSec > s.crewGameSec);
    for (const h of departed) {
      const hero = heroOf(h.heroId);
      commits.push(`英雄離開：${hero?.name ?? h.heroId}結束 ${h.stayDays} 天的臨時船員任務，搭乘接駁艇離開`);
    }
    if (realElapsed <= 3600) {
      s.lastSummary = `${departed.map((h) => heroOf(h.heroId)?.name ?? h.heroId).join("、")}的停留時間到了，已離開火箭，能力加成結束。謝謝他們的幫忙！`;
    }
  }
  const n = Math.max(1, aliveCrew(s).length);

  const foodRate = s.tech.includes("greenhouse") ? 0.45 : 0.9;
  const recycle = s.tech.includes("recycler") ? 0.5 : 1;
  s.resources.food = Math.max(0, res(s, "food") - foodRate * n * crewDays);
  s.resources.water = Math.max(0, res(s, "water") - 2.2 * recycle * n * crewDays);
  s.resources.oxygen = Math.max(0, res(s, "oxygen") - 0.84 * recycle * n * crewDays);
  if (s.phase === "traveling" && travelGameSec > 0) {
    s.resources.fuel = Math.max(0, res(s, "fuel") - 0.6 * fx.fuelFactor * (travelGameSec / 86400));
  }
  if (fx.thor > 0) {
    s.resources.power = Math.min(999, res(s, "power") + 2 * fx.thor * crewDays);
  }

  // Greenhouse growth: crew game-time (offline included, capped with the
  // rest of advance), faster with the 太空溫室 tech. Mature plants give a
  // small oxygen trickle; a mature fruit tree gives more.
  const growthRate = (s.tech.includes("greenhouse") ? 1.5 : 1) * fx.plantFactor;
  for (const plant of s.greenhouse.plots) {
    if (!plant) continue;
    const crop = cropOf(plant.cropId);
    if (!crop) continue;
    const matureSec = crop.growDays * 86400;
    plant.growthSec = Math.min(matureSec * 1.5, plant.growthSec + gameSec * dilation * growthRate);
    if (plant.growthSec >= matureSec) {
      s.resources.oxygen = res(s, "oxygen") + (crop.id === "appleTree" ? 0.8 : 0.15) * crewDays;
    }
  }

  const starving = res(s, "food") <= 0 || res(s, "water") <= 0 || res(s, "oxygen") <= 0;
  const petBonus = Math.min(10, s.pets.length * 5);
  for (const c of aliveCrew(s)) {
    const moraleTarget = 55 + (res(s, "books") > 0 ? 15 : 0) + (s.tech.includes("greenhouse") ? 10 : 0) + fx.moraleBonus + petBonus - (starving ? 35 : 0);
    c.morale = clamp(c.morale + (moraleTarget - c.morale) * Math.min(1, crewDays * 0.2), 0, 100);
    if (starving) {
      // Supplies truly gone: health falls fast (oxygen worst), and a crew
      // member at 0 health dies — memorial portrait, log, mourning OS.
      const rate = res(s, "oxygen") <= 0 ? 18 : res(s, "water") <= 0 ? 12 : 8;
      c.health = clamp(c.health - rate * crewDays, 0, 100);
    } else {
      const healthTarget = Math.min(100, 92 + 8 * fx.captain);
      c.health = clamp(c.health + (healthTarget - c.health) * Math.min(1, crewDays * (0.1 + 0.15 * fx.captain)), 5, 100);
    }
  }
  if (starving) {
    const cause = res(s, "oxygen") <= 0 ? "因氧氣耗盡" : res(s, "water") <= 0 ? "因飲用水耗盡" : "因食物耗盡";
    processDeaths(s, now, cause, commits);
  }

  if (s.phase === "traveling" && s.leg && !s.pendingEvent && travelGameSec > 0) {
    s.leg.traveledKm += engine.speedKmS * fx.speedFactor * travelGameSec;
    const frac = s.leg.traveledKm / s.leg.distanceKm;
    for (const threshold of [0.25, 0.5, 0.75]) {
      const flag = `${s.leg.fromId}->${s.leg.toId}@${threshold}`;
      if (frac >= threshold && !s.eventFlags.includes(flag)) {
        s.eventFlags.push(flag);
        if (rng(s) < 0.6 && frac < 1) {
          const ev = EVENT_POOL[Math.floor(rng(s) * EVENT_POOL.length)] ?? { kind: "storm", title: "太空風暴來襲", desc: "高能粒子撲向火箭。" };
          s.pendingEvent = {
            id: flag, kind: ev.kind, title: ev.title, desc: ev.desc, createdAt: now, deadlineAt: now + EVENT_RESPONSE_MS,
            ...(ev.kind === "aliens" || ev.kind === "alienCreature"
              ? {
                  weakPoint: { x: 0.25 + rng(s) * 0.5, y: 0.3 + rng(s) * 0.4 },
                  shotsLeft: 8,
                  enemyName: ev.kind === "aliens" ? "外星飛船" : "外星生物",
                  enemyHp: 100,
                  enemyMaxHp: 100,
                  weakPointVel: {
                    x: (rng(s) - 0.5) * 0.16,
                    y: (rng(s) - 0.5) * 0.11,
                  },
                  weakPointAt: now,
                }
              : {}),
          };
          commits.push(`事件：${ev.title}（航程 ${Math.round(threshold * 100)}%）`);
          break;
        }
      }
    }
    if (s.leg.traveledKm >= s.leg.distanceKm && !s.pendingEvent) {
      const dest = destOf(s.leg.toId);
      s.currentId = s.leg.toId;
      s.leg = null;
      s.phase = "arrived";
      s.lastSummary = `已抵達${dest.name}！可以在此採礦、補給、研發，再決定下一站。`;
      commits.push(`抵達 ${dest.name}`);
    }
  }

  if (realElapsed > 600 && !commits.some((c) => c.startsWith("事件自動繞過"))) {
    const days = (gameSec / 86400).toFixed(1);
    s.lastSummary =
      `你離開的這段時間，任務以 ${s.speed} 倍速推進了約 ${days} 個遊戲日` +
      (rawGame > capGameSec ? "（離線推進已達單次上限 90 遊戲日）" : "") +
      `。目前${s.waitingForRescue ? "原地等待救援／補給抵達" : s.phase === "traveling" && s.leg ? `正航向${destOf(s.leg.toId).name}` : `停靠在${destOf(s.currentId).name}`}，船體完整度 ${Math.round(s.hull)}%。`;
  }
  return commits;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// -------------------------------------------------------------------- auth

const KEY_SALT = "a0896654109d12bba25d2781c1350859";
const KEY_HASH = "cbf88c154bee71903876195970ac8489c0465811f1d84ae0c051159c6392d976";
const TOKEN_TTL_MS = 12 * 3600 * 1000;

async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data.slice().buffer as ArrayBuffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function verifyKey(key: string): Promise<boolean> {
  let h = new TextEncoder().encode(`${KEY_SALT}:${key}`);
  for (let i = 0; i < 100_000; i++) {
    h = new Uint8Array(await crypto.subtle.digest("SHA-256", h.slice().buffer as ArrayBuffer));
  }
  const hex = [...h].map((b) => b.toString(16).padStart(2, "0")).join("");
  let diff = hex.length ^ KEY_HASH.length;
  for (let i = 0; i < Math.min(hex.length, KEY_HASH.length); i++) {
    diff |= hex.charCodeAt(i) ^ KEY_HASH.charCodeAt(i);
  }
  return diff === 0;
}

// Control is fully open for now: every mutation is allowed without a key.
// The auth table, key hash and unlock/lock actions remain so the gate can
// be switched back on later by restoring the token check here — no data
// migration needed either way.
async function requireControl(_ctx: Ctx, _token?: string): Promise<void> {
  return;
}

// -------------------------------------------------------------- persistence

async function loadState(ctx: Ctx): Promise<State> {
  const db = ctx.db<typeof schema>();
  const [row] = await db.select().from(schema.missionState).where(eq(schema.missionState.id, 1));
  if (!row) {
    const s = freshState(Date.now());
    await db.insert(schema.missionState).values({ id: 1, stateJson: JSON.stringify(s), updatedAt: new Date() });
    return s;
  }
  const parsed = JSON.parse(row.stateJson) as Partial<State> & Record<string, unknown>;
  // Backward-compatible merge: defaults fill fields older saves lack,
  // unknown fields ride along untouched and are written back on save.
  const merged = { ...freshState(Date.now()), ...parsed } as State;
  merged.version = Math.max(merged.version ?? 0, STATE_VERSION);
  merged.resources = { ...(parsed.resources ?? {}) };
  merged.elements = { ...(parsed.elements ?? {}) };
  merged.crew = parsed.crew ?? [];
  merged.tech = parsed.tech ?? [];
  merged.discovered = parsed.discovered ?? [];
  merged.eventFlags = parsed.eventFlags ?? [];
  // v4 fields: pad greenhouse plots to PLOT_COUNT, keep stored tasks as-is.
  const plots = parsed.greenhouse?.plots ?? [];
  merged.greenhouse = {
    plots: Array.from({ length: PLOT_COUNT }, (_, i) => plots[i] ?? null),
  };
  merged.explorationTasks = (parsed.explorationTasks ?? []).map((t) => ({
    ...t,
    answerRevealed: t.answerRevealed ?? false,
    answerCostPaid: t.answerCostPaid ?? null,
    heroOffer: t.heroOffer ?? null,
  }));
  merged.temporaryCrew = parsed.temporaryCrew ?? [];
  merged.heroOfferCount = parsed.heroOfferCount ?? 0;
  merged.heroInvitedCount = parsed.heroInvitedCount ?? 0;
  merged.nextExplorationAt = parsed.nextExplorationAt ?? 0;
  merged.explorationSolvedCount = parsed.explorationSolvedCount ?? 0;
  merged.harvestCount = parsed.harvestCount ?? 0;
  // v6 fields: older saves get empty crew OS dialogue, nothing resets.
  merged.crewOs = Array.isArray(parsed.crewOs) ? parsed.crewOs : [];
  merged.crewOsBatchIds = Array.isArray(parsed.crewOsBatchIds) ? parsed.crewOsBatchIds : [];
  // v7 fields: older saves keep flying; nobody dies, no rescue/base/news
  // is invented for them.
  merged.crew = (parsed.crew ?? []).map((c) => ({
    ...c, alive: c.alive ?? true, diedAt: c.diedAt ?? null, deathCause: c.deathCause ?? null,
  }));
  merged.shipName = parsed.shipName ?? "台北號";
  merged.shipGeneration = parsed.shipGeneration ?? 1;
  merged.pets = Array.isArray(parsed.pets) ? parsed.pets : [];
  merged.bases = Array.isArray(parsed.bases) ? parsed.bases : [];
  merged.supplyMissions = Array.isArray(parsed.supplyMissions) ? parsed.supplyMissions : [];
  merged.waitingForRescue = parsed.waitingForRescue ?? false;
  merged.rescueCount = parsed.rescueCount ?? 0;
  merged.alienVictories = parsed.alienVictories ?? 0;
  merged.missionEnded = parsed.missionEnded ?? false;
  merged.endedAt = parsed.endedAt ?? null;
  merged.endReason = parsed.endReason ?? null;
  merged.worldEconomy = parsed.worldEconomy ?? null;
  merged.earthNews = Array.isArray(parsed.earthNews) ? parsed.earthNews : [];
  // v8: a legacy alien event gains HP / moving weak point / shot window so
  // the cockpit can fight it; the mission itself is untouched.
  if (merged.pendingEvent) ensureCombat(merged.pendingEvent, Date.now(), () => 0.5);
  return merged;
}

async function saveState(ctx: Ctx, s: State): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db
    .update(schema.missionState)
    .set({ stateJson: JSON.stringify(s), updatedAt: new Date() })
    .where(eq(schema.missionState.id, 1));
}

async function addCommit(ctx: Ctx, message: string, createdAtMs?: number): Promise<void> {
  const db = ctx.db<typeof schema>();
  const [prev] = await db.select().from(schema.commits).orderBy(desc(schema.commits.id)).limit(1);
  const at = createdAtMs ?? Date.now();
  const hash = (await sha256Hex(new TextEncoder().encode(`${prev?.hash ?? "genesis"}:${message}:${at}`))).slice(0, 7);
  await db.insert(schema.commits).values({ hash, message, createdAt: new Date(at) });
}

/** Load, advance by real time, persist, and record any advance commits. */
async function tick(ctx: Ctx): Promise<State> {
  const s = await loadState(ctx);
  const messages = advance(s, Date.now());
  await saveState(ctx, s);
  for (const m of messages) await addCommit(ctx, m);
  return s;
}

// ------------------------------------------------------------------ schemas

const stateSchema = z.object({
  version: z.number(),
  phase: z.enum(["prelaunch", "traveling", "arrived"]),
  launchedAt: z.number().nullable(),
  lastTickAt: z.number(),
  speed: z.number(),
  crew: z.array(z.object({
    name: z.string(), role: z.string(), health: z.number(), morale: z.number(),
    alive: z.boolean().optional(), diedAt: z.number().nullable().optional(), deathCause: z.string().nullable().optional(),
  })),
  engineId: z.string(),
  resources: z.record(z.string(), z.number()),
  elements: z.record(z.string(), z.number()),
  tech: z.array(z.string()),
  hull: z.number(),
  currentId: z.string(),
  leg: z
    .object({
      fromId: z.string(),
      toId: z.string(),
      distanceKm: z.number(),
      traveledKm: z.number(),
      departedAt: z.number(),
    })
    .nullable(),
  discovered: z.array(
    z.object({ id: z.string(), name: z.string(), type: z.string(), desc: z.string(), resource: z.string(), color: z.string() }),
  ),
  pendingEvent: z.object({
    id: z.string(), kind: z.string(), title: z.string(), desc: z.string(),
    createdAt: z.number().optional(), deadlineAt: z.number().optional(),
    weakPoint: z.object({ x: z.number(), y: z.number() }).optional(),
    shotsLeft: z.number().optional(), enemyName: z.string().optional(),
    enemyHp: z.number().optional(), enemyMaxHp: z.number().optional(),
    weakPointVel: z.object({ x: z.number(), y: z.number() }).optional(),
    weakPointAt: z.number().optional(), cooldownUntil: z.number().optional(),
  }).nullable(),
  eventFlags: z.array(z.string()),
  earthGameSec: z.number(),
  crewGameSec: z.number(),
  lastSummary: z.string().nullable(),
  minigameLastAt: z.number(),
  mineCount: z.number(),
  scanCount: z.number(),
  seed: z.number(),
  greenhouse: z.object({
    plots: z.array(
      z
        .object({
          cropId: z.string(),
          growthSec: z.number(),
          plantedAt: z.number(),
          harvestCount: z.number(),
        })
        .nullable(),
    ),
  }),
  // Note: the stored task also carries the puzzle solution server-side;
  // it is deliberately absent here so it never reaches the client.
  explorationTasks: z.array(
    z.object({
      id: z.string(),
      sourceKind: z.enum(["asteroid", "planet"]),
      sourceName: z.string(),
      createdAt: z.number(),
      deadlineAt: z.number(),
      status: z.enum(["offered", "active"]),
      queuedNotified: z.boolean(),
      size: z.number().nullable(),
      clues: z.array(z.number()),
      startedAt: z.number().nullable(),
      timelyLocked: z.boolean(),
      hintsUsed: z.number(),
      answerRevealed: z.boolean(),
      answerCostPaid: z.record(z.string(), z.number()).nullable(),
      heroOffer: z
        .object({
          heroId: z.string(),
          status: z.enum(["offered", "invited", "declined"]),
          inviteCost: z.record(z.string(), z.number()),
          stayDays: z.number(),
        })
        .nullable(),
    }),
  ),
  temporaryCrew: z.array(
    z.object({
      heroId: z.string(),
      joinedAt: z.number(),
      expiresAtCrewSec: z.number(),
      stayDays: z.number(),
      sourceName: z.string(),
    }),
  ),
  heroOfferCount: z.number(),
  heroInvitedCount: z.number(),
  nextExplorationAt: z.number(),
  explorationSolvedCount: z.number(),
  harvestCount: z.number(),
  shipName: z.string(),
  shipGeneration: z.number(),
  pets: z.array(z.object({ name: z.string(), species: z.string(), icon: z.string(), joinedAt: z.number(), sourceName: z.string() })),
  bases: z.array(z.object({
    id: z.string(), name: z.string(), locationId: z.string().nullable(), sourceName: z.string(),
    distFromEarthKm: z.number(), establishedAt: z.number(), level: z.number(),
  })),
  supplyMissions: z.array(z.object({
    id: z.string(), source: z.enum(["earth", "base"]), sourceName: z.string(),
    calledAt: z.number(), etaAt: z.number(), status: z.enum(["enroute", "arrived", "cancelled"]),
    extra: z.boolean(), economyIndex: z.number().nullable(), shipName: z.string().nullable(),
  })),
  waitingForRescue: z.boolean(),
  rescueCount: z.number(),
  alienVictories: z.number(),
  missionEnded: z.boolean(),
  endedAt: z.number().nullable(),
  endReason: z.string().nullable(),
  worldEconomy: z.object({ date: z.string(), index: z.number(), summary: z.string(), updatedAt: z.number() }).nullable(),
  earthNews: z.array(z.object({
    id: z.string(), date: z.string(), title: z.string(), summary: z.string(),
    source: z.string(), url: z.string(), receivedAt: z.number(),
  })),
});

const catalogSchema = z.object({
  engines: z.array(z.object({ id: z.string(), name: z.string(), speedKmS: z.number(), initial: z.boolean(), desc: z.string() })),
  items: z.array(
    z.object({
      id: z.string(), name: z.string(), unit: z.string(), weightKg: z.number(), maxQty: z.number(),
      resource: z.string(), amount: z.number(), desc: z.string(),
    }),
  ),
  destinations: z.array(
    z.object({
      id: z.string(), name: z.string(), distFromEarthKm: z.number(), color: z.string(),
      mine: z.string(), mineName: z.string(), desc: z.string(),
      diameterKm: z.number(), bodyType: z.string(), ring: z.string(),
    }),
  ),
  techs: z.array(z.object({ id: z.string(), name: z.string(), desc: z.string(), cost: z.record(z.string(), z.number()) })),
  roles: z.array(z.string()),
  weightLimitKg: z.number(),
  crewWeightKg: z.number(),
  speeds: z.array(z.number()),
  crops: z.array(
    z.object({
      id: z.string(), name: z.string(), growDays: z.number(), regrowDays: z.number(),
      seedCost: z.number(), waterCost: z.number(), partsCost: z.number(),
      foodYield: z.number(), oxygenYield: z.number(),
      stageIcons: z.array(z.string()), desc: z.string(),
    }),
  ),
  heroes: z.array(
    z.object({
      id: z.string(), name: z.string(), title: z.string(), ability: z.string(), desc: z.string(),
      inviteCost: z.record(z.string(), z.number()), stayDays: z.number(),
      color: z.string(), accent: z.string(),
    }),
  ),
  maxTemporaryCrew: z.number(),
  planets: z.array(z.object({
    id: z.string(), name: z.string(), diameterKm: z.number(), color: z.string(), accent: z.string(),
    type: z.string(), ring: z.string(), features: z.string(),
  })),
  weapons: z.array(z.object({
    id: z.string(), name: z.string(), requiresTech: z.string(), ammoResource: z.string(),
    ammoCost: z.number(), cooldownMs: z.number(), radius: z.number(), bodyRadius: z.number(),
    damageWeak: z.number(), damageCritical: z.number(), damageGraze: z.number(), desc: z.string(),
  })),
  explorationRewards: z.array(
    z.object({
      size: z.number(), food: z.number(), water: z.number(), parts: z.number(), seeds: z.number(),
    }),
  ),
});

const catalog = {
  engines: ENGINES.map((e) => ({ ...e })),
  items: ITEMS.map((i) => ({ ...i })),
  destinations: DESTINATIONS.map((d) => ({ ...d })),
  techs: TECHS.map((t) => ({ id: t.id, name: t.name, desc: t.desc, cost: { ...t.cost } as Record<string, number> })),
  roles: [...ROLES],
  weightLimitKg: WEIGHT_LIMIT_KG,
  crewWeightKg: CREW_WEIGHT_KG,
  speeds: [...SPEEDS],
  crops: CROPS.map((c) => ({ ...c, stageIcons: [...c.stageIcons] })),
  heroes: HEROES.map((h) => ({ ...h, inviteCost: { ...h.inviteCost } })),
  maxTemporaryCrew: MAX_TEMPORARY_CREW,
  planets: PLANETS.map((pl) => ({ ...pl })),
  weapons: WEAPONS.map((w) => ({ ...w })),
  explorationRewards: EXPLORATION_SIZES.map((size) => ({
    size,
    ...(EXPLORATION_REWARDS[size] ?? { food: 40, water: 50, parts: 8, seeds: 1 }),
  })),
};

// Optional for backward compatibility: older clients still send a token,
// the open-control client sends none. Ignored while control is open.
const tokenField = z.string().min(1).max(200).optional();

/** Exploration reward with hero bonus (浩克 +20%、鷹眼 +30%，上限 +50%). */
function boostedReward(
  s: State,
  reward: { food: number; water: number; parts: number; seeds: number },
): { food: number; water: number; parts: number; seeds: number } {
  const factor = 1 + heroEffects(s).explorationBonus;
  return {
    food: Math.round(reward.food * factor),
    water: Math.round(reward.water * factor),
    parts: Math.round(reward.parts * factor),
    seeds: Math.max(reward.seeds, Math.round(reward.seeds * factor)),
  };
}

/** Dynamic price of revealing a Slitherlink answer. Scales with board size
 *  (and therefore the reward at stake), is cheaper for deferred tasks and
 *  the further the player's current loop already is toward the solution
 *  (correct edges count for, wrong edges against — computed server-side
 *  from the submitted edges, so progress can't be faked), cheaper after
 *  hints, and halved while 黑寡婦 is aboard. */
function answerCost(
  s: State,
  task: ExplorationTask,
  currentEdges: number[],
): { cost: Record<string, number>; progressRatio: number } {
  const size = task.size ?? 7;
  const base: Record<number, Record<string, number>> = {
    5: { food: 12, water: 15, parts: 4 },
    7: { food: 24, water: 30, parts: 8 },
    10: { food: 42, water: 50, parts: 14 },
  };
  const solution = new Set(task.solution);
  const current = new Set(currentEdges);
  const correct = [...current].filter((e) => solution.has(e)).length;
  const wrong = current.size - correct;
  const progressRatio = solution.size > 0 ? clamp((correct - wrong) / solution.size, 0, 1) : 0;
  const factor =
    (task.timelyLocked ? 1 : 0.7) *
    Math.max(0.4, 1 - progressRatio * 0.6) *
    Math.max(0.6, 1 - task.hintsUsed * 0.1) *
    (1 - heroEffects(s).answerDiscount);
  const minimums: Record<string, number> = { food: 5, water: 6, parts: 2 };
  const cost: Record<string, number> = {};
  for (const [k, v] of Object.entries(base[size] ?? base[7]!)) {
    cost[k] = Math.max(minimums[k] ?? 1, Math.round(v * factor));
  }
  return { cost, progressRatio };
}

// ------------------------------------------------------------------ actions

const crewOsEntrySchema = z.object({
  id: z.string(),
  batchId: z.string(),
  crewName: z.string(),
  role: z.string(),
  model: z.string(),
  text: z.string(),
  tag: z.enum(["normal", "funny", "argument", "important"]),
  createdAt: z.number(),
});

export const Actions = {
  getState: defineAction({
    description: "讀取單一任務線的目前狀態（依真實時間推進後回傳），含任務紀錄與近期船員 OS 對話，所有觀看者看到同一份進度。",
    request: z.object({}),
    response: z.object({
      state: stateSchema,
      catalog: catalogSchema,
      commits: z.array(z.object({ hash: z.string(), message: z.string(), createdAt: z.number() })),
      // Recent crew OS dialogue, newest first (full history stays server-side).
      crewOs: z.array(crewOsEntrySchema),
      serverNow: z.number(),
    }),
    async handler(ctx) {
      const s = await tick(ctx);
      const db = ctx.db<typeof schema>();
      // Generous cap so the week/month folding log can review old entries;
      // the client renders it in a fixed-height scroll area.
      const rows = await db.select().from(schema.commits).orderBy(desc(schema.commits.id)).limit(500);
      const crewOs = s.crewOs
        .map((entry, i) => ({ entry, i }))
        .sort((a, b) => b.entry.createdAt - a.entry.createdAt || b.i - a.i)
        .slice(0, CREW_OS_RECENT)
        .map(({ entry }) => entry);
      return {
        state: s,
        catalog,
        commits: rows.map((r) => ({ hash: r.hash, message: r.message, createdAt: r.createdAt.getTime() })),
        crewOs,
        serverNow: Date.now(),
      };
    },
  }),

  appendCrewOs: defineAction({
    description:
      "接收外部（VM 上 Ollama 不同模型）產生的船員 OS 對話批次並存入單一任務線：batchId 冪等去重，funny/argument/important 會以「船員 OS 精選」寫入任務紀錄供 review，normal 只進船員 OS 區。",
    request: z.object({
      batchId: z.string().trim().min(1).max(128),
      entries: z
        .array(
          z.object({
            crewName: z.string().trim().min(1).max(40),
            role: z.string().trim().min(1).max(40),
            model: z.string().trim().min(1).max(80),
            text: z.string().trim().min(1).max(500),
            tag: z.enum(["normal", "funny", "argument", "important"]),
            createdAt: z.number().int().min(0).max(4_102_444_800_000).optional(),
          }),
        )
        .min(1)
        .max(30),
    }),
    response: z.object({
      ok: z.boolean(),
      duplicate: z.boolean(),
      added: z.number(),
      highlighted: z.number(),
      message: z.string(),
    }),
    async handler(ctx, args) {
      const s = await tick(ctx);
      if (s.crewOsBatchIds.includes(args.batchId)) {
        return {
          ok: true,
          duplicate: true,
          added: 0,
          highlighted: 0,
          message: `批次 ${args.batchId} 已寫入過，略過不重複。`,
        };
      }
      const now = Date.now();
      const tagLabel: Record<CrewOsTag, string> = {
        normal: "一般",
        funny: "好笑",
        argument: "吵架",
        important: "重要",
      };
      const entries: CrewOsEntry[] = args.entries
        .map((e, i) => ({
          id: `${args.batchId}:${i}`,
          batchId: args.batchId,
          crewName: e.crewName,
          role: e.role,
          model: e.model,
          text: e.text,
          tag: e.tag,
          // Clamp future timestamps so folding/sorting stays sane.
          createdAt: Math.min(e.createdAt ?? now, now),
        }))
        .sort((a, b) => a.createdAt - b.createdAt);
      s.crewOs = [...s.crewOs, ...entries].slice(-CREW_OS_MAX_ENTRIES);
      s.crewOsBatchIds = [...s.crewOsBatchIds, args.batchId].slice(-CREW_OS_MAX_BATCH_IDS);
      await saveState(ctx, s);
      // Highlights go to the mission log for review; normal chatter does not
      // flood it. Batch-id dedupe above guarantees no duplicate highlights.
      let highlighted = 0;
      for (const e of entries) {
        if (e.tag === "normal") continue;
        highlighted += 1;
        await addCommit(
          ctx,
          `船員 OS 精選【${tagLabel[e.tag]}】${e.crewName}（${e.role}・${e.model}）：「${e.text}」`,
          e.createdAt,
        );
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        duplicate: false,
        added: entries.length,
        highlighted,
        message: `已寫入 ${entries.length} 筆船員 OS 對話，其中 ${highlighted} 筆精選進任務紀錄。`,
      };
    },
  }),

  unlock: defineAction({
    description: "以擁有者的 key 取得控制權；key 在伺服器端以加鹽雜湊驗證，錯誤嘗試會被限速。",
    request: z.object({ key: z.string().min(1).max(64) }),
    response: z.object({ ok: z.boolean(), token: z.string().nullable(), error: z.string().nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      let [auth] = await db.select().from(schema.authState).where(eq(schema.authState.id, 1));
      if (!auth) {
        await db.insert(schema.authState).values({ id: 1, failedAttempts: 0 });
        [auth] = await db.select().from(schema.authState).where(eq(schema.authState.id, 1));
      }
      if (auth?.lockedUntil && auth.lockedUntil.getTime() > now) {
        const mins = Math.ceil((auth.lockedUntil.getTime() - now) / 60000);
        return { ok: false, token: null, error: `錯誤次數過多，請 ${mins} 分鐘後再試。` };
      }
      if (!(await verifyKey(args.key.trim()))) {
        const fails = (auth?.failedAttempts ?? 0) + 1;
        await db
          .update(schema.authState)
          .set({
            failedAttempts: fails,
            lockedUntil: fails >= 5 ? new Date(now + 5 * 60000) : null,
          })
          .where(eq(schema.authState.id, 1));
        return { ok: false, token: null, error: "key 不正確，無法取得控制權。" };
      }
      const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
      const token = [...tokenBytes].map((b) => b.toString(16).padStart(2, "0")).join("");
      await db
        .update(schema.authState)
        .set({
          tokenHash: await sha256Hex(new TextEncoder().encode(token)),
          tokenExpiresAt: new Date(now + TOKEN_TTL_MS),
          failedAttempts: 0,
          lockedUntil: null,
        })
        .where(eq(schema.authState.id, 1));
      return { ok: true, token, error: null };
    },
  }),

  lock: defineAction({
    description: "釋放控制權，回到觀看模式。",
    request: z.object({ token: tokenField }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.authState)
        .set({ tokenHash: null, tokenExpiresAt: null })
        .where(eq(schema.authState.id, 1));
      return { ok: true };
    },
  }),

  launch: defineAction({
    description: "從台北發射：驗證船員人數、引擎與物資總重後，開始唯一的任務線。",
    request: z.object({
      token: tokenField,
      crew: z.array(z.object({ name: z.string().trim().min(1).max(20), role: z.string().min(1).max(20) })).min(2).max(8),
      engineId: z.string().min(1).max(30),
      items: z.record(z.string(), z.number().int().min(0).max(40)),
      speed: z.number(),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (s.phase !== "prelaunch") throw new Error("任務已經出發，不能重複發射。要重新開始請先重置任務。");
      const engine = ENGINES.find((e) => e.id === args.engineId && e.initial);
      if (!engine) throw new Error("請選擇一款初始引擎。");
      let weight = args.crew.length * CREW_WEIGHT_KG;
      const resources: Record<string, number> = {};
      for (const item of ITEMS) {
        const qty = Math.min(args.items[item.id] ?? 0, item.maxQty);
        weight += qty * item.weightKg;
        if (qty > 0) resources[item.resource] = (resources[item.resource] ?? 0) + qty * item.amount;
      }
      if (weight > WEIGHT_LIMIT_KG) {
        throw new Error(`總重 ${weight} kg 超過上限 ${WEIGHT_LIMIT_KG} kg，請減少物資或船員。`);
      }
      const now = Date.now();
      s.phase = "arrived"; // docked at Earth until first departure order
      s.currentId = "earth";
      s.launchedAt = now;
      s.lastTickAt = now;
      s.speed = SPEEDS.includes(args.speed as (typeof SPEEDS)[number]) ? args.speed : 60;
      s.crew = args.crew.map((c) => ({ name: c.name, role: c.role, health: 100, morale: 85, alive: true, diedAt: null, deathCause: null }));
      s.shipName = "台北號";
      s.shipGeneration = 1;
      s.engineId = engine.id;
      s.resources = resources;
      s.lastSummary = `火箭已從台北升空，進入地球軌道。${args.crew.length} 名船員、${engine.name}、總重 ${weight} kg。下令航向月球吧！`;
      await saveState(ctx, s);
      await addCommit(ctx, `發射：台北升空，${args.crew.length} 名船員，${engine.name}，總重 ${weight} kg`);
      ctx.invalidateQueries();
      return { ok: true, message: s.lastSummary };
    },
  }),

  depart: defineAction({
    description: "下令航向目的地；航行時間以距離除以目前引擎速度計算。",
    request: z.object({ token: tokenField, destinationId: z.string().min(1).max(30) }),
    response: z.object({ ok: z.boolean(), message: z.string(), travelGameSec: z.number() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (s.phase === "prelaunch") throw new Error("尚未發射，請先完成出發準備。");
      if (s.missionEnded) throw new Error("任務已結束（全體船員過世），請重新開始新任務線。");
      if (s.waitingForRescue) throw new Error("正在原地等待救援／補給抵達；要改去附近小行星，請先用「改去附近小行星等待」或取消求救。");
      if (s.phase === "traveling") throw new Error("正在航行中，抵達後才能設定新航線。");
      const dest = DESTINATIONS.find((d) => d.id === args.destinationId);
      if (!dest || dest.id === s.currentId) throw new Error("請選擇目前位置以外的目的地。");
      const from = destOf(s.currentId);
      const distanceKm = Math.max(Math.abs(dest.distFromEarthKm - from.distFromEarthKm), 100_000);
      const travelGameSec = distanceKm / (engineOf(s.engineId).speedKmS * heroEffects(s).speedFactor);
      s.leg = { fromId: s.currentId, toId: dest.id, distanceKm, traveledKm: 0, departedAt: Date.now() };
      s.phase = "traveling";
      s.pendingEvent = null;
      s.lastSummary = `已離開${from.name}，航向${dest.name}。距離約 ${Math.round(distanceKm).toLocaleString()} km，以${engineOf(s.engineId).name}${heroPresent(s, "ironman") ? "（鋼鐵人加速 +25%）" : ""}需約 ${(travelGameSec / 86400).toFixed(1)} 個遊戲日。`;
      await saveState(ctx, s);
      await addCommit(ctx, `航向 ${dest.name}（${Math.round(distanceKm).toLocaleString()} km）`);
      ctx.invalidateQueries();
      return { ok: true, message: s.lastSummary, travelGameSec };
    },
  }),

  setSpeed: defineAction({
    description: "設定時間倍率（1／60／3600／86400 倍），真實時鐘不受影響。",
    request: z.object({ token: tokenField, speed: z.number() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (!SPEEDS.includes(args.speed as (typeof SPEEDS)[number])) throw new Error("不支援的時間倍率。");
      s.speed = args.speed;
      await saveState(ctx, s);
      await addCommit(ctx, `時間倍率調整為 ${args.speed}x`);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  resolveEvent: defineAction({
    description: "處理航行事件：繞行、迎戰、逃離或停靠補給；逾時未回應會自動繞過。",
    request: z.object({ token: tokenField, choice: z.enum(["detour", "fight", "flee", "dock", "pay"]) }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      const ev = s.pendingEvent;
      if (!ev) throw new Error("目前沒有待處理的事件。");
      const shielded = s.tech.includes("shield");
      const armored = s.tech.includes("armor");
      const defense = (shielded ? 0.45 : 1) * (armored ? 0.6 : 1) * (heroPresent(s, "thor") ? 0.5 : 1);
      let message = "";
      if (args.choice === "detour") {
        const fuelCost = 30;
        if (res(s, "fuel") < fuelCost) throw new Error(`燃料不足，繞行需要 ${fuelCost} 單位燃料。`);
        s.resources.fuel = res(s, "fuel") - fuelCost;
        if (s.leg) s.leg.traveledKm = Math.max(0, s.leg.traveledKm - s.leg.distanceKm * 0.03);
        message = `成功繞開「${ev.title}」，消耗 ${fuelCost} 燃料，航程稍微拉長。`;
      } else if (args.choice === "flee") {
        const fuelCost = 50;
        if (res(s, "fuel") < fuelCost) throw new Error(`燃料不足，逃離需要 ${fuelCost} 單位燃料。`);
        s.resources.fuel = res(s, "fuel") - fuelCost;
        const dmg = Math.round((4 + rng(s) * 8) * defense);
        s.hull = clamp(s.hull - dmg, 1, 100);
        message = `全速逃離「${ev.title}」，船體受損 ${dmg}%，消耗 ${fuelCost} 燃料。`;
      } else if (args.choice === "fight") {
        const hasLaser = s.tech.includes("laser");
        const missiles = res(s, "missiles");
        if (!hasLaser && missiles <= 0) throw new Error("沒有可用武器：需要雷射武器或飛彈才能迎戰。");
        if (!hasLaser) s.resources.missiles = missiles - 1;
        const power = Math.min(0.95, (hasLaser ? 0.75 : 0.45) + (s.tech.includes("missileSys") ? 0.15 : 0) + (heroPresent(s, "thor") || heroPresent(s, "hulk") ? 0.15 : 0));
        if (rng(s) < power) {
          const loot = 10 + Math.round(rng(s) * 20);
          s.resources.parts = res(s, "parts") + loot;
          s.elements.rareMetal = elem(s, "rareMetal") + 1;
          message = `迎戰勝利！回收了 ${loot} 單位零件與 1 單位稀有金屬。`;
        } else {
          const dmg = Math.round((12 + rng(s) * 18) * defense);
          s.hull = clamp(s.hull - dmg, 1, 100);
          for (const c of aliveCrew(s)) c.health = clamp(c.health - 8, 0, 100);
          message = `迎戰受挫，船體受損 ${dmg}%，船員受傷，但成功脫離。`;
        }
      } else if (args.choice === "pay") {
        // No weapon (or no will to fight): tribute supplies to aliens.
        if (ev.kind !== "aliens" && ev.kind !== "alienCreature") throw new Error("這個事件無法付物資解決，請選擇繞行、迎戰或逃離。");
        const cost = { food: 30, water: 30 };
        const missing = missingText(s, cost);
        if (missing) throw new Error(`物資不足以引開對方：${missing}。只能逃跑或迎戰。`);
        deductCost(s, cost);
        message = `丟出食物 30 與飲用水 30 引開「${ev.title}」，對方帶著物資離開，船體無損。`;
      } else {
        // dock: resupply at the discovered body / shelter from the hazard
        if (ev.kind !== "planet") throw new Error("這個事件無法停靠，請選擇繞行、迎戰或逃離。");
        const food = 20 + Math.round(rng(s) * 30);
        const water = 30 + Math.round(rng(s) * 40);
        s.resources.food = res(s, "food") + food;
        s.resources.water = res(s, "water") + water;
        s.elements.ice = elem(s, "ice") + 2;
        message = `停靠補給完成：食物 +${food}、水 +${water}、水冰元素 +2。`;
      }
      s.pendingEvent = null;
      s.lastSummary = message;
      const deathCommits: string[] = [];
      processDeaths(s, Date.now(), "因事件中重傷不治", deathCommits);
      await saveState(ctx, s);
      await addCommit(ctx, `事件處理：${message}`);
      for (const m of deathCommits) await addCommit(ctx, m);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  mine: defineAction({
    description: "在目前停靠的天體採礦，取得該地特有的元素與補給。",
    request: z.object({ token: tokenField }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (s.phase !== "arrived" || s.currentId === "earth") throw new Error("需要在行星或天體停靠時才能採礦。");
      if (res(s, "drill") <= 0) throw new Error("沒有採礦鑽頭，無法採礦。出發前記得帶鑽頭。");
      if (res(s, "power") < 5) throw new Error("電力不足，採礦需要 5 單位電力（帶太陽能板可補充）。");
      const dest = destOf(s.currentId);
      s.resources.power = res(s, "power") - 5;
      s.mineCount += 1;
      const yieldAmt = (1 + Math.floor(rng(s) * 3)) * heroEffects(s).mineFactor;
      if (dest.mine) s.elements[dest.mine] = elem(s, dest.mine) + yieldAmt;
      let extra = "";
      if (dest.id === "mars" || dest.id === "saturn" || dest.id === "kuiper") {
        const water = 15 + Math.round(rng(s) * 20);
        s.resources.water = res(s, "water") + water;
        extra = `，並融化水冰取得飲用水 +${water}`;
      }
      if (dest.id === "belt") {
        s.resources.parts = res(s, "parts") + 8;
        extra = "，並回收金屬零件 +8";
      }
      const message = `在${dest.name}採礦完成：${dest.mineName} +${yieldAmt}${extra}。${heroPresent(s, "hulk") ? "（浩克幫忙，產量 ×2）" : ""}`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `採礦：${message}`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  research: defineAction({
    description: "船員研發科技（防護罩、裝甲、武器、溫室、回收系統與高階引擎），消耗採集到的元素與材料。",
    request: z.object({ token: tokenField, techId: z.string().min(1).max(30) }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (s.phase === "prelaunch") throw new Error("發射後才能研發。");
      const tech = TECHS.find((t) => t.id === args.techId);
      if (!tech) throw new Error("找不到這項科技。");
      if (s.tech.includes(tech.id)) throw new Error("這項科技已經研發完成。");
      const discount = heroEffects(s).researchDiscount;
      const effectiveCost: Record<string, number> = {};
      for (const [k, v] of Object.entries(tech.cost)) {
        effectiveCost[k] = Math.max(1, Math.ceil(v * (1 - discount)));
      }
      const stock = (k: string) => res(s, k) + elem(s, k);
      for (const [k, v] of Object.entries(effectiveCost)) {
        if (stock(k) < v) throw new Error(`材料不足：${k} 需要 ${v}，目前 ${Math.floor(stock(k))}。`);
      }
      for (const [k, v] of Object.entries(effectiveCost)) {
        const fromElem = Math.min(elem(s, k), v);
        if (fromElem > 0) s.elements[k] = elem(s, k) - fromElem;
        if (v - fromElem > 0) s.resources[k] = res(s, k) - (v - fromElem);
      }
      s.tech.push(tech.id);
      let message = `研發完成：${tech.name}。${tech.desc}${discount > 0 ? "（黑豹科技支援，材料成本 -25%）" : ""}`;
      const engineFor: Record<string, string> = {
        fusionEngine: "fusion",
        antimatterEngine: "antimatter",
        warpEngine: "warp",
      };
      const newEngine = engineFor[tech.id];
      if (newEngine) {
        s.engineId = newEngine;
        message += ` 已換裝${engineOf(newEngine).name}，航速大幅提升。`;
      }
      if (tech.id === "armor") s.hull = clamp(s.hull + 15, 0, 100);
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `研發：${tech.name}`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  repair: defineAction({
    description: "以備用零件維修船體。",
    request: z.object({ token: tokenField }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (s.hull >= 100) throw new Error("船體完整，不需要維修。");
      const thorAboard = heroPresent(s, "thor");
      const partsCost = thorAboard ? 5 : 10;
      if (res(s, "parts") < partsCost) throw new Error(`零件不足，維修需要 ${partsCost} 單位零件。`);
      s.resources.parts = res(s, "parts") - partsCost;
      s.hull = clamp(s.hull + (thorAboard ? 30 : 20), 0, 100);
      const message = `維修完成，船體完整度提升至 ${Math.round(s.hull)}%。${thorAboard ? "（雷神索爾協助，零件 -5、修復 +30%）" : ""}`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `維修船體至 ${Math.round(s.hull)}%`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  scanPlanet: defineAction({
    description: "以 AI 生成並登錄一顆新發現的行星（名稱、類型與資源），加入任務星圖。",
    request: z.object({ token: tokenField }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (s.phase === "prelaunch") throw new Error("發射後才能掃描新行星。");
      const near = destOf(s.leg?.toId ?? s.currentId).name;
      let planet: Planet | null = null;
      try {
        const generated = await ctx.inference.complete(
          `為一款繁體中文宇宙任務遊戲生成一顆新發現的行星，位於「${near}」附近。給它一個有想像力的中文名字、行星類型（例如冰封行星、熔岩行星、海洋行星）、一句話描述，以及它富含的一種資源（氦-3、稀有金屬、水冰、鐵礦、反物質微粒、奇異物質其中之一）。`,
          {
            schema: z.object({
              name: z.string().min(2).max(16),
              type: z.string().min(2).max(16),
              desc: z.string().min(6).max(80),
              resource: z.string().min(2).max(16),
            }),
            timeout_secs: 30,
          },
        );
        planet = {
          id: `p${Date.now()}`,
          name: generated.name,
          type: generated.type,
          desc: generated.desc,
          resource: generated.resource,
          color: ["#7ee8a2", "#ffb3e2", "#8fd8e8", "#ffd28f", "#c3a6ff"][s.scanCount % 5] ?? "#7ee8a2",
        };
      } catch {
        const names = ["新竹星", "福爾摩沙-9", "玉山星", "黑潮星", "蘭嶼星", "澎湖星", "阿里山星", "墾丁星"];
        const types = ["冰封行星", "海洋行星", "熔岩行星", "沙漠行星", "氣態巨行星"];
        const resources = ["水冰", "稀有金屬", "氦-3", "鐵礦"];
        planet = {
          id: `p${Date.now()}`,
          name: names[s.scanCount % names.length] ?? "新行星",
          type: types[Math.floor(rng(s) * types.length)] ?? "岩石行星",
          desc: `在${near}附近掃描到的未登錄天體，值得進一步探測。`,
          resource: resources[Math.floor(rng(s) * resources.length)] ?? "水冰",
          color: ["#7ee8a2", "#ffb3e2", "#8fd8e8", "#ffd28f", "#c3a6ff"][s.scanCount % 5] ?? "#7ee8a2",
        };
      }
      s.scanCount += 1;
      s.discovered = [planet, ...s.discovered].slice(0, 24);
      const message = `掃描發現新行星「${planet.name}」（${planet.type}），富含${planet.resource}。${planet.desc}`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `發現新行星：${planet.name}（${planet.type}）`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  suggestLoadout: defineAction({
    description: "以 AI 依船員人數與引擎建議出發物資配裝（數量），玩家可再自行調整。",
    request: z.object({
      token: tokenField,
      crewCount: z.number().int().min(2).max(8),
      engineId: z.string().min(1).max(30),
    }),
    response: z.object({
      items: z.record(z.string(), z.number()),
      note: z.string(),
    }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const itemList = ITEMS.map((i) => `${i.id}（${i.name}，每${i.unit} ${i.weightKg}kg，上限 ${i.maxQty}）`).join("、");
      try {
        const generated = await ctx.inference.complete(
          `為宇宙任務遊戲建議出發物資配裝：船員 ${args.crewCount} 人，引擎 ${engineOf(args.engineId).name}，總重上限 ${WEIGHT_LIMIT_KG}kg（含船員每人 ${CREW_WEIGHT_KG}kg）。目標依序前往月球、火星、小行星帶，途中要能採礦與研發。可用物品：${itemList}。請給每種物品的建議數量（整數，不需要的給 0），並用一句繁體中文說明配裝策略。`,
          {
            schema: z.object({
              items: z.record(z.string(), z.number().int().min(0).max(40)),
              note: z.string().min(4).max(120),
            }),
            timeout_secs: 30,
          },
        );
        const items: Record<string, number> = {};
        let weight = args.crewCount * CREW_WEIGHT_KG;
        for (const item of ITEMS) {
          let qty = clamp(Math.round(generated.items[item.id] ?? 0), 0, item.maxQty);
          while (qty > 0 && weight + qty * item.weightKg > WEIGHT_LIMIT_KG) qty -= 1;
          items[item.id] = qty;
          weight += qty * item.weightKg;
        }
        return { items, note: `AI 配裝建議（總重 ${weight} kg）：${generated.note}` };
      } catch {
        const base: Record<string, number> = {
          food: 8, water: 8, oxygen: 10, fuel: 6, medicine: 4, parts: 6, solar: 3,
          seeds: 2, drill: 1, armorplate: 3, laserparts: 2, missiles: 3, comms: 1, books: 2,
        };
        let weight = args.crewCount * CREW_WEIGHT_KG;
        const items: Record<string, number> = {};
        for (const item of ITEMS) {
          let qty = Math.min(base[item.id] ?? 0, item.maxQty);
          while (qty > 0 && weight + qty * item.weightKg > WEIGHT_LIMIT_KG) qty -= 1;
          items[item.id] = qty;
          weight += qty * item.weightKg;
        }
        return { items, note: `建議配裝（總重 ${weight} kg）：均衡攜帶食物、水、氧氣與採礦研發材料。` };
      }
    },
  }),

  // ------------------------------------------------ exploration (數迴)
  // Slitherlink is not a free-play minigame: it only opens by landing on an
  // exploration task created by an asteroid / small-planet encounter.
  // Landing within 1 real hour locks the full reward; after that the task
  // is queued (deferred) at half reward and stays playable.

  startExploration: defineAction({
    description: "降落探險：為探險任務隨機產生一題數迴（5×5／7×7／10×10，保證唯一解）；1 小時內降落鎖定完整物資獎勵，逾時任務獎勵減半。",
    request: z.object({
      token: tokenField,
      taskId: z.string().min(1).max(80),
      size: z.number().int(),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (s.phase === "prelaunch") throw new Error("發射後才能探險。");
      if (!EXPLORATION_SIZES.includes(args.size as (typeof EXPLORATION_SIZES)[number])) {
        throw new Error("數迴尺寸請選 5×5、7×7 或 10×10。");
      }
      const task = s.explorationTasks.find((t) => t.id === args.taskId);
      if (!task) throw new Error("找不到這個探險任務（可能已完成或被移除）。");
      if (task.status === "active") throw new Error("這個任務已經降落探險中，請完成目前的數迴。");
      if (s.explorationTasks.some((t) => t.status === "active")) {
        throw new Error("已有探險進行中，先完成或放棄目前的數迴，再降落下一個天體。");
      }
      const now = Date.now();
      const timely = explorationStatus(task, now) === "timely";
      const puzzle = generateSlitherlink(args.size, () => rng(s));
      task.status = "active";
      task.size = args.size;
      task.clues = puzzle.clues;
      task.solution = puzzle.solution;
      task.startedAt = now;
      task.timelyLocked = timely;
      task.hintsUsed = 0;
      task.answerRevealed = false;
      task.answerCostPaid = null;
      const reward = boostedReward(s, explorationReward(args.size, timely, 0));
      const message = timely
        ? `已降落${task.sourceName}（即時探險加成）！完成 ${args.size}×${args.size} 數迴可得食物 +${reward.food}、水 +${reward.water}、零件 +${reward.parts}、種子 +${reward.seeds}。`
        : `已降落${task.sourceName}（延後探險，物資減少）。完成 ${args.size}×${args.size} 數迴可得食物 +${reward.food}、水 +${reward.water}、零件 +${reward.parts}、種子 +${reward.seeds}。`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `降落探險：${task.sourceName}（${args.size}×${args.size} 數迴，${timely ? "即時探險加成" : "延後探險物資減半"}）`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  submitExploration: defineAction({
    description: "送出數迴答案邊集合；伺服器驗證數字規則與單一迴路後發放物資，每個探險任務只能領獎一次。",
    request: z.object({
      token: tokenField,
      taskId: z.string().min(1).max(80),
      edges: z.array(z.number().int().min(0).max(500)).max(300),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      const task = s.explorationTasks.find((t) => t.id === args.taskId);
      if (!task || task.status !== "active" || !task.size) {
        throw new Error("這個探險任務不在進行中，無法領獎。");
      }
      if (!validateSlitherlink(task.size, task.clues, args.edges)) {
        throw new Error("數迴還沒完成：請確認每個數字四邊的線段數正確，且所有線段連成一條無分支的單一迴路。");
      }
      const reward = boostedReward(s, explorationReward(task.size, task.timelyLocked, task.hintsUsed));
      s.resources.food = res(s, "food") + reward.food;
      s.resources.water = res(s, "water") + reward.water;
      s.resources.parts = res(s, "parts") + reward.parts;
      s.resources.seeds = res(s, "seeds") + reward.seeds;
      s.explorationTasks = s.explorationTasks.filter((t) => t.id !== task.id);
      s.explorationSolvedCount += 1;
      s.minigameLastAt = Date.now();
      const mins = task.startedAt ? Math.max(1, Math.round((Date.now() - task.startedAt) / 60000)) : 0;
      const message =
        `🎉 數迴完成！${task.sourceName}探險成功（${task.size}×${task.size}，用時約 ${mins} 分鐘` +
        `${task.timelyLocked ? "，即時探險加成" : "，延後探險物資減半"}${task.hintsUsed > 0 ? `，使用 ${task.hintsUsed} 次提示` : ""}${task.answerRevealed ? "，曾付物資看答案" : ""}${heroEffects(s).explorationBonus > 0 ? `，英雄加成 +${Math.round(heroEffects(s).explorationBonus * 100)}%` : ""}）：` +
        `食物 +${reward.food}、水 +${reward.water}、零件 +${reward.parts}、種子 +${reward.seeds}。`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, message);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  hintExploration: defineAction({
    description: "數迴提示：指出一條畫錯或漏畫的邊；每次提示使該任務獎勵減少 10%（最多減半）。",
    request: z.object({
      token: tokenField,
      taskId: z.string().min(1).max(80),
      edges: z.array(z.number().int().min(0).max(500)).max(300),
    }),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      edgeId: z.number(),
      shouldBeLine: z.boolean(),
    }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      const task = s.explorationTasks.find((t) => t.id === args.taskId);
      if (!task || task.status !== "active" || !task.size) {
        throw new Error("這個探險任務不在進行中。");
      }
      const solution = new Set(task.solution);
      const current = new Set(args.edges);
      const wrong = [...current].filter((e) => !solution.has(e));
      const missing = task.solution.filter((e) => !current.has(e));
      if (wrong.length === 0 && missing.length === 0) {
        throw new Error("你的迴路已經完成了，直接送出領獎吧！");
      }
      // Prefer pointing out a wrong edge; otherwise reveal a missing one.
      const pickWrong = wrong.length > 0 && (missing.length === 0 || rng(s) < 0.6);
      const edgeId = pickWrong
        ? wrong[Math.floor(rng(s) * wrong.length)]!
        : missing[Math.floor(rng(s) * missing.length)]!;
      task.hintsUsed += 1;
      await saveState(ctx, s);
      ctx.invalidateQueries();
      return {
        ok: true,
        message: pickWrong
          ? `提示：標示的那條邊不屬於迴路，請移除它。（已用 ${task.hintsUsed} 次提示，獎勵 -${Math.min(50, task.hintsUsed * 10)}%）`
          : `提示：標示的那條邊屬於迴路，已幫你畫上。（已用 ${task.hintsUsed} 次提示，獎勵 -${Math.min(50, task.hintsUsed * 10)}%）`,
        edgeId,
        shouldBeLine: !pickWrong,
      };
    },
  }),

  quoteAnswerCost: defineAction({
    description: "查詢目前數迴「看答案」的動態物資價格：依棋盤尺寸、即時／延後獎勵、目前完成進度與提示次數計算（黑寡婦在船上半價）；只報價、不扣物資、不揭露解答。",
    request: z.object({
      token: tokenField,
      taskId: z.string().min(1).max(80),
      edges: z.array(z.number().int().min(0).max(500)).max(300),
    }),
    response: z.object({
      ok: z.boolean(),
      cost: z.record(z.string(), z.number()),
      progressRatio: z.number(),
      canAfford: z.boolean(),
      missing: z.string().nullable(),
      alreadyRevealed: z.boolean(),
    }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      const task = s.explorationTasks.find((t) => t.id === args.taskId);
      if (!task || task.status !== "active" || !task.size) {
        throw new Error("這個探險任務不在進行中。");
      }
      const { cost, progressRatio } = answerCost(s, task, args.edges);
      const missing = missingText(s, cost);
      return {
        ok: true,
        cost,
        progressRatio,
        canAfford: missing === null,
        missing,
        alreadyRevealed: task.answerRevealed,
      };
    },
  }),

  revealAnswer: defineAction({
    description: "付動態計算的物資看數迴答案：伺服器確認物資足夠並扣除後才回傳解答邊集合；物資不足不扣。同一題只扣一次，之後可免費再次查看；照著答案完成仍可領獎。",
    request: z.object({
      token: tokenField,
      taskId: z.string().min(1).max(80),
      edges: z.array(z.number().int().min(0).max(500)).max(300),
    }),
    response: z.object({
      ok: z.boolean(),
      message: z.string(),
      solution: z.array(z.number()),
      cost: z.record(z.string(), z.number()),
      charged: z.boolean(),
    }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      const task = s.explorationTasks.find((t) => t.id === args.taskId);
      if (!task || task.status !== "active" || !task.size) {
        throw new Error("這個探險任務不在進行中。");
      }
      if (task.answerRevealed) {
        return {
          ok: true,
          message: "這題的答案已經付過物資了，免費再次顯示（同一題只扣一次）。",
          solution: task.solution,
          cost: task.answerCostPaid ?? {},
          charged: false,
        };
      }
      const { cost, progressRatio } = answerCost(s, task, args.edges);
      const missing = missingText(s, cost);
      if (missing) {
        throw new Error(`物資不足，無法看答案：${missing}。看答案需要${costText(cost)}（未扣除任何物資）。可以先完成一部分降低價格，或去採集／探險補充物資。`);
      }
      deductCost(s, cost);
      task.answerRevealed = true;
      task.answerCostPaid = cost;
      const message =
        `👁 已付${costText(cost)}查看${task.sourceName}數迴答案` +
        `（${task.size}×${task.size}，完成進度約 ${Math.round(progressRatio * 100)}%${heroPresent(s, "widow") ? "，黑寡婦情報半價" : ""}）。` +
        `淡色線條就是解答，也可以一鍵填入；照著完成送出仍可領獎，同一題不會再扣第二次。`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `數迴看答案：${task.sourceName}（${task.size}×${task.size}，付${costText(cost)}）`);
      ctx.invalidateQueries();
      return { ok: true, message, solution: task.solution, cost, charged: true };
    },
  }),

  inviteHero: defineAction({
    description: "邀請在小行星／小星球遇到的復仇者英雄成為臨時船員：扣除邀請物資（涵蓋停留期間所需），能力立即生效，停留期滿自動離開。",
    request: z.object({ token: tokenField, taskId: z.string().min(1).max(80) }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (s.phase === "prelaunch") throw new Error("發射後才能邀請英雄上船。");
      const task = s.explorationTasks.find((t) => t.id === args.taskId);
      const offer = task?.heroOffer;
      if (!task || !offer || offer.status !== "offered") {
        throw new Error("這個探險任務目前沒有可邀請的英雄（可能已邀請、已婉拒，或任務已結束）。");
      }
      const hero = heroOf(offer.heroId);
      if (!hero) throw new Error("找不到這位英雄。");
      if (heroPresent(s, hero.id)) throw new Error(`${hero.name}已經在船上了。`);
      if (s.temporaryCrew.length >= MAX_TEMPORARY_CREW) {
        throw new Error(`臨時船員艙位已滿（最多 ${MAX_TEMPORARY_CREW} 位英雄），等一位離開後再邀請。`);
      }
      const missing = missingText(s, offer.inviteCost);
      if (missing) {
        throw new Error(`物資不足，無法邀請${hero.name}：${missing}。邀請需要${costText(offer.inviteCost)}（未扣除任何物資，邀請機會仍保留）。`);
      }
      deductCost(s, offer.inviteCost);
      offer.status = "invited";
      s.temporaryCrew.push({
        heroId: hero.id,
        joinedAt: Date.now(),
        expiresAtCrewSec: s.crewGameSec + offer.stayDays * 86400,
        stayDays: offer.stayDays,
        sourceName: task.sourceName,
      });
      s.heroInvitedCount += 1;
      const message =
        `🦸 ${hero.name}（${hero.title}）加入船員！付${costText(offer.inviteCost)}，停留 ${offer.stayDays} 個遊戲日` +
        `（依目前 ${s.speed}x 倍率約 ${((offer.stayDays * 86400) / s.speed / 3600).toFixed(1)} 小時真實時間，離線也計時）。能力生效中：${hero.ability}。`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `邀請英雄：${hero.name}加入臨時船員（${task.sourceName}，付${costText(offer.inviteCost)}，停留 ${offer.stayDays} 遊戲日，${hero.ability}）`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  declineHero: defineAction({
    description: "婉拒英雄的邀請機會；航行與探險任務照常進行。",
    request: z.object({ token: tokenField, taskId: z.string().min(1).max(80) }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      const task = s.explorationTasks.find((t) => t.id === args.taskId);
      const offer = task?.heroOffer;
      if (!task || !offer || offer.status !== "offered") {
        throw new Error("這個探險任務目前沒有待回覆的英雄邀請。");
      }
      const hero = heroOf(offer.heroId);
      offer.status = "declined";
      const message = `已婉拒${hero?.name ?? "英雄"}的加入邀請，航行與探險照常進行。之後在其他小行星還有機會遇到英雄。`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `婉拒英雄邀請：${hero?.name ?? offer.heroId}（${task.sourceName}）`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  abandonExploration: defineAction({
    description: "放棄目前的數迴並返回軌道；任務保留，重新降落時依當時是否逾時決定獎勵等級。",
    request: z.object({ token: tokenField, taskId: z.string().min(1).max(80) }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      const task = s.explorationTasks.find((t) => t.id === args.taskId);
      if (!task) throw new Error("找不到這個探險任務。");
      task.status = "offered";
      task.size = null;
      task.clues = [];
      task.solution = [];
      task.startedAt = null;
      task.timelyLocked = false;
      task.hintsUsed = 0;
      task.answerRevealed = false;
      task.answerCostPaid = null;
      const queued = explorationStatus(task, Date.now()) === "queued";
      if (queued) task.queuedNotified = true;
      const message = queued
        ? `已返回軌道。${task.sourceName}的任務存入待處理清單，之後再降落探險物資減半。`
        : `已返回軌道。${task.sourceName}仍在 1 小時即時探險窗口內，重新降落仍可得完整物資。`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `放棄本次探險：${task.sourceName}`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  deferExploration: defineAction({
    description: "主動把探險任務延後：立即存入待處理清單，之後遊玩獎勵減半。",
    request: z.object({ token: tokenField, taskId: z.string().min(1).max(80) }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      const task = s.explorationTasks.find((t) => t.id === args.taskId);
      if (!task || task.status !== "offered") throw new Error("這個任務無法延後。");
      task.deadlineAt = Math.min(task.deadlineAt, Date.now() - 1);
      task.queuedNotified = true;
      const message = `${task.sourceName}已存入待處理探險任務，之後回來再玩，物資減半。`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `探險任務延後：${task.sourceName}（待處理，物資減半）`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  dismissExploration: defineAction({
    description: "移除一個待處理探險任務（不領獎）。",
    request: z.object({ token: tokenField, taskId: z.string().min(1).max(80) }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      const task = s.explorationTasks.find((t) => t.id === args.taskId);
      if (!task) throw new Error("找不到這個探險任務。");
      if (task.status === "active") throw new Error("探險進行中，請先放棄目前的數迴。");
      s.explorationTasks = s.explorationTasks.filter((t) => t.id !== task.id);
      const message = `已移除探險任務：${task.sourceName}。`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, message);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  // ------------------------------------------------------- greenhouse

  plantCrop: defineAction({
    description: "在船艙溫室的種植格種下食物植物（生菜／馬鈴薯／番茄／蘋果果樹），消耗種子與水，隨遊戲時間成長。",
    request: z.object({
      token: tokenField,
      plotIndex: z.number().int().min(0).max(PLOT_COUNT - 1),
      cropId: z.string().min(1).max(30),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (s.phase === "prelaunch") throw new Error("發射後才能在船艙溫室種植。");
      const crop = cropOf(args.cropId);
      if (!crop) throw new Error("找不到這種作物。");
      if (s.greenhouse.plots[args.plotIndex]) throw new Error("這個種植格已經有植物了。");
      if (res(s, "seeds") < crop.seedCost) {
        throw new Error(`種子不足：${crop.name}需要 ${crop.seedCost} 包種子，目前 ${Math.floor(res(s, "seeds"))} 包。可用零件換種子，或完成探險任務取得種子。`);
      }
      if (res(s, "water") < crop.waterCost) {
        throw new Error(`飲用水不足：種植${crop.name}需要 ${crop.waterCost} 公升水。`);
      }
      if (res(s, "parts") < crop.partsCost) {
        throw new Error(`零件不足：種植${crop.name}需要 ${crop.partsCost} 單位零件（支架與養分）。`);
      }
      s.resources.seeds = res(s, "seeds") - crop.seedCost;
      s.resources.water = res(s, "water") - crop.waterCost;
      s.resources.parts = res(s, "parts") - crop.partsCost;
      s.greenhouse.plots[args.plotIndex] = {
        cropId: crop.id,
        growthSec: 0,
        plantedAt: Date.now(),
        harvestCount: 0,
      };
      const message = `🌰 已在溫室第 ${args.plotIndex + 1} 格種下${crop.name}，約 ${crop.growDays} 個遊戲日後收成（太空溫室科技可加速）。`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `種植：${crop.name}（溫室第 ${args.plotIndex + 1} 格）`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  harvestCrop: defineAction({
    description: "收成成熟的植物取得食物（與氧氣）；番茄與果樹會留株再結果，其他作物收成時留種並清空種植格。",
    request: z.object({
      token: tokenField,
      plotIndex: z.number().int().min(0).max(PLOT_COUNT - 1),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      const plant = s.greenhouse.plots[args.plotIndex];
      if (!plant) throw new Error("這個種植格是空的。");
      const crop = cropOf(plant.cropId);
      if (!crop) throw new Error("找不到這種作物。");
      const matureSec = crop.growDays * 86400;
      if (plant.growthSec < matureSec) {
        const leftDays = ((matureSec - plant.growthSec) / 86400).toFixed(1);
        throw new Error(`${crop.name}還沒成熟，約再 ${leftDays} 個遊戲日可收成。`);
      }
      const bonus = s.tech.includes("greenhouse") ? 1.25 : 1;
      const food = Math.round(crop.foodYield * bonus);
      const oxygen = Math.round(crop.oxygenYield * bonus);
      s.resources.food = res(s, "food") + food;
      s.resources.oxygen = res(s, "oxygen") + oxygen;
      s.harvestCount += 1;
      let message: string;
      if (crop.regrowDays > 0) {
        plant.harvestCount += 1;
        plant.growthSec = matureSec - crop.regrowDays * 86400;
        message = `🧺 收成${crop.name}：食物 +${food}、氧氣 +${oxygen}。植株保留，約 ${crop.regrowDays} 個遊戲日後再結果。`;
      } else {
        s.resources.seeds = res(s, "seeds") + 1;
        s.greenhouse.plots[args.plotIndex] = null;
        message = `🧺 收成${crop.name}：食物 +${food}、氧氣 +${oxygen}，並留種 +1 包種子，種植格已清空可再種。`;
      }
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `收成：${message}`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  clearPlot: defineAction({
    description: "移除種植格中的植物（不退還成本），騰出空間重新種植。",
    request: z.object({
      token: tokenField,
      plotIndex: z.number().int().min(0).max(PLOT_COUNT - 1),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      const plant = s.greenhouse.plots[args.plotIndex];
      if (!plant) throw new Error("這個種植格已經是空的。");
      const name = cropOf(plant.cropId)?.name ?? "植物";
      s.greenhouse.plots[args.plotIndex] = null;
      const message = `已移除溫室第 ${args.plotIndex + 1} 格的${name}，可以重新種植。`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, message);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  exchangeSeeds: defineAction({
    description: "以 10 單位零件向船員交換／合成 1 包溫室種子。",
    request: z.object({ token: tokenField }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (s.phase === "prelaunch") throw new Error("發射後才能換種子。");
      if (res(s, "parts") < 10) throw new Error("零件不足，換 1 包種子需要 10 單位零件。");
      s.resources.parts = res(s, "parts") - 10;
      s.resources.seeds = res(s, "seeds") + 1;
      const message = "已用 10 單位零件換得 1 包溫室種子。";
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, message);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),


  // ------------------------------------------ v7 survival / rescue / news

  setWorldEconomy: defineAction({
    description:
      "注入每日世界經濟指數與地球新聞（由主代理/cron 依股市與世界 top news 整理後傳入，artifact 不直接抓股市）：index 100 為中性、越高地球救援船越快；news 1–2 篇會顯示在遊戲並寫入任務紀錄，船員 OS 可再針對新聞對話。進行中的地球救援 ETA 會依新指數即時調整。",
    request: z.object({
      date: z.string().trim().min(4).max(20),
      index: z.number().min(20).max(250),
      summary: z.string().trim().min(1).max(500),
      news: z
        .array(
          z.object({
            title: z.string().trim().min(1).max(200),
            summary: z.string().trim().min(1).max(1000),
            source: z.string().trim().min(1).max(120),
            url: z.string().trim().max(500),
          }),
        )
        .max(5)
        .optional(),
    }),
    response: z.object({
      ok: z.boolean(), message: z.string(), economyFactor: z.number(),
      newsAdded: z.number(), rescueEtaAdjusted: z.boolean(),
    }),
    async handler(ctx, args) {
      const s = await tick(ctx);
      const now = Date.now();
      const oldFactor = economyFactor(s);
      s.worldEconomy = { date: args.date, index: args.index, summary: args.summary, updatedAt: now };
      const newFactor = economyFactor(s);
      // Rescue ship speed follows the economy day by day: rescale the
      // remaining time of any Earth ship already enroute.
      let adjusted = false;
      for (const m of s.supplyMissions) {
        if (m.source === "earth" && m.status === "enroute" && m.etaAt > now) {
          m.etaAt = Math.round(now + (m.etaAt - now) * (oldFactor / newFactor));
          m.economyIndex = args.index;
          adjusted = true;
        }
      }
      let newsAdded = 0;
      const newsCommits: string[] = [];
      for (const item of args.news ?? []) {
        const id = `${args.date}:${item.title}`;
        if (s.earthNews.some((n) => n.id === id)) continue;
        s.earthNews.push({ id, date: args.date, ...item, receivedAt: now });
        newsAdded += 1;
        newsCommits.push(`地球新聞傳送【${item.source}】${item.title}：${item.summary}`);
      }
      s.earthNews = s.earthNews.slice(-30);
      await saveState(ctx, s);
      await addCommit(ctx, `世界經濟指數更新（${args.date}）：${args.index}（救援速度 ×${newFactor.toFixed(2)}）${args.summary}`);
      for (const m of newsCommits) await addCommit(ctx, m);
      ctx.invalidateQueries();
      return {
        ok: true,
        message: `已接收地球傳輸：${args.date} 世界經濟指數 ${args.index}（救援速度 ×${newFactor.toFixed(2)}），新聞 ${newsAdded} 篇${adjusted ? "，進行中的地球救援 ETA 已依新指數調整" : ""}。`,
        economyFactor: newFactor,
        newsAdded,
        rescueEtaAdjusted: adjusted,
      };
    },
  }),

  requestRescue: defineAction({
    description:
      "按下求救 SOS：地球派出新火箭／新飛船、基地派出物資艙（source=earth/base/both），本船原地等待，兩邊顯示 ETA 競速，先到者補給（地球先到還換新飛船、帶來新船員或寵物），後到者改為額外補給。地球船速度依世界經濟指數變化。",
    request: z.object({
      token: tokenField,
      source: z.enum(["earth", "base", "both"]).optional(),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (s.phase === "prelaunch") throw new Error("尚未發射，不需要求救。");
      if (s.missionEnded) throw new Error("任務已結束（全體船員過世），無法求救。請重新開始新任務線。");
      const source = args.source ?? "both";
      const endurance = enduranceDays(s);
      const avgHealth = aliveCrew(s).length
        ? aliveCrew(s).reduce((a, c) => a + c.health, 0) / aliveCrew(s).length
        : 0;
      if (endurance > 30 && s.hull > 40 && avgHealth >= 65) {
        throw new Error(`目前物資還夠用約 ${Math.floor(endurance)} 天、船體 ${Math.round(s.hull)}%，地球任務中心回覆：先靠自己撐住，續航低於 30 天或船體重損時再呼叫救援。`);
      }
      const now = Date.now();
      const distKm = currentDistFromEarthKm(s);
      const speedScale = clamp(Math.sqrt(s.speed / 60), 0.5, 4);
      const etaMinutes = (dist: number, factor: number) =>
        clamp((2 + Math.log10(dist / 384_400 + 1) * 16) / factor / speedScale, 0.5, 240);
      const created: SupplyMission[] = [];
      const wantEarth = source === "earth" || source === "both";
      const wantBase = source === "base" || source === "both";
      if (wantEarth && !s.supplyMissions.some((m) => m.source === "earth" && m.status === "enroute")) {
        const factor = economyFactor(s);
        created.push({
          id: `sos-earth-${now}`,
          source: "earth",
          sourceName: "地球・台北救援船",
          calledAt: now,
          etaAt: now + Math.round(etaMinutes(distKm, factor) * 60_000),
          status: "enroute",
          extra: false,
          economyIndex: s.worldEconomy?.index ?? null,
          shipName: SHIP_NAMES[Math.min(s.shipGeneration, SHIP_NAMES.length - 1)] ?? null,
        });
      }
      if (wantBase) {
        if (s.bases.length === 0) {
          if (source === "base") throw new Error("還沒有任何基地。先在小行星／行星建立基地，基地才能派物資艙。");
        } else if (!s.supplyMissions.some((m) => m.source === "base" && m.status === "enroute")) {
          const base = [...s.bases].sort(
            (a, b) => Math.abs(a.distFromEarthKm - distKm) - Math.abs(b.distFromEarthKm - distKm),
          )[0]!;
          const baseDist = Math.max(200_000, Math.abs(base.distFromEarthKm - distKm));
          created.push({
            id: `sos-base-${now}`,
            source: "base",
            sourceName: `${base.name}物資艙`,
            calledAt: now,
            etaAt: now + Math.round(etaMinutes(baseDist, 1.15) * 60_000),
            status: "enroute",
            extra: false,
            economyIndex: null,
            shipName: null,
          });
        }
      }
      if (created.length === 0) throw new Error("救援／補給已經在路上，不用重複呼叫。看地標 ETA 等它抵達，或改去附近小行星尋找物資。");
      s.supplyMissions.push(...created);
      s.waitingForRescue = true;
      s.rescueCount += 1;
      const etaText = created
        .map((m) => `${m.sourceName}預計 ${new Date(m.etaAt).toLocaleTimeString("zh-TW", { timeZone: "Asia/Taipei", hour12: false })} 抵達`)
        .join("；");
      const message = `🆘 求救訊號已發出！本船原地等待（航行暫停、物資續耗）。${etaText}。${created.length > 1 ? "地球與基地競速中，先到者先補給，後到者改為額外補給。" : ""}地球船速度依世界經濟指數（目前 ${s.worldEconomy ? `${s.worldEconomy.index}，×${economyFactor(s).toFixed(2)}` : "尚無資料，以中性速度航行"}），也期待地球發明最新飛船來換。`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `求救 SOS：${etaText}（物資續航約 ${Math.floor(endurance)} 天）`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  cancelSupply: defineAction({
    description: "取消進行中的救援／補給呼叫，恢復航行（已取消的船隻返航）。",
    request: z.object({ token: tokenField }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      const enroute = s.supplyMissions.filter((m) => m.status === "enroute");
      if (enroute.length === 0) throw new Error("目前沒有進行中的救援／補給。");
      for (const m of enroute) m.status = "cancelled";
      s.waitingForRescue = false;
      const message = `已取消求救，${enroute.map((m) => m.sourceName).join("、")}返航，火箭恢復航行。`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `取消求救：${enroute.map((m) => m.sourceName).join("、")}返航`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  divertToAsteroid: defineAction({
    description:
      "不等救援了：改去附近小行星／小星球等待並尋找物資（立即出現探險任務，數迴完成可得補給）；救援／物資艙仍會照 ETA 會合抵達。",
    request: z.object({ token: tokenField }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (s.phase === "prelaunch") throw new Error("尚未發射。");
      if (s.missionEnded) throw new Error("任務已結束，無法行動。");
      const now = Date.now();
      s.waitingForRescue = false;
      let message: string;
      const existing = s.explorationTasks.find((t) => t.status === "offered" || t.status === "active");
      if (existing) {
        message = `改往附近的${existing.sourceName}等待並尋找物資：完成數迴探險可得補給。救援／物資艙仍會照 ETA 過來會合。`;
      } else if (s.explorationTasks.length < 12) {
        const spawnMsg = spawnExploration(s, now);
        message = `改去附近小行星等待並尋找物資。${spawnMsg}救援／物資艙仍會照 ETA 過來會合。`;
      } else {
        message = "附近探險任務已排滿，先完成手邊的數迴探險取得物資；救援／物資艙仍會照 ETA 抵達。";
      }
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, "改去附近小行星等待／尋找物資（救援仍照 ETA 會合）");
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  establishBase: defineAction({
    description:
      "在目前停靠的行星／天體，或探險任務的小行星／小星球建立基地（耗零件 30、食物 40、水 40），基地會標在宇宙地圖地標上，之後呼叫補給時可派物資艙競速救援。",
    request: z.object({
      token: tokenField,
      taskId: z.string().min(1).max(80).optional(),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (s.phase === "prelaunch") throw new Error("發射後才能建立基地。");
      if (s.missionEnded) throw new Error("任務已結束，無法建立基地。");
      let sourceName: string;
      let locationId: string | null = null;
      let dist = currentDistFromEarthKm(s);
      if (args.taskId) {
        const task = s.explorationTasks.find((t) => t.id === args.taskId);
        if (!task) throw new Error("找不到這個探險任務，無法在此建立基地。");
        sourceName = task.sourceName;
      } else if (s.explorationTasks.some((t) => t.status === "active" || t.status === "offered")) {
        // No taskId given: build at the nearest exploration body.
        const task = s.explorationTasks.find((t) => t.status === "active") ??
          s.explorationTasks.find((t) => t.status === "offered")!;
        sourceName = task.sourceName;
      } else if (s.phase === "arrived" && s.currentId !== "earth") {
        const dest = destOf(s.currentId);
        sourceName = dest.name;
        locationId = dest.id;
        dist = dest.distFromEarthKm;
      } else {
        throw new Error("要在行星／天體停靠時，或有小行星／小星球探險任務時，才能建立基地。");
      }
      if (s.bases.some((b) => b.sourceName === sourceName)) {
        throw new Error(`${sourceName}已經有基地了。`);
      }
      const cost = { parts: 30, food: 40, water: 40 };
      const missing = missingText(s, cost);
      if (missing) throw new Error(`建立基地物資不足：${missing}（需要零件 30、食物 40、水 40）。`);
      deductCost(s, cost);
      const base: Base = {
        id: `base-${Date.now()}`,
        name: `${sourceName}基地`,
        locationId,
        sourceName,
        distFromEarthKm: dist,
        establishedAt: Date.now(),
        level: 1,
      };
      s.bases.push(base);
      const message = `🏠 基地建立完成：${base.name}（耗零件 30、食物 40、水 40），已標在宇宙地圖地標上。之後按求救時，基地可派物資艙與地球救援競速，先到先補給。`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `建立基地：${base.name}`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  fireLaser: defineAction({
    description:
      "座艙武器射擊：對外星飛船／外星生物的移動弱點開火（x、y 為座艙畫面 0–1 座標，weapon 選 laser 雷射或 missile 飛彈，省略時沿用舊行為：有雷射用雷射、否則用飛彈）。雷射需研發雷射武器、每發耗電力 5、冷卻 0.8 秒、連發低傷；飛彈每發耗 1 枚、冷卻 2.5 秒、高傷且命中半徑較寬，研發飛彈發射系統再提升。命中弱點核心獎勵最高、擦傷船身有少量傷害、未命中遭反擊（防護罩／裝甲／雷神減少反擊傷害）。敵方有血量，擊毀得獎勵；彈藥與電力由伺服器驗證扣除、不會負數；逾時事件自動繞過不卡航行。回報 weapon、tier、damage、enemyHp、shotsLeft、cooldownMs 與剩餘彈藥。",
    request: z.object({
      token: tokenField,
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
      weapon: z.enum(["laser", "missile"]).optional(),
    }),
    response: z.object({
      ok: z.boolean(), hit: z.boolean(), message: z.string(),
      weapon: z.string(), tier: z.enum(["critical", "weak", "graze", "miss"]),
      damage: z.number(), enemyHp: z.number(), enemyMaxHp: z.number(),
      shotsLeft: z.number(), cooldownMs: z.number(),
      missiles: z.number(), power: z.number(), defeated: z.boolean(),
    }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      const now = Date.now();
      const ev = s.pendingEvent;
      if (!ev || (ev.kind !== "aliens" && ev.kind !== "alienCreature")) {
        throw new Error("目前沒有可瞄準的外星目標。平時可在座艙練習瞄準（不耗彈藥）。");
      }
      ensureCombat(ev, now, () => rng(s));
      const hasLaser = s.tech.includes("laser");
      const weaponId = args.weapon ?? (hasLaser ? "laser" : "missile");
      const weapon = WEAPONS.find((w) => w.id === weaponId) ?? WEAPONS[0];
      // Availability + ammo, validated before anything is deducted.
      if (weaponId === "laser" && !hasLaser) {
        throw new Error("尚未研發雷射武器，無法使用雷射炮；請改用飛彈，或回主畫面研發雷射武器。");
      }
      const ammoBefore = res(s, weapon.ammoResource);
      if (ammoBefore < weapon.ammoCost) {
        throw new Error(
          weaponId === "laser"
            ? `電力不足，雷射發射需要 ${weapon.ammoCost} 單位電力（目前 ${Math.floor(ammoBefore)}）。`
            : `飛彈已用完（剩 0 枚），無法發射；${hasLaser ? "請改用雷射炮" : "也尚未研發雷射武器，只能逃跑、繞行或付物資引開對方"}。`,
        );
      }
      if (ev.cooldownUntil && now < ev.cooldownUntil) {
        throw new Error(`武器冷卻中，還需 ${((ev.cooldownUntil - now) / 1000).toFixed(1)} 秒才能再發射。`);
      }
      s.resources[weapon.ammoResource] = Math.max(0, ammoBefore - weapon.ammoCost);
      ev.cooldownUntil = now + weapon.cooldownMs;
      ev.shotsLeft = Math.max(0, (ev.shotsLeft ?? 8) - 1);

      const missileSys = s.tech.includes("missileSys");
      const radius = weapon.radius + (weaponId === "missile" && missileSys ? 0.05 : 0);
      const bodyRadius = weapon.bodyRadius + (weaponId === "missile" && missileSys ? 0.04 : 0);
      const wp = weakPointAtTime(ev, now);
      const dist = Math.hypot(args.x - wp.x, args.y - wp.y);
      const enemy = ev.enemyName ?? "外星目標";
      const tier: "critical" | "weak" | "graze" | "miss" =
        dist <= 0.05 ? "critical" : dist <= radius ? "weak" : dist <= bodyRadius ? "graze" : "miss";
      const sysBonus = weaponId === "missile" && missileSys ? 15 : 0;
      const damage =
        tier === "critical" ? weapon.damageCritical + sysBonus
        : tier === "weak" ? weapon.damageWeak + sysBonus
        : tier === "graze" ? weapon.damageGraze + Math.round(sysBonus / 2)
        : 0;
      ev.enemyHp = Math.max(0, (ev.enemyHp ?? 100) - damage);
      const defeated = ev.enemyHp <= 0;
      const defense = (s.tech.includes("shield") ? 0.45 : 1) * (s.tech.includes("armor") ? 0.6 : 1) * (heroPresent(s, "thor") ? 0.5 : 1);
      let message: string;
      if (defeated) {
        const critical = tier === "critical";
        const lootParts = (critical ? 30 : 15) + Math.round(rng(s) * 15);
        s.resources.parts = res(s, "parts") + lootParts;
        s.elements.rareMetal = elem(s, "rareMetal") + (critical ? 2 : 1);
        s.resources.food = res(s, "food") + 20;
        s.alienVictories += 1;
        s.pendingEvent = null;
        message = `🎯 ${weapon.name}${critical ? "正中弱點核心" : "命中弱點"}（傷害 ${damage}）！${enemy}被擊退，回收零件 +${lootParts}、稀有金屬 +${critical ? 2 : 1}、食物 +20。`;
      } else if (tier === "miss") {
        const dmg = Math.round((6 + rng(s) * 8) * defense);
        s.hull = clamp(s.hull - dmg, 1, 100);
        for (const c of aliveCrew(s)) c.health = clamp(c.health - 3, 0, 100);
        if (ev.shotsLeft <= 0) {
          s.pendingEvent = null;
          message = `💥 ${weapon.name}未命中（偏離弱點 ${Math.round(dist * 100)}%），${enemy}反擊，船體受損 ${dmg}%，武器過熱只能脫離戰場。`;
        } else {
          message = `💥 ${weapon.name}未命中（偏離弱點 ${Math.round(dist * 100)}%，命中半徑 ${Math.round(radius * 100)}%），${enemy}反擊，船體受損 ${dmg}%（防護罩／裝甲已減傷）。敵方血量 ${ev.enemyHp}/${ev.enemyMaxHp}，還剩 ${ev.shotsLeft} 發射擊窗口，弱點正在移動，瞄準發光處再射！`;
        }
      } else {
        // Graze still draws a lighter counterattack; weak/critical hits
        // stagger the enemy so it cannot answer this round.
        let counterText = "";
        if (tier === "graze") {
          const dmg = Math.round((3 + rng(s) * 5) * defense);
          s.hull = clamp(s.hull - dmg, 1, 100);
          counterText = `${enemy}擦傷後反擊，船體受損 ${dmg}%。`;
        }
        if (ev.shotsLeft <= 0) {
          s.pendingEvent = null;
          message = `🎯 ${weapon.name}${tier === "critical" ? "正中弱點核心" : tier === "weak" ? "命中弱點" : "擦傷船身"}（傷害 ${damage}），但武器過熱，${enemy}帶傷撤退。${counterText}`;
          s.alienVictories += 1;
        } else {
          message = `🎯 ${weapon.name}${tier === "critical" ? "正中弱點核心" : tier === "weak" ? "命中弱點" : "擦傷船身"}（傷害 ${damage}）！${enemy}血量剩 ${ev.enemyHp}/${ev.enemyMaxHp}，還剩 ${ev.shotsLeft} 發射擊窗口。${counterText}弱點位置已改變，繼續瞄準！`;
        }
      }
      // The enemy evades after every non-lethal shot: new weak-point
      // anchor (where it is now) + a fresh velocity, from this instant.
      if (s.pendingEvent === ev) {
        ev.weakPoint = wp;
        const speed = 0.05 + rng(s) * 0.07;
        const angle = rng(s) * Math.PI * 2;
        ev.weakPointVel = { x: Math.cos(angle) * speed, y: Math.sin(angle) * speed * 0.7 };
        ev.weakPointAt = now;
      }
      s.lastSummary = message;
      const deathCommits: string[] = [];
      processDeaths(s, now, "因外星戰鬥重傷不治", deathCommits);
      await saveState(ctx, s);
      await addCommit(ctx, `座艙武器射擊：${message}`);
      for (const m of deathCommits) await addCommit(ctx, m);
      ctx.invalidateQueries();
      return {
        ok: true,
        hit: tier !== "miss",
        message,
        weapon: weaponId,
        tier,
        damage,
        enemyHp: ev.enemyHp ?? 0,
        enemyMaxHp: ev.enemyMaxHp ?? 100,
        shotsLeft: ev.shotsLeft ?? 0,
        cooldownMs: weapon.cooldownMs,
        missiles: Math.floor(res(s, "missiles")),
        power: Math.floor(res(s, "power")),
        defeated,
      };
    },
  }),

  resetMission: defineAction({
    description: "重置任務回到未出發狀態（需二次確認）；歷史紀錄保留並記下重置。",
    request: z.object({ token: tokenField, confirm: z.literal(true) }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = freshState(Date.now());
      await saveState(ctx, s);
      await addCommit(ctx, "重置任務：回到台北發射前（新任務線開始）");
      ctx.invalidateQueries();
      return { ok: true, message: "任務已重置，回到台北發射前。" };
    },
  }),

  refreshDaily: defineAction({
    description: "每日推進檢查：依真實時間推進航行、物資與事件，不重置任何進度。",
    request: z.object({}),
    response: z.object({ ok: z.boolean(), phase: z.string(), summary: z.string().nullable() }),
    async handler(ctx) {
      const s = await tick(ctx);
      ctx.invalidateQueries();
      return { ok: true, phase: s.phase, summary: s.lastSummary };
    },
  }),
} satisfies ActionsModule;
