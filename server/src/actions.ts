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
  { id: "chem", name: "化學火箭引擎", speedKmS: 11, initial: true, fuelLabel: "汽油／煤油或甲烷瓦斯＋液氧", cruisePerDay: 2.5, desc: "可靠的傳統推進，台北發射台的標準配備。燒汽油／煤油或甲烷瓦斯，配液氧助燃；廢棄物可產甲烷、水電解可產液氧。" },
  { id: "sail", name: "太陽光帆", speedKmS: 24, initial: true, fuelLabel: "陽光＋電力（姿態推進）", cruisePerDay: 0.4, desc: "不燒推進劑，靠陽光推著走，機動只耗少量電力；離太陽越遠太陽能越弱。" },
  { id: "ion", name: "離子引擎", speedKmS: 32, initial: true, fuelLabel: "氙／氬推進劑＋電力（太陽能）", cruisePerDay: 0.6, desc: "推力小但極省推進劑：吃氙／氬加電力，長途巡航的好選擇。氙不足時可用電力電漿模式代替（耗電加倍）。" },
  { id: "nuclear", name: "核熱引擎", speedKmS: 55, initial: true, fuelLabel: "液氫（反應爐加熱）＋少量電力", cruisePerDay: 1.2, desc: "反應爐加熱液氫噴出，初始引擎中最快，也最重；液氫可由水電解或甲烷重組取得，水也可當備用推進劑。" },
  { id: "fusion", name: "核融合引擎", speedKmS: 0.05 * C_KM_S, initial: false, fuelLabel: "氦-3／氘＋電力", cruisePerDay: 0.4, desc: "以月球氦-3 為燃料，0.05 倍光速；每單位航行只燒極少量氦-3。" },
  { id: "antimatter", name: "反物質引擎", speedKmS: 0.7 * C_KM_S, initial: false, fuelLabel: "反物質＋電力", cruisePerDay: 0.3, desc: "反物質湮滅推進，0.7 倍光速；船員時間會明顯變慢（相對論時間膨脹）。" },
  { id: "warp", name: "曲速引擎（科幻）", speedKmS: 10 * C_KM_S, initial: false, fuelLabel: "奇異物質＋電力", cruisePerDay: 0.5, desc: "以奇異物質扭曲時空，等效 10 倍光速。此為科幻設定，現實物理不允許。" },
] as const;

// v10 fuel kinds. Inventory is split by kind: resources hold the bulk
// fuels/feedstocks, elements hold the exotic ones (he3/antimatter/exotic/
// hydrogen/ice already lived there). Only the current engine's compatible
// kinds burn; the rest stockpile for refining or a future engine/ship.
export const FUEL_KINDS = [
  { id: "kerosene", name: "汽油／煤油", icon: "⛽", store: "resources", desc: "化學引擎燃料，由原油類原料精煉。" },
  { id: "methane", name: "甲烷／瓦斯", icon: "🔥", store: "resources", desc: "化學引擎燃料，船員與飛船有機廢棄物厭氧分解可產。" },
  { id: "lox", name: "液氧", icon: "🧊", store: "resources", desc: "化學引擎助燃劑，水電解可產；氧氣存量也可應急代替。" },
  { id: "xenon", name: "氙／氬推進劑", icon: "💨", store: "resources", desc: "離子引擎推進劑，小行星與補給可取得；不足時電力電漿模式代替。" },
  { id: "hydrogen", name: "液氫", icon: "🎈", store: "elements", desc: "核熱引擎推進劑，水電解或甲烷重組可產，氣態行星富含。" },
  { id: "he3", name: "氦-3", icon: "☀️", store: "elements", desc: "核融合引擎燃料，月壤與探險可取得。" },
  { id: "antimatter", name: "反物質", icon: "✨", store: "elements", desc: "反物質引擎燃料，極稀有。" },
  { id: "exotic", name: "奇異物質", icon: "🌀", store: "elements", desc: "曲速引擎燃料，黑洞周邊與水晶天體可採集。" },
  { id: "power", name: "電力", icon: "🔋", store: "resources", desc: "太陽能板充電，離子／光帆／武器／精煉都要用；離太陽越遠產量越低。" },
  { id: "waste", name: "有機廢棄物", icon: "♻️", store: "resources", desc: "船員生活與飛船運作每天產生，可分解成甲烷瓦斯。" },
  { id: "crude", name: "原油類原料", icon: "🛢️", store: "resources", desc: "碳氫化合物原料，探險碳質小行星可取得，可精煉成汽油／煤油與甲烷。" },
  { id: "ice", name: "水冰", icon: "❄️", store: "elements", desc: "融化成水，或電解成液氫＋液氧。" },
] as const;
const fuelKindOf = (id: string) => FUEL_KINDS.find((k) => k.id === id);

// Refining recipes: inputs/outputs are per batch. Conversion improves
// with 高效回收系統 (waste) and 燃料精煉廠 (all, +40% output, half time).
export const REFINE_RECIPES = [
  { id: "wasteToMethane", name: "廢棄物分解產甲烷", icon: "♻️", hours: 6, inputs: { waste: 10 }, outputs: { methane: 3.2 }, desc: "船員與飛船有機廢棄物厭氧分解成甲烷瓦斯（化學引擎燃料）。研發高效回收系統產量提升至 5。" },
  { id: "electrolysis", name: "水電解產氫氧", icon: "⚡", hours: 8, inputs: { water: 20, power: 10 }, outputs: { hydrogen: 6, lox: 8 }, desc: "太陽能電力把水電解成液氫（核熱引擎）＋液氧（化學引擎助燃劑）。" },
  { id: "iceMelt", name: "水冰融化電解", icon: "❄️", hours: 8, inputs: { ice: 1, power: 8 }, outputs: { water: 25, hydrogen: 4, lox: 5 }, desc: "探險取得的水冰融化補水，再電解一部分成液氫與液氧。" },
  { id: "crudeRefine", name: "原油精煉汽油", icon: "🛢️", hours: 10, inputs: { crude: 10, power: 6 }, outputs: { kerosene: 7, methane: 2 }, desc: "碳氫原料分餾成汽油／煤油與甲烷瓦斯（化學引擎燃料）。" },
  { id: "methaneReform", name: "甲烷重組產液氫", icon: "🎈", hours: 8, inputs: { methane: 10, water: 10 }, outputs: { hydrogen: 8 }, desc: "甲烷瓦斯蒸氣重組為液氫，供核熱引擎使用。" },
  { id: "gasSeparate", name: "氣體分離產氙", icon: "💨", hours: 12, inputs: { methane: 6, power: 14 }, outputs: { xenon: 4 }, desc: "從船上氣體與回收氣流中分離氙／氬，補充離子引擎推進劑（耗電較高）。" },
] as const;

export const ITEMS = [
  { id: "food", name: "太空食物包", unit: "箱", weightKg: 18, maxQty: 40, resource: "food", amount: 30, desc: "每箱約 30 公斤可食份量。" },
  { id: "water", name: "飲用水", unit: "桶", weightKg: 25, maxQty: 40, resource: "water", amount: 50, desc: "每桶 50 公升，回收系統會讓它更耐用。" },
  { id: "oxygen", name: "氧氣瓶", unit: "瓶", weightKg: 14, maxQty: 40, resource: "oxygen", amount: 20, desc: "每瓶 20 公斤氧氣。" },
  { id: "fuel", name: "引擎燃料組", unit: "槽", weightKg: 60, maxQty: 20, resource: "fuel", amount: 100, desc: "依所選引擎配給相容燃料（化學：煤油／甲烷＋液氧；離子：氙＋電力；核熱：液氫）。繞行、逃離、偏航與探險降落都要燒。" },
  { id: "medicine", name: "醫療包", unit: "組", weightKg: 6, maxQty: 20, resource: "medicine", amount: 5, desc: "治療傷病，維持船員健康。" },
  { id: "parts", name: "備用零件", unit: "箱", weightKg: 22, maxQty: 20, resource: "parts", amount: 10, desc: "維修與研發的基礎材料。" },
  { id: "solar", name: "太陽能板", unit: "組", weightKg: 30, maxQty: 10, resource: "power", amount: 60, desc: "每組每天依距太陽距離充電，離子引擎、採礦、武器與精煉都要用電。" },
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

// Random planet styles for newly generated / not-yet-explored bodies. The
// style is rolled server-side at encounter/scan time but only revealed to
// the player after landing, docking, or scanning; before that the map
// shows a silhouette with a question mark and no surface detail.
export const PLANET_STYLES = [
  { id: "ocean", name: "海洋星球", color: "#1f7fe0", accent: "#7ee8d8", resource: "水冰", ring: "無環", desc: "整顆星球幾乎全是大海，只有零星島嶼露出水面。" },
  { id: "ice", name: "冰封星球", color: "#bfe9f7", accent: "#5aa7c9", resource: "水冰", ring: "無環", desc: "表面被厚冰與雪原覆蓋，冰縫下藏著液態水。" },
  { id: "desert", name: "沙漠星球", color: "#e0a24d", accent: "#a85f22", resource: "鐵礦", ring: "無環", desc: "一望無際的沙丘與乾涸峽谷，風暴時常捲起沙牆。" },
  { id: "rainbow", name: "七彩礦物星球", color: "#c86be8", accent: "#ffd23c", resource: "稀有金屬", ring: "無環", desc: "地表礦脈呈現七彩色帶，陽光下像整顆星球在發光。" },
  { id: "lava", name: "熔岩星球", color: "#5a2a1e", accent: "#ff6a2c", resource: "稀有金屬", ring: "無環", desc: "黑色玄武岩被熔岩河切開，火山不時噴發。" },
  { id: "forest", name: "森林星球", color: "#2f9e57", accent: "#b7e26b", resource: "種子與食物", ring: "無環", desc: "整顆星球被巨型森林覆蓋，樹冠層像綠色海洋。" },
  { id: "gas", name: "氣態巨行星", color: "#d9a06b", accent: "#8e5aa8", resource: "氫燃料", ring: "明顯光環", desc: "條紋雲帶與光環環繞，沒有固體表面可降落。" },
  { id: "crystal", name: "水晶星球", color: "#8a7dff", accent: "#c9f2ff", resource: "奇異物質", ring: "無環", desc: "水晶柱從地表拔地而起，折射出夢幻光芒。" },
  { id: "toxic", name: "毒霧星球", color: "#7fae3f", accent: "#b46be8", resource: "反物質微粒", ring: "無環", desc: "黃綠色毒霧與紫色雲層翻騰，降落需要防護。" },
  { id: "rocky", name: "岩石星球", color: "#9a8d7d", accent: "#5f554a", resource: "鐵礦", ring: "無環", desc: "隕石坑與岩層交錯的荒涼岩石世界。" },
  { id: "blackhole", name: "黑洞", color: "#05050a", accent: "#ff8a3c", resource: "奇異物質", ring: "吸積盤", desc: "光也逃不出去的黑洞，周圍是高溫吸積盤與被扭曲的星光。" },
] as const;
const styleOf = (id: string | null | undefined) =>
  PLANET_STYLES.find((s) => s.id === id) ?? PLANET_STYLES[9];
/** Infer a style from legacy free-text planet types (望舒星 etc.). */
function styleFromText(text: string): string {
  if (/冰|雪|凍/.test(text)) return "ice";
  if (/海洋|大海/.test(text)) return "ocean";
  if (/沙漠|乾/.test(text)) return "desert";
  if (/七彩|彩虹|礦物/.test(text)) return "rainbow";
  if (/熔岩|火山/.test(text)) return "lava";
  if (/森林|叢林|綠/.test(text)) return "forest";
  if (/氣態|巨行星/.test(text)) return "gas";
  if (/水晶|晶體/.test(text)) return "crystal";
  if (/毒|霧/.test(text)) return "toxic";
  if (/黑洞/.test(text)) return "blackhole";
  return "rocky";
}
const DEST_STYLE: Record<string, string> = {
  earth: "ocean", moon: "rocky", mars: "desert", belt: "rocky",
  jupiter: "gas", saturn: "gas", kuiper: "ice", oort: "ice",
  proxima: "lava", galactic: "blackhole",
};

export const TECHS = [
  { id: "shield", name: "能量防護罩", desc: "抵擋太空風暴與外星人反擊，座艙戰鬥時反擊傷害大幅減少。", cost: { rareMetal: 2, parts: 20 } },
  { id: "armor", name: "強化船體裝甲", desc: "以裝甲板與鐵礦加固船體。", cost: { armorplate: 3, iron: 4 } },
  { id: "laser", name: "雷射武器", desc: "座艙武器：連發低傷、每發耗電力 5，迎戰時不再只靠飛彈。", cost: { laserparts: 2, rareMetal: 1 } },
  { id: "missileSys", name: "飛彈發射系統", desc: "座艙武器升級：飛彈命中半徑與傷害提升，精準鎖定弱點。", cost: { parts: 15, iron: 3 } },
  { id: "greenhouse", name: "太空溫室", desc: "種植成長加速 1.5 倍、收成 +25%，食物消耗減半、士氣提升。", cost: { seeds: 2, parts: 10 } },
  { id: "recycler", name: "高效回收系統", desc: "水與氧氣消耗減半，廢棄物分解產甲烷的產量大幅提升。", cost: { parts: 20 } },
  { id: "fuelRefinery", name: "燃料精煉廠", desc: "所有精煉轉換產量 +40%、所需時間減半（廢棄物→甲烷、原油→汽油、水→氫氧等）。", cost: { parts: 15, rareMetal: 1 } },
  { id: "solarArray", name: "高效太陽能陣列", desc: "太陽能充電產量 ×1.8，離太陽遠時也更能撐住離子引擎與精煉用電。", cost: { parts: 12, laserparts: 1 } },
  { id: "fusionEngine", name: "核融合引擎", desc: "以氦-3 驅動，0.05 倍光速。", cost: { he3: 5, rareMetal: 2 } },
  { id: "antimatterEngine", name: "反物質引擎", desc: "0.7 倍光速，船員時間膨脹效應明顯。", cost: { antimatter: 3, rareMetal: 3 } },
  { id: "warpEngine", name: "曲速引擎（科幻）", desc: "等效 10 倍光速，邁向銀河深處。", cost: { exotic: 2, antimatter: 2 } },
] as const;

export const ROLES = ["指揮官", "駕駛員", "工程師", "醫生", "科學家", "植物學家", "通訊官", "礦工"] as const;

// v11 star crew: every crew member is a Hollywood-star-style persona with
// age, personality, catchphrase/habit and professional skills. Icons are
// self-drawn Minecraft-like pixel avatars (hair/outfit/accessory colours
// below) — never real photos, film stills or official artwork. The original
// crew nickname is preserved as originalName; role/health/morale are never
// reset by the migration. Skill XP is server-owned and capped; levels are
// derived (50 XP per level, Lv10 max) and team bonuses use the best alive
// crew member for each skill, with hard caps in crewEffects().
export const CREW_SKILLS = [
  { id: "leadership", name: "指揮協調", icon: "🧭", effect: "全船心情目標提升" },
  { id: "navigation", name: "導航駕駛", icon: "🚀", effect: "航速提升、巡航與偏航燃料消耗降低、寶物取得範圍變寬" },
  { id: "repair", name: "維修工程", icon: "🔧", effect: "維修船體更省零件、修復量更高" },
  { id: "medical", name: "醫療照護", icon: "🩺", effect: "船員健康恢復更快，物資耗盡時傷害降低" },
  { id: "research", name: "科學研究", icon: "🔬", effect: "研發材料成本降低" },
  { id: "botany", name: "種植園藝", icon: "🌿", effect: "溫室植物成長與收成提升" },
  { id: "weapons", name: "武器瞄準", icon: "🎯", effect: "座艙武器傷害與命中半徑提升、冷卻縮短" },
  { id: "refining", name: "燃料精煉", icon: "🧪", effect: "精煉產量提升、所需時間縮短" },
  { id: "mining", name: "採礦探險", icon: "⛏️", effect: "採礦與探險物資獎勵提升" },
  { id: "communication", name: "通訊情報", icon: "📡", effect: "AI 掃描耗電與數迴看答案成本降低" },
  { id: "performance", name: "表演歌唱", icon: "🎤", effect: "歌唱、舞蹈與演技提升全船心情，長途航行不無聊" },
] as const;
export type CrewSkillId = (typeof CREW_SKILLS)[number]["id"];
export type CrewSkill = { id: string; xp: number };
export type CrewAvatar = {
  skin: string; hair: string; hairStyle: string;
  outfit: string; accent: string; accessory: string;
};
export type StarCrewProfile = {
  id: string; starName: string; shortName: string; preferredRole: string;
  age: number; personality: string[]; catchphrase: string; habit: string;
  earthActorNote: string; avatar: CrewAvatar;
  skills: { id: CrewSkillId; xp: number }[];
};
export const STAR_CREW_POOL: StarCrewProfile[] = [
  {
    id: "rdj", starName: "小勞勃·道尼", shortName: "道尼", preferredRole: "指揮官", age: 45,
    personality: ["機智幽默", "愛即興發揮", "關鍵時刻很可靠"],
    catchphrase: "先別慌，我已經有三個備案了。",
    habit: "思考時會用手指在控制台上敲節奏，順便把計畫講得像電影預告。",
    earthActorNote: "地球上的演員身分讓他自嘲：以前演天才工程師，現在真的要負責整艘船，片酬改成太空食物。",
    avatar: { skin: "#e8b48c", hair: "#2b2118", hairStyle: "swept", outfit: "#a61e1e", accent: "#f2c94c", accessory: "goatee" },
    skills: [{ id: "leadership", xp: 300 }, { id: "research", xp: 200 }],
  },
  {
    id: "brie", starName: "布麗·拉爾森", shortName: "布麗", preferredRole: "駕駛員", age: 36,
    personality: ["冷靜果斷", "好勝心強", "冷笑話高手"],
    catchphrase: "航線交給我，星星別擋路。",
    habit: "起飛或偏航前會輕拍儀表板，像在跟飛船打招呼。",
    earthActorNote: "她常笑說地球上演過飛天英雄，現在開真火箭反而要先看燃料表，不能只靠特效。",
    avatar: { skin: "#f0c297", hair: "#d9b36a", hairStyle: "long", outfit: "#2456a6", accent: "#e03131", accessory: "star" },
    skills: [{ id: "navigation", xp: 350 }, { id: "weapons", xp: 200 }],
  },
  {
    id: "hemsworth", starName: "克里斯·漢斯沃", shortName: "漢斯沃", preferredRole: "工程師", age: 42,
    personality: ["豪爽熱情", "力氣驚人", "愛開玩笑"],
    catchphrase: "這顆螺絲不服？交給我。",
    habit: "邊維修邊哼歌，工具箱裡永遠多放一包蛋白點心。",
    earthActorNote: "地球演員梗：他說以前拿道具槌子，現在拿真扳手，雷聲改成引擎聲。",
    avatar: { skin: "#e8b48c", hair: "#c9a86a", hairStyle: "long", outfit: "#3a4560", accent: "#ffd23c", accessory: "beard" },
    skills: [{ id: "repair", xp: 350 }, { id: "refining", xp: 250 }],
  },
  {
    id: "jlaw", starName: "珍妮佛·勞倫斯", shortName: "勞倫斯", preferredRole: "醫生", age: 35,
    personality: ["直率坦白", "生存感敏銳", "嘴硬心軟"],
    catchphrase: "先止血，再吐槽。",
    habit: "醫療包旁掛著弓箭形髮夾，急救時手穩得像拉弓瞄準。",
    earthActorNote: "她自嘲地球上演三部曲弓箭手時要躲鏡頭，現在躲的是隕石，至少不用補妝。",
    avatar: { skin: "#f3c6a5", hair: "#8a5a2b", hairStyle: "braid", outfit: "#2f5d3a", accent: "#f2c94c", accessory: "bow" },
    skills: [{ id: "medical", xp: 300 }, { id: "weapons", xp: 250 }],
  },
  {
    id: "anya", starName: "安雅·泰勒-喬伊", shortName: "安雅", preferredRole: "科學家", age: 29,
    personality: ["專注敏銳", "好奇心旺盛", "下棋式思考"],
    catchphrase: "先看全局，再走下一步。",
    habit: "研究前會把資料排成棋盤格，連咖啡杯都要放在正確位置。",
    earthActorNote: "她笑說地球上演棋手時盯棋盤，現在盯星圖，對手換成整個宇宙。",
    avatar: { skin: "#f3c6a5", hair: "#e8dcc3", hairStyle: "long", outfit: "#5b3a8e", accent: "#8fd8e8", accessory: "earring" },
    skills: [{ id: "research", xp: 350 }, { id: "communication", xp: 200 }],
  },
  {
    id: "emma", starName: "艾瑪·史東", shortName: "艾瑪", preferredRole: "植物學家", age: 37,
    personality: ["溫暖機靈", "觀察細膩", "笑點很低"],
    catchphrase: "植物聽得懂好話，船員也是。",
    habit: "每天跟溫室植物打招呼，還幫長得最快的番茄取綽號。",
    earthActorNote: "地球演員身分讓她打趣：以前在片場等燈光，現在等植物燈，兩邊都要耐心。",
    avatar: { skin: "#f3c6a5", hair: "#a61e1e", hairStyle: "wavy", outfit: "#2f7d4f", accent: "#ffd23c", accessory: "leaf" },
    skills: [{ id: "botany", xp: 350 }, { id: "medical", xp: 150 }],
  },
  {
    id: "ryan", starName: "萊恩·雷諾斯", shortName: "萊恩", preferredRole: "通訊官", age: 49,
    personality: ["嘴快幽默", "反應靈敏", "很會緩和氣氛"],
    catchphrase: "訊號收到，笑話也收到。",
    habit: "接地球訊息前先清喉嚨，像主持人準備開場。",
    earthActorNote: "他自嘲地球上演英雄時話很多，現在當通訊官剛好，宇宙終於有理由讓他一直講。",
    avatar: { skin: "#e8b48c", hair: "#3a2a1a", hairStyle: "short", outfit: "#8e2f2f", accent: "#15151d", accessory: "headset" },
    skills: [{ id: "communication", xp: 350 }, { id: "leadership", xp: 200 }],
  },
  {
    id: "pedro", starName: "佩德羅·帕斯卡", shortName: "佩德羅", preferredRole: "礦工", age: 50,
    personality: ["沉穩可靠", "保護欲強", "冷幽默"],
    catchphrase: "礦脈在那裡，我們慢慢挖。",
    habit: "採礦前會檢查每個人的安全扣，像照顧一群大孩子。",
    earthActorNote: "他笑說地球上常演保護別人的角色，現在保護全船，頭盔換成太空頭盔。",
    avatar: { skin: "#c98a5e", hair: "#2b2118", hairStyle: "wavy", outfit: "#7a4a21", accent: "#cfd6e4", accessory: "beard" },
    skills: [{ id: "mining", xp: 350 }, { id: "repair", xp: 200 }],
  },
  {
    id: "zendaya", starName: "千黛亞", shortName: "千黛亞", preferredRole: "醫生", age: 29,
    personality: ["沉著細心", "品味獨到", "安慰人很有一套"],
    catchphrase: "深呼吸，我們一步一步來。",
    habit: "醫療艙永遠整理得像雜誌封面，連繃帶都排得整整齊齊。",
    earthActorNote: "她打趣地球上走紅毯要站穩，現在在無重力走路站穩更難，時尚先放一邊。",
    avatar: { skin: "#b97a4e", hair: "#3a2118", hairStyle: "curly", outfit: "#a61e4d", accent: "#ff8fb3", accessory: "earring" },
    skills: [{ id: "medical", xp: 250 }, { id: "botany", xp: 200 }],
  },
  {
    id: "florence", starName: "佛蘿倫絲·普伊", shortName: "佛蘿倫絲", preferredRole: "科學家", age: 30,
    personality: ["勇敢直接", "行動派", "笑聲很有感染力"],
    catchphrase: "先試了再說，數據會跟上。",
    habit: "實驗前會先活動肩膀，像準備上場比賽。",
    earthActorNote: "她自嘲地球上演過不少強悍角色，現在強悍用來搬實驗器材和開罐頭。",
    avatar: { skin: "#f0c297", hair: "#d9b36a", hairStyle: "bob", outfit: "#2456a6", accent: "#7ee8a2", accessory: "scarf" },
    skills: [{ id: "research", xp: 300 }, { id: "botany", xp: 250 }],
  },
  {
    id: "timothee", starName: "提摩西·夏勒梅", shortName: "提摩西", preferredRole: "通訊官", age: 30,
    personality: ["敏感浪漫", "專注力強", "偶爾放空看星星"],
    catchphrase: "宇宙這麼大，訊號總會找到我們。",
    habit: "值通訊班時會在筆記本邊畫星圖和歌詞。",
    earthActorNote: "他笑說地球上演過沙漠王子，現在看的是星塵沙漠，駱駝換成火箭。",
    avatar: { skin: "#f3c6a5", hair: "#4a2f1d", hairStyle: "curly", outfit: "#8a5a30", accent: "#8fd8e8", accessory: "scarf" },
    skills: [{ id: "communication", xp: 300 }, { id: "navigation", xp: 200 }],
  },
  {
    id: "tom", starName: "湯姆·霍蘭德", shortName: "湯姆", preferredRole: "工程師", age: 29,
    personality: ["活潑好動", "學習很快", "偶爾太興奮"],
    catchphrase: "我可以爬上去修，真的可以！",
    habit: "維修時喜歡倒掛檢查管線，被大家提醒先扣安全繩。",
    earthActorNote: "他自嘲地球上演鄰家英雄，現在是船上鄰居，借工具還會順便修好。",
    avatar: { skin: "#f0c297", hair: "#5a3a22", hairStyle: "short", outfit: "#c22f2f", accent: "#2456a6", accessory: "cap" },
    skills: [{ id: "weapons", xp: 300 }, { id: "repair", xp: 250 }],
  },
  {
    id: "scarlett", starName: "史嘉蕾·喬韓森", shortName: "史嘉蕾", preferredRole: "通訊官", age: 41,
    personality: ["冷靜敏銳", "觀察力強", "話不多但精準"],
    catchphrase: "先聽完，再判斷。",
    habit: "分析訊號時會把音量調到剛好，連雜訊都不放過。",
    earthActorNote: "她打趣地球上演情報員要藏身分，現在藏的是探險答案，黑寡婦都說她專業。",
    avatar: { skin: "#f3c6a5", hair: "#a61e1e", hairStyle: "long", outfit: "#22242e", accent: "#ff5252", accessory: "headset" },
    skills: [{ id: "weapons", xp: 350 }, { id: "communication", xp: 250 }],
  },
  {
    id: "evans", starName: "克里斯·伊凡", shortName: "伊凡", preferredRole: "指揮官", age: 44,
    personality: ["正直溫暖", "重視團隊", "訓練狂"],
    catchphrase: "全員到齊，我們一起完成。",
    habit: "每天帶大家做伸展，口號喊得比鬧鐘還準時。",
    earthActorNote: "他笑說地球上拿盾牌保護人，現在拿值班表保護大家的睡眠。",
    avatar: { skin: "#f0c297", hair: "#8a6a3a", hairStyle: "short", outfit: "#2456a6", accent: "#e8eefc", accessory: "beard" },
    skills: [{ id: "leadership", xp: 350 }, { id: "medical", xp: 200 }],
  },
  {
    id: "gal", starName: "蓋兒·加朵", shortName: "蓋兒", preferredRole: "駕駛員", age: 40,
    personality: ["優雅堅定", "反應迅速", "很有耐心"],
    catchphrase: "穩住方向，星光會帶路。",
    habit: "駕駛前會把手套戴好，儀式感滿滿。",
    earthActorNote: "她自嘲地球上演女英雄飛天，現在真飛天還要填航行日誌。",
    avatar: { skin: "#e8b48c", hair: "#2b2118", hairStyle: "long", outfit: "#a61e1e", accent: "#f2c94c", accessory: "earring" },
    skills: [{ id: "navigation", xp: 300 }, { id: "weapons", xp: 300 }],
  },
  {
    id: "paul", starName: "保羅·麥斯卡", shortName: "保羅", preferredRole: "礦工", age: 29,
    personality: ["安靜專注", "體力很好", "偶爾文藝"],
    catchphrase: "石頭不說話，但會留下線索。",
    habit: "採礦休息時會寫短詩，內容多半是星星和馬鈴薯。",
    earthActorNote: "他打趣地球上演過羅馬戰士，現在跟小行星對峙，武器換成鑽頭。",
    avatar: { skin: "#f0c297", hair: "#4a2f1d", hairStyle: "curly", outfit: "#46536e", accent: "#e0a24d", accessory: "cap" },
    skills: [{ id: "mining", xp: 300 }, { id: "repair", xp: 250 }],
  },
  {
    id: "jenna", starName: "珍娜·奧特嘉", shortName: "珍娜", preferredRole: "科學家", age: 23,
    personality: ["冷面幽默", "好奇心強", "不怕奇怪問題"],
    catchphrase: "越奇怪的訊號，越值得研究。",
    habit: "研究筆記本封面全黑，裡面卻貼滿彩色標籤。",
    earthActorNote: "她笑說地球上演暗黑少女，現在研究黑洞，算是專業對口。",
    avatar: { skin: "#d9a06b", hair: "#15151d", hairStyle: "braid", outfit: "#22242e", accent: "#c86be8", accessory: "earring" },
    skills: [{ id: "research", xp: 300 }, { id: "communication", xp: 250 }],
  },
  {
    id: "austin", starName: "奧斯汀·巴特勒", shortName: "奧斯汀", preferredRole: "駕駛員", age: 34,
    personality: ["沉穩迷人", "專注投入", "聲音很有磁性"],
    catchphrase: "引擎聲對了，航線就對了。",
    habit: "聽引擎聲判斷狀態，像在聽老唱片。",
    earthActorNote: "他自嘲地球上演搖滾傳奇，現在在座艙唱給儀表板聽，觀眾只有星星。",
    avatar: { skin: "#f0c297", hair: "#8a6a3a", hairStyle: "swept", outfit: "#15151d", accent: "#ffd23c", accessory: "glasses" },
    skills: [{ id: "navigation", xp: 250 }, { id: "mining", xp: 250 }],
  },
  // ---- Taiwan / China / Korea / Japan / K-pop style stars (self-drawn
  // pixel icons only, no real photos). Singers/dancers carry the
  // performance skill, which really lifts crew morale.
  {
    id: "iu", starName: "IU 李知恩", shortName: "IU", preferredRole: "醫生", age: 32,
    personality: ["溫柔堅韌", "細心體貼", "歌聲療癒"],
    catchphrase: "先深呼吸，我唱一小段給你聽。",
    habit: "查房時會輕哼旋律，船員說比醫療艙的提示音還安心。",
    earthActorNote: "她自嘲地球上開演唱會要應援棒，現在船員拿醫療包當應援，節奏還挺整齊。",
    avatar: { skin: "#f3c6a5", hair: "#3a2118", hairStyle: "long", outfit: "#7a9e43", accent: "#ffd23c", accessory: "mic" },
    skills: [{ id: "medical", xp: 300 }, { id: "performance", xp: 350 }],
  },
  {
    id: "jisoo", starName: "金智秀 Jisoo", shortName: "智秀", preferredRole: "駕駛員", age: 30,
    personality: ["沉穩優雅", "幽默感獨特", "關鍵時刻很可靠"],
    catchphrase: "航線穩住，我們慢慢飛也沒關係。",
    habit: "駕駛前會對窗外星星眨眼，像在跟粉絲打招呼。",
    earthActorNote: "她笑說地球上舞台燈很亮，現在駕駛艙的星光更亮，還不用卸妝。",
    avatar: { skin: "#f3c6a5", hair: "#15151d", hairStyle: "long", outfit: "#22242e", accent: "#ff8fb3", accessory: "mic" },
    skills: [{ id: "navigation", xp: 300 }, { id: "performance", xp: 250 }],
  },
  {
    id: "rm", starName: "RM 金南俊", shortName: "RM", preferredRole: "指揮官", age: 31,
    personality: ["沉穩有智慧", "很會鼓勵人", "愛思考"],
    catchphrase: "我們一起把這段航程走完。",
    habit: "開會前會寫一句短詩貼在控制台，提醒大家為什麼出發。",
    earthActorNote: "他打趣地球上帶團體巡演，現在帶船員巡宇宙，行程表改成星圖。",
    avatar: { skin: "#e8b48c", hair: "#5a3a22", hairStyle: "swept", outfit: "#5b3a8e", accent: "#c3a6ff", accessory: "mic" },
    skills: [{ id: "leadership", xp: 350 }, { id: "communication", xp: 300 }],
  },
  {
    id: "jungkook", starName: "田柾國 Jungkook", shortName: "柾國", preferredRole: "工程師", age: 28,
    personality: ["體力驚人", "學什麼都快", "勝負欲強"],
    catchphrase: "這個我來修，順便練一下體能。",
    habit: "維修空檔會做伏地挺身，還拉大家一起數拍子。",
    earthActorNote: "他自嘲地球上舞台要跳整場，現在爬管線維修，體力剛好派上用場。",
    avatar: { skin: "#f0c297", hair: "#15151d", hairStyle: "wavy", outfit: "#15151d", accent: "#8fd8e8", accessory: "earring" },
    skills: [{ id: "performance", xp: 350 }, { id: "repair", xp: 200 }],
  },
  {
    id: "jimin", starName: "朴智旻 Jimin", shortName: "智旻", preferredRole: "醫生", age: 30,
    personality: ["溫柔細膩", "舞蹈柔軟有力", "很照顧人"],
    catchphrase: "身體放鬆，心情也會跟著放鬆。",
    habit: "帶船員做伸展時像在教舞，連大熊都跟著轉圈。",
    earthActorNote: "他笑說地球上跳舞要踩拍，現在在無重力跳舞，拍子全靠大家喊。",
    avatar: { skin: "#f3c6a5", hair: "#d9b36a", hairStyle: "swept", outfit: "#e8eefc", accent: "#ff8fb3", accessory: "earring" },
    skills: [{ id: "performance", xp: 350 }, { id: "medical", xp: 200 }],
  },
  {
    id: "v", starName: "金泰亨 V", shortName: "泰亨", preferredRole: "植物學家", age: 30,
    personality: ["浪漫隨性", "觀察獨特", "笑點奇妙"],
    catchphrase: "植物和星星，都值得慢慢看。",
    habit: "幫溫室植物拍照取景，說要做一本宇宙寫真集。",
    earthActorNote: "他打趣地球上拍雜誌封面，現在拍番茄，番茄表示很榮幸。",
    avatar: { skin: "#e8b48c", hair: "#3a6ea5", hairStyle: "wavy", outfit: "#2f5d3a", accent: "#ffd23c", accessory: "leaf" },
    skills: [{ id: "performance", xp: 300 }, { id: "botany", xp: 200 }],
  },
  {
    id: "lisa", starName: "Lisa 麗莎", shortName: "Lisa", preferredRole: "植物學家", age: 28,
    personality: ["活力四射", "舞蹈爆發力強", "笑容感染人"],
    catchphrase: "跟著節奏，植物也會長得開心。",
    habit: "澆水時會小跳一段，溫室瞬間變舞台。",
    earthActorNote: "她自嘲地球上跳舞要記走位，現在溫室走位更難，躲番茄藤。",
    avatar: { skin: "#e8b48c", hair: "#d9b36a", hairStyle: "bob", outfit: "#15151d", accent: "#ffd23c", accessory: "mic" },
    skills: [{ id: "performance", xp: 350 }, { id: "botany", xp: 200 }],
  },
  {
    id: "jennie", starName: "金珍妮 Jennie", shortName: "珍妮", preferredRole: "通訊官", age: 29,
    personality: ["氣場強", "反應快", "私下很可愛"],
    catchphrase: "訊號收到，氣勢也要收到。",
    habit: "接地球訊息前會整理頭髮，像準備上台。",
    earthActorNote: "她笑說地球上 rap 要押韻，現在通訊報告也要押韻，船員都等她即興。",
    avatar: { skin: "#f3c6a5", hair: "#2b2118", hairStyle: "long", outfit: "#a61e4d", accent: "#e8eefc", accessory: "mic" },
    skills: [{ id: "performance", xp: 300 }, { id: "communication", xp: 300 }],
  },
  {
    id: "rose", starName: "朴彩英 Rosé", shortName: "彩英", preferredRole: "科學家", age: 28,
    personality: ["溫暖真誠", "歌聲清亮", "好奇心強"],
    catchphrase: "先聽聽宇宙的聲音，再下結論。",
    habit: "研究時會彈空氣吉他，數據都變得有旋律。",
    earthActorNote: "她打趣地球上彈吉他唱歌，現在對著感測器唱，感測器表示訊號良好。",
    avatar: { skin: "#f3c6a5", hair: "#e8dcc3", hairStyle: "long", outfit: "#e8eefc", accent: "#ff8fb3", accessory: "mic" },
    skills: [{ id: "performance", xp: 300 }, { id: "research", xp: 250 }],
  },
  {
    id: "jay", starName: "周杰倫", shortName: "杰倫", preferredRole: "通訊官", age: 46,
    personality: ["創意爆棚", "冷幽默", "很有自己的節奏"],
    catchphrase: "哎呦，不錯喔，這訊號有節奏。",
    habit: "把地球訊息編成旋律，船員聽一次就記住重點。",
    earthActorNote: "他自嘲地球上唱中國風，現在唱宇宙風，歌詞全是星球名字。",
    avatar: { skin: "#e8b48c", hair: "#15151d", hairStyle: "short", outfit: "#22242e", accent: "#f2c94c", accessory: "cap" },
    skills: [{ id: "performance", xp: 350 }, { id: "communication", xp: 250 }],
  },
  {
    id: "jj", starName: "林俊傑", shortName: "俊傑", preferredRole: "科學家", age: 44,
    personality: ["專注認真", "嗓音清亮", "愛研究新事物"],
    catchphrase: "把問題拆開，就像拆一首歌的和弦。",
    habit: "研究筆記旁邊總有五線譜，靈感和數據一起來。",
    earthActorNote: "他笑說地球上唱行走的 CD，現在是行走的感測器，音準和數據都穩。",
    avatar: { skin: "#f0c297", hair: "#2b2118", hairStyle: "swept", outfit: "#2456a6", accent: "#8fd8e8", accessory: "mic" },
    skills: [{ id: "performance", xp: 300 }, { id: "research", xp: 250 }],
  },
  {
    id: "jolin", starName: "蔡依林", shortName: "依林", preferredRole: "植物學家", age: 45,
    personality: ["自律堅強", "舞台魅力強", "很照顧後輩"],
    catchphrase: "每天練一點，植物和人一起成長。",
    habit: "帶大家做體能訓練，溫室澆水也要有舞步。",
    earthActorNote: "她打趣地球上跳舞要記隊形，現在帶船員運動，隊形比舞台還難排。",
    avatar: { skin: "#f3c6a5", hair: "#3a2118", hairStyle: "long", outfit: "#a61e4d", accent: "#ffd23c", accessory: "mic" },
    skills: [{ id: "performance", xp: 350 }, { id: "botany", xp: 250 }],
  },
  {
    id: "ashin", starName: "阿信", shortName: "阿信", preferredRole: "通訊官", age: 50,
    personality: ["溫暖幽默", "很會寫故事", "凝聚力強"],
    catchphrase: "把今天寫成歌，明天繼續飛。",
    habit: "每天把任務日誌寫成歌詞，船員搶著看下一段。",
    earthActorNote: "他自嘲地球上唱倔強，現在在宇宙裡倔強航行，副歌交給引擎聲。",
    avatar: { skin: "#f0c297", hair: "#15151d", hairStyle: "wavy", outfit: "#2456a6", accent: "#e8eefc", accessory: "glasses" },
    skills: [{ id: "performance", xp: 300 }, { id: "leadership", xp: 250 }],
  },
  {
    id: "andy", starName: "劉德華", shortName: "德華", preferredRole: "指揮官", age: 64,
    personality: ["勤奮可靠", "親切有禮", "經驗豐富"],
    catchphrase: "慢慢來，把每一步做好。",
    habit: "每天最早到控制台，幫大家把值班表排好。",
    earthActorNote: "他笑說地球上演了幾十年戲，現在演真船長，台詞改成航行指令。",
    avatar: { skin: "#e8b48c", hair: "#3a3a44", hairStyle: "swept", outfit: "#3a4560", accent: "#f2c94c", accessory: "scarf" },
    skills: [{ id: "leadership", xp: 300 }, { id: "medical", xp: 200 }],
  },
  {
    id: "stephen", starName: "周星馳", shortName: "星爺", preferredRole: "通訊官", age: 63,
    personality: ["無厘頭幽默", "反應極快", "其實很認真"],
    catchphrase: "做人如果沒有夢想，跟鹹魚有什麼分別？先把訊號接好。",
    habit: "把嚴肅報告講成喜劇，船員笑完反而記得更清楚。",
    earthActorNote: "他自嘲地球上拍喜劇，現在宇宙是片場，隕石是臨時演員。",
    avatar: { skin: "#e8b48c", hair: "#3a3a44", hairStyle: "short", outfit: "#46536e", accent: "#ffd23c", accessory: "glasses" },
    skills: [{ id: "performance", xp: 300 }, { id: "leadership", xp: 250 }],
  },
  {
    id: "michelle", starName: "楊紫瓊", shortName: "紫瓊", preferredRole: "駕駛員", age: 63,
    personality: ["優雅堅韌", "身手矯健", "氣場沉穩"],
    catchphrase: "穩住，機會只給準備好的人。",
    habit: "駕駛前會做一套伸展，身手比年輕船員還俐落。",
    earthActorNote: "她笑說地球上演動作片不用替身，現在開火箭也不用，燃料表就是劇本。",
    avatar: { skin: "#e8b48c", hair: "#15151d", hairStyle: "bob", outfit: "#8e2f2f", accent: "#f2c94c", accessory: "earring" },
    skills: [{ id: "navigation", xp: 350 }, { id: "weapons", xp: 300 }],
  },
  {
    id: "jackie", starName: "成龍", shortName: "成龍", preferredRole: "工程師", age: 71,
    personality: ["拚命三郎", "幽默親切", "經驗老道"],
    catchphrase: "這個我來，梯子借我一下。",
    habit: "維修時身手靈活，總能找到最省力的角度。",
    earthActorNote: "他打趣地球上跳樓不用替身，現在爬管線也要安全繩，年紀大了要聽話。",
    avatar: { skin: "#d9a06b", hair: "#3a3a44", hairStyle: "short", outfit: "#7a4a21", accent: "#e03131", accessory: "cap" },
    skills: [{ id: "repair", xp: 350 }, { id: "weapons", xp: 250 }],
  },
  {
    id: "kimura", starName: "木村拓哉", shortName: "木村", preferredRole: "駕駛員", age: 53,
    personality: ["帥氣沉穩", "專注投入", "很有儀式感"],
    catchphrase: "航線交給我，帥氣地抵達。",
    habit: "駕駛前整理袖口，像準備拍一場重要戲。",
    earthActorNote: "他自嘲地球上演飛行員，現在真飛宇宙，制服換成太空服。",
    avatar: { skin: "#e8b48c", hair: "#2b2118", hairStyle: "long", outfit: "#2456a6", accent: "#e8eefc", accessory: "scarf" },
    skills: [{ id: "navigation", xp: 300 }, { id: "leadership", xp: 250 }],
  },
  {
    id: "yui", starName: "新垣結衣", shortName: "結衣", preferredRole: "醫生", age: 37,
    personality: ["溫柔清新", "細心體貼", "笑容療癒"],
    catchphrase: "沒關係，我們慢慢恢復。",
    habit: "醫療艙放著小盆栽，說綠色最能安慰人。",
    earthActorNote: "她笑說地球上演治癒系角色，現在真治癒船員，笑容就是處方。",
    avatar: { skin: "#f3c6a5", hair: "#4a2f1d", hairStyle: "long", outfit: "#7ee8a2", accent: "#e8eefc", accessory: "leaf" },
    skills: [{ id: "medical", xp: 300 }, { id: "botany", xp: 250 }],
  },
  {
    id: "satomi", starName: "石原里美", shortName: "里美", preferredRole: "科學家", age: 39,
    personality: ["明亮活潑", "表達清楚", "很有親和力"],
    catchphrase: "把複雜的數據，講成人話。",
    habit: "報告研究成果時像主持節目，船員都聽得懂。",
    earthActorNote: "她打趣地球上演女主角，現在研究星球，星球是男主角。",
    avatar: { skin: "#f3c6a5", hair: "#5a3a22", hairStyle: "wavy", outfit: "#ff8fb3", accent: "#e8eefc", accessory: "earring" },
    skills: [{ id: "research", xp: 300 }, { id: "communication", xp: 250 }],
  },
  {
    id: "masaki", starName: "菅田將暉", shortName: "菅田", preferredRole: "礦工", age: 32,
    personality: ["率性自由", "演技投入", "體力不錯"],
    catchphrase: "挖礦也要有自己的風格。",
    habit: "採礦時哼歌，節奏跟鑽頭聲意外合拍。",
    earthActorNote: "他自嘲地球上演各種角色，現在演礦工，道具是真鑽頭。",
    avatar: { skin: "#f0c297", hair: "#8a6a3a", hairStyle: "curly", outfit: "#46536e", accent: "#e0a24d", accessory: "cap" },
    skills: [{ id: "mining", xp: 300 }, { id: "performance", xp: 200 }],
  },
  {
    id: "kanna", starName: "橋本環奈", shortName: "環奈", preferredRole: "植物學家", age: 26,
    personality: ["元氣滿滿", "笑容燦爛", "很會帶氣氛"],
    catchphrase: "今天也要元氣滿滿地澆水！",
    habit: "跟植物說早安的聲音大到全船都醒了。",
    earthActorNote: "她笑說地球上被叫千年一遇，現在番茄說她是每天一遇。",
    avatar: { skin: "#f3c6a5", hair: "#4a2f1d", hairStyle: "bob", outfit: "#5fc94e", accent: "#ffd23c", accessory: "leaf" },
    skills: [{ id: "botany", xp: 300 }, { id: "performance", xp: 200 }],
  },
  {
    id: "eunwoo", starName: "車銀優", shortName: "銀優", preferredRole: "科學家", age: 28,
    personality: ["溫文有禮", "聰明專注", "笑容乾淨"],
    catchphrase: "數據和禮貌，都要準確。",
    habit: "研究前會把桌面整理得一塵不染，連星圖都對齊。",
    earthActorNote: "他打趣地球上演校園男神，現在研究宇宙，宇宙表示壓力很大。",
    avatar: { skin: "#f3c6a5", hair: "#15151d", hairStyle: "swept", outfit: "#8fd8e8", accent: "#e8eefc", accessory: "glasses" },
    skills: [{ id: "communication", xp: 300 }, { id: "research", xp: 250 }],
  },
  {
    id: "bogum", starName: "朴寶劍", shortName: "寶劍", preferredRole: "醫生", age: 32,
    personality: ["溫暖善良", "笑容治癒", "很會照顧人"],
    catchphrase: "有我在，慢慢來就好。",
    habit: "查房時帶熱茶，船員說心情先好了一半。",
    earthActorNote: "他自嘲地球上演暖男，現在暖全船，暖氣都可以省一點。",
    avatar: { skin: "#f3c6a5", hair: "#2b2118", hairStyle: "wavy", outfit: "#7ee8a2", accent: "#e8eefc", accessory: "scarf" },
    skills: [{ id: "medical", xp: 300 }, { id: "leadership", xp: 200 }],
  },
];
const starProfileOf = (id: string | undefined) => STAR_CREW_POOL.find((p) => p.id === id);
const skillDefOf = (id: string) => CREW_SKILLS.find((s) => s.id === id);
export const SKILL_XP_PER_LEVEL = 50;
export const SKILL_MAX_LEVEL = 10;
export const SKILL_MAX_XP = (SKILL_MAX_LEVEL - 1) * SKILL_XP_PER_LEVEL;
export const skillLevelFromXp = (xp: number) =>
  Math.min(SKILL_MAX_LEVEL, 1 + Math.floor(Math.max(0, xp) / SKILL_XP_PER_LEVEL));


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
    id: "ki", name: "氣功波", requiresTech: "laser", ammoResource: "power",
    ammoCost: 18, cooldownMs: 1800, radius: 0.17, bodyRadius: 0.36,
    damageWeak: 55, damageCritical: 85, damageGraze: 18,
    desc: "蓄力粗大光束：冷卻 1.8 秒、每發耗電力 18，需先研發雷射武器；光束最粗、命中半徑寬。",
  },
  {
    id: "missile", name: "飛彈", requiresTech: "", ammoResource: "missiles",
    ammoCost: 1, cooldownMs: 2500, radius: 0.19, bodyRadius: 0.34,
    damageWeak: 65, damageCritical: 100, damageGraze: 30,
    desc: "高傷範圍：冷卻 2.5 秒、每發耗飛彈 1 枚（數量有限）；研發飛彈發射系統後命中半徑與傷害提升。",
  },
] as const;
// Cockpit beam color palette. Color is assigned dynamically client-side
// per selected weapon + weapon-research stage (laser blue->purple->gold,
// missile red->gold->purple, ki gold->red->blue, all ending rainbow);
// there is no player color picker. state.beamColor is a legacy saved
// field kept for save compatibility and ignored. Rainbow cycles hues.
export const BEAM_COLORS = [
  { id: "blue", name: "藍色氣功", core: "#bfe9ff", mid: "#2f9dff", edge: "#1450c8" },
  { id: "red", name: "紅色烈焰", core: "#ffe1d6", mid: "#ff4d3c", edge: "#a80f1e" },
  { id: "gold", name: "金色超級", core: "#fff6bf", mid: "#ffd23c", edge: "#e07b00" },
  { id: "purple", name: "紫色魔貫", core: "#f3d9ff", mid: "#a64dff", edge: "#5b1ea8" },
  { id: "green", name: "綠色翡翠", core: "#dcffd9", mid: "#35e065", edge: "#0d7a3c" },
  { id: "rainbow", name: "七彩虹光", core: "#ffffff", mid: "#ff6be8", edge: "#2f9dff" },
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
  // v11 star persona. Optional in the stored type so pre-v11 saves load;
  // ensureCrewProfiles() fills every field without touching role/health.
  originalName?: string; starId?: string; starName?: string; shortName?: string;
  age?: number; personality?: string[]; catchphrase?: string; habit?: string;
  earthActorNote?: string; avatar?: CrewAvatar; skills?: CrewSkill[];
  profileModel?: string; profileUpdatedAt?: number | null;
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
type Planet = {
  id: string; name: string; type: string; desc: string; resource: string; color: string;
  // v9: random style revealed after exploration/scan.
  style?: string; accent?: string; diameterKm?: number; ring?: string;
  exploredAt?: number | null; source?: string;
};
// v9 explored-bodies list: the only bodies whose details (surface, size,
// resource, record) are shown. Everything else stays a silhouette on the
// integrated map until arrived at, landed on, or scanned.
type ExploredBody = {
  id: string; name: string;
  kind: "destination" | "planet" | "asteroid" | "discovered" | "blackhole";
  style: string; type: string; desc: string; resource: string;
  color: string; accent: string; diameterKm: number; ring: string;
  source: string; exploredAt: number | null; note: string;
};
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
  // v9 encounter body: a random-style planet (style hidden until docking)
  // or a black hole passing by (name/style shown as the warning).
  bodyName?: string; bodyStyle?: string; bodyColor?: string; bodyAccent?: string;
  bodyDiameterKm?: number; bodyResource?: string; bodyDesc?: string;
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

// v10 nearby-scan candidate: an asteroid / small planet the AI scan found
// near the current position/heading. Choosing one turns it into the same
// exploration task the random encounters used to create directly — one
// system, not two. bodyStyle etc. stay server-side until landing.
type NearbyCandidate = {
  id: string;
  sourceKind: "asteroid" | "planet";
  sourceName: string;
  distanceKm: number;
  bearing: string; // 左前方 / 右前方 / 航線旁 …
  typeHint: string; // 疑似冰質小行星 …
  estResource: string; // 預估資源（水冰、碳氫原料…）
  difficulty: string; // 簡單 / 普通 / 困難
  fuelCost: number; // engine-fuel units to deviate + land
  detectedAt: number;
  expiresAt: number;
  bodyStyle?: string; bodyColor?: string; bodyAccent?: string;
  bodyDiameterKm?: number; bodyResource?: string; bodyDesc?: string;
  heroOffer: HeroOffer | null;
};
// v10 fuel system bookkeeping. Bulk fuel kinds live in resources/elements;
// this holds panels, the refining job, scan timing and migration flags.
type FuelSystem = {
  migrated: boolean;
  justMigrated: boolean;
  solarPanels: number;
  refining: {
    recipeId: string; batches: number;
    outputs: Record<string, number>;
    startedAtCrewSec: number; readyAtCrewSec: number;
  } | null;
  lastNearbyScanAt: number;
  lowFuelWarned: boolean;
  totalBurned: number;
  totalRefined: number;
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
  // v9: explored list + one-time backfill from the mission record.
  exploredBodies: ExploredBody[];
  exploredBackfilled: boolean;
  flightPath: FlightPathPoint[];
  treasures: TreasurePoint[];
  shipLateral: number; // -1..1 offset from planned route (joystick)
  deviationCount: number;
  treasureCollectedCount: number;
  nextTreasureAt: number;
  beamColor: string; // legacy: ignored, beam color is dynamic per weapon/research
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
  // v10: nearby-scan candidates + engine-specific fuel system.
  nearbyCandidates: NearbyCandidate[];
  fuelSystem: FuelSystem;
  // v11: star-crew skill lessons (crew game-time cadence).
  crewProfileVersion: number;
  lastSkillLessonCrewSec: number;
  skillLessonCount: number;
};

// v9 flight path + treasures + joystick deviation. A path point is tied to
// a leg (from->to anchors on the map) at a fraction along it, with a
// lateral offset (-1 left .. 1 right of the planned route), so the same
// history renders on every map layer. segment = how the ship travelled
// INTO this point: planned (original route), actual (flown), deviation.
type FlightPathPoint = {
  id: string; at: number | null;
  kind: "depart" | "waypoint" | "deviation" | "treasure" | "event" | "arrival" | "rescue" | "hero" | "blackhole" | "exploration";
  label: string; detail: string;
  legFrom: string; legTo: string; frac: number; lateral: number;
  segment: "planned" | "actual" | "deviation";
};
type TreasurePoint = {
  id: string; name: string;
  kind: "supply" | "rare" | "element" | "hero";
  icon: string; label: string;
  legFrom: string; legTo: string; frac: number; lateral: number;
  status: "available" | "collected" | "missed";
  spawnedAt: number; resolvedAt: number | null;
  rewardText: string;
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
  // v11: optional skill-teaching metadata. When an external llama/Ollama
  // dialogue batch includes it, the server validates and awards the XP
  // once (batch-id dedupe), so teaching in dialogue really levels skills.
  skillLesson?: {
    teacherName: string; studentName: string; skillId: string;
    xp: number; xpAwarded: number; studentLevel: number;
  };
};
// Storage caps: dialogue is flavor/review material, not mission-critical,
// so the oldest entries and batch ids roll off instead of growing forever.
const CREW_OS_MAX_ENTRIES = 600;
const CREW_OS_MAX_BATCH_IDS = 300;
const CREW_OS_RECENT = 20;

// Bump when the state shape grows. loadState merges stored JSON over
// freshState defaults, so missing fields from older saves get defaults,
// unknown fields are preserved untouched, and no save ever needs a reset.
const STATE_VERSION = 11;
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
    exploredBodies: [],
    exploredBackfilled: false,
    flightPath: [],
    treasures: [],
    shipLateral: 0,
    deviationCount: 0,
    treasureCollectedCount: 0,
    nextTreasureAt: 0,
    beamColor: "blue",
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
    nearbyCandidates: [],
    fuelSystem: {
      migrated: false, justMigrated: false, solarPanels: 0, refining: null,
      lastNearbyScanAt: 0, lowFuelWarned: false, totalBurned: 0, totalRefined: 0,
    },
    crewProfileVersion: 1,
    lastSkillLessonCrewSec: 0,
    skillLessonCount: 0,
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


// ------------------------------------------------------- v11 star crew
// Existing crew keep their role/health/morale; the original nickname
// (阿哲、小芸、大熊、米亞、小晴…) stays the PRIMARY name everywhere —
// roster, lounge, cockpit, crew OS and new mission-log entries — so the
// log reads consistently with the pre-star era, and the star's real name
// sits beside it as a subtitle (阿哲 · 小勞勃·道尼). The migration only
// adds a star persona + skills. Known current nicknames map
// to the requested personas (Jennifer Lawrence the archer-survivor doctor,
// Avengers-style leads, newer film stars for later joiners); everyone else
// takes the next unused star whose preferred role matches.
const KNOWN_CREW_STARS: Record<string, string> = {
  "阿哲": "rdj", "小芸": "jisoo", "大熊": "hemsworth",
  "米亞": "jlaw", "小晴": "iu",
};
function normalizeSkills(raw: unknown, fallback: { id: string; xp: number }[]): CrewSkill[] {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const out: CrewSkill[] = [];
  for (const item of list) {
    const id = typeof item?.id === "string" ? item.id : "";
    if (!skillDefOf(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, xp: clamp(Math.round(Number(item?.xp) || 0), 0, SKILL_MAX_XP) });
    if (out.length >= 4) break;
  }
  return out.length >= 2 ? out : fallback.map((x) => ({ id: x.id, xp: x.xp }));
}
function applyStarProfile(crew: Crew, profile: StarCrewProfile): void {
  const original = crew.originalName?.trim() || (crew.name !== profile.starName ? crew.name : profile.shortName);
  crew.originalName = original;
  crew.starId = profile.id;
  crew.starName = profile.starName;
  crew.shortName = profile.shortName;
  // Primary name = original nickname (log-consistent); starName is the
  // subtitle shown beside it. Old log entries are never rewritten.
  crew.name = original;
  crew.age = clamp(Math.round(crew.age ?? profile.age), 18, 80);
  crew.personality = Array.isArray(crew.personality) && crew.personality.length >= 2
    ? crew.personality.slice(0, 3) : [...profile.personality];
  crew.catchphrase = crew.catchphrase?.trim() || profile.catchphrase;
  crew.habit = crew.habit?.trim() || profile.habit;
  crew.earthActorNote = crew.earthActorNote?.trim() || profile.earthActorNote;
  crew.avatar = crew.avatar && typeof crew.avatar.outfit === "string"
    ? crew.avatar : { ...profile.avatar };
  crew.skills = normalizeSkills(crew.skills, profile.skills);
  crew.profileModel = crew.profileModel?.trim() || "明星船員檔案・待 llama 更新";
  crew.profileUpdatedAt = crew.profileUpdatedAt ?? null;
}
function ensureCrewProfiles(s: State): void {
  const used = new Set<string>();
  for (const crew of s.crew) {
    let profile = starProfileOf(crew.starId);
    if (!profile || used.has(profile.id)) {
      const knownId = KNOWN_CREW_STARS[crew.originalName ?? crew.name];
      profile =
        (knownId && !used.has(knownId) ? starProfileOf(knownId) : undefined) ??
        STAR_CREW_POOL.find((x) => x.preferredRole === crew.role && !used.has(x.id)) ??
        STAR_CREW_POOL.find((x) => !used.has(x.id)) ??
        STAR_CREW_POOL[0]!;
    }
    used.add(profile.id);
    applyStarProfile(crew, profile);
  }
  s.crewProfileVersion = Math.max(1, s.crewProfileVersion ?? 1);
  if (typeof s.lastSkillLessonCrewSec !== "number") {
    // First read after the update: one lesson is due soon so the crew's
    // teaching dialogue + XP gain is visible without waiting a game day.
    s.lastSkillLessonCrewSec = Math.max(0, s.crewGameSec - 86400);
  }
  if (typeof s.skillLessonCount !== "number") s.skillLessonCount = 0;
}
function makeStarCrew(
  s: State, originalName: string, role: string,
  opts?: { random?: boolean; health?: number; morale?: number },
): Crew {
  const used = new Set(s.crew.map((c) => c.starId).filter(Boolean));
  const unused = STAR_CREW_POOL.filter((x) => !used.has(x.id));
  const roleMatches = unused.filter((x) => x.preferredRole === role);
  const pool = roleMatches.length > 0 ? roleMatches : unused;
  const profile = pool.length > 0
    ? pool[opts?.random ? Math.floor(rng(s) * pool.length) : 0]!
    : STAR_CREW_POOL[Math.floor(rng(s) * STAR_CREW_POOL.length)]!;
  const crew: Crew = {
    name: originalName, role,
    health: opts?.health ?? 100, morale: opts?.morale ?? 85,
    alive: true, diedAt: null, deathCause: null,
  };
  applyStarProfile(crew, profile);
  return crew;
}
function findCrewByAnyName(s: State, name: string): Crew | undefined {
  const key = name.trim();
  return s.crew.find((c) =>
    c.name === key || c.originalName === key || c.starName === key || c.shortName === key);
}
/** Nickname first, star's real name beside it: 阿哲 · 小勞勃·道尼. */
const crewDisplayName = (crew: Crew): string =>
  crew.starName && crew.starName !== crew.name
    ? `${crew.name} · ${crew.starName}`
    : crew.name;
const crewSkillXp = (crew: Crew, skillId: string) =>
  crew.skills?.find((x) => x.id === skillId)?.xp ?? 0;
const crewSkillLevel = (crew: Crew, skillId: string) =>
  skillLevelFromXp(crewSkillXp(crew, skillId));
function bestSkillCrew(s: State, skillId: string): Crew | undefined {
  return s.crew
    .filter((c) => c.alive !== false)
    .sort((a, b) => crewSkillXp(b, skillId) - crewSkillXp(a, skillId))[0];
}
const teamSkillLevel = (s: State, skillId: string) => {
  const best = bestSkillCrew(s, skillId);
  return best ? crewSkillLevel(best, skillId) : 1;
};
const skillBonus = (s: State, skillId: string, perLevel: number, cap: number) =>
  Math.min(cap, Math.max(0, teamSkillLevel(s, skillId) - 1) * perLevel);
/** Real system effects of crew skills. Best alive crew member per skill,
 *  every bonus capped so heroes + skills never run away. */
function crewEffects(s: State) {
  return {
    leadershipMorale: Math.min(9, Math.max(0, teamSkillLevel(s, "leadership") - 1)),
    navigationSpeed: 1 + skillBonus(s, "navigation", 0.01, 0.09),
    navigationFuelDiscount: skillBonus(s, "navigation", 0.02, 0.18),
    treasureRadius: Math.min(0.37, 0.28 + Math.max(0, teamSkillLevel(s, "navigation") - 1) * 0.01),
    repairBonus: skillBonus(s, "repair", 0.03, 0.27),
    medicalRecovery: skillBonus(s, "medical", 0.04, 0.36),
    medicalTarget: Math.min(5, Math.max(0, teamSkillLevel(s, "medical") - 1)),
    researchDiscount: skillBonus(s, "research", 0.02, 0.18),
    botanyGrowth: skillBonus(s, "botany", 0.025, 0.225),
    botanyYield: skillBonus(s, "botany", 0.02, 0.18),
    weaponDamage: skillBonus(s, "weapons", 0.025, 0.225),
    weaponRadius: Math.min(0.036, Math.max(0, teamSkillLevel(s, "weapons") - 1) * 0.004),
    weaponCooldownDiscount: skillBonus(s, "weapons", 0.02, 0.18),
    refiningYield: skillBonus(s, "refining", 0.025, 0.225),
    refiningTimeDiscount: skillBonus(s, "refining", 0.02, 0.18),
    miningYield: skillBonus(s, "mining", 0.03, 0.27),
    explorationBonus: skillBonus(s, "mining", 0.02, 0.18),
    communicationDiscount: skillBonus(s, "communication", 0.02, 0.18),
    scanPowerCost: Math.max(5, Math.round(8 * (1 - skillBonus(s, "communication", 0.03, 0.27)))),
    performanceMorale: Math.min(7, Math.max(0, teamSkillLevel(s, "performance") - 1)),
  };
}
function awardSkillXp(
  crew: Crew | undefined, skillId: string, amount: number,
): { awarded: number; level: number; leveledUp: boolean; text: string } {
  if (!crew || crew.alive === false || !skillDefOf(skillId) || amount <= 0) {
    return { awarded: 0, level: 1, leveledUp: false, text: "" };
  }
  crew.skills = normalizeSkills(crew.skills, starProfileOf(crew.starId)?.skills ?? []);
  let skill = crew.skills.find((x) => x.id === skillId);
  if (!skill) {
    if (crew.skills.length >= 4) {
      // Full skill list: practice still counts toward the primary skill.
      skill = crew.skills[0]!;
    } else {
      skill = { id: skillId, xp: 0 };
      crew.skills.push(skill);
    }
  }
  const beforeLevel = skillLevelFromXp(skill.xp);
  const beforeXp = skill.xp;
  skill.xp = clamp(skill.xp + Math.round(amount), 0, SKILL_MAX_XP);
  const awarded = skill.xp - beforeXp;
  const level = skillLevelFromXp(skill.xp);
  const def = skillDefOf(skill.id);
  return {
    awarded, level, leveledUp: level > beforeLevel,
    text: awarded > 0
      ? `${crew.name}的${def?.name ?? skill.id}經驗 +${awarded}（Lv${level}）${level > beforeLevel ? "，升級了！" : ""}`
      : "",
  };
}
function awardBestSkillXp(s: State, skillId: string, amount: number): string {
  return awardSkillXp(bestSkillCrew(s, skillId), skillId, amount).text;
}
const LESSON_LINES = [
  (t: Crew, st: Crew, skill: string) =>
    `${t.name}把${st.name}拉到一旁特訓${skill}：「${t.catchphrase ?? "慢慢來。"}」${st.name}邊練邊笑：「地球上的演員老師都沒你嚴格。」`,
  (t: Crew, st: Crew, skill: string) =>
    `${st.name}向${t.name}請教${skill}，${t.name}示範完還補一句地球電影梗，兩人笑到差點忘了計時。`,
  (t: Crew, st: Crew, skill: string) =>
    `技能互教時間：${t.name}教${st.name}${skill}，${st.name}說這比在地球背台詞還實用，至少學完真的能救命。`,
  (t: Crew, st: Crew, skill: string) =>
    `${t.name}陪${st.name}複習${skill}，還用自己的口頭禪當節奏：「${t.catchphrase ?? "穩住。"}」效果意外地好。`,
  (t: Crew, st: Crew, skill: string) =>
    `${t.name}用 K-pop 應援節奏教${st.name}${skill}，全船跟著喊拍子，${st.name}笑說這比地球演唱會還熱血。`,
  (t: Crew, st: Crew, skill: string) =>
    `亞洲演藝梗時間：${t.name}教${st.name}${skill}時模仿地球綜藝主持人，${st.name}邊笑邊把步驟記得牢牢的。`,
];
/** One crew-teaches-crew lesson: XP really increases (server-capped), the
 *  dialogue lands in crew OS and the mission log. Rotates teachers so the
 *  whole roster grows, not just the current best. */
function runSkillLesson(s: State, now: number, commits: string[]): boolean {
  const alive = s.crew.filter((c) => c.alive !== false);
  if (alive.length < 2) return false;
  const teacher = alive[s.skillLessonCount % alive.length]!;
  const teacherSkills = [...(teacher.skills ?? [])].sort((a, b) => b.xp - a.xp);
  const skillId = teacherSkills[0]?.id ?? "leadership";
  const student = alive
    .filter((c) => c !== teacher)
    .sort((a, b) => crewSkillXp(a, skillId) - crewSkillXp(b, skillId))[0];
  if (!student) return false;
  const studentAward = awardSkillXp(student, skillId, 14);
  const teacherAward = awardSkillXp(teacher, skillId, 4);
  const skillName = skillDefOf(skillId)?.name ?? skillId;
  const line = LESSON_LINES[s.skillLessonCount % LESSON_LINES.length]!(teacher, student, skillName);
  const xpText = [studentAward.text, teacherAward.text].filter(Boolean).join("；");
  s.skillLessonCount += 1;
  s.crewOs = [...s.crewOs, {
    id: `skill-lesson-${now}-${s.skillLessonCount}`,
    batchId: "ship-record",
    crewName: teacher.name,
    role: teacher.role,
    model: "船上紀錄・技能教學",
    text: `${line}${xpText ? `（${xpText}）` : ""}`,
    tag: s.skillLessonCount % 3 === 0 ? "funny" as const : "normal" as const,
    createdAt: now,
    skillLesson: {
      teacherName: teacher.name, studentName: student.name, skillId,
      xp: 14, xpAwarded: studentAward.awarded, studentLevel: studentAward.level,
    },
  }].slice(-CREW_OS_MAX_ENTRIES);
  commits.push(`技能教學：${crewDisplayName(teacher)}（${teacher.role}）教${crewDisplayName(student)}${skillName}，${xpText || "經驗已達上限"}`);
  return true;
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

// ------------------------------------------------------- v10 fuel system
// One "fuel unit" is one unit of engine work (a maneuver, a landing, a
// cruise day scaled by cruisePerDay). Each engine burns its own compatible
// kinds at fixed ratios; a couple of emergency substitutes keep a ship
// from ever being permanently stranded (ion xenon -> power plasma, chem
// liquid oxygen -> cabin oxygen stock, nuclear hydrogen -> water steam),
// always at a worse rate. Incompatible stock simply waits for refining
// or a future engine/ship — it is never deleted.
type FuelComponent = { kinds: string[]; ratio: number; subKind?: string; subRatio?: number };
const ENGINE_FUEL: Record<string, FuelComponent[]> = {
  chem: [
    { kinds: ["methane", "kerosene"], ratio: 1 },
    { kinds: ["lox"], ratio: 0.6, subKind: "oxygen", subRatio: 0.6 },
  ],
  sail: [{ kinds: ["power"], ratio: 0.4 }],
  ion: [
    { kinds: ["power"], ratio: 0.2 },
    { kinds: ["xenon"], ratio: 1, subKind: "power", subRatio: 2 },
  ],
  nuclear: [
    { kinds: ["hydrogen"], ratio: 1, subKind: "water", subRatio: 2 },
    { kinds: ["power"], ratio: 0.15 },
  ],
  fusion: [
    { kinds: ["he3"], ratio: 0.02 },
    { kinds: ["power"], ratio: 0.3 },
  ],
  antimatter: [
    { kinds: ["antimatter"], ratio: 0.01 },
    { kinds: ["power"], ratio: 0.4 },
  ],
  warp: [
    { kinds: ["exotic"], ratio: 0.01 },
    { kinds: ["power"], ratio: 0.5 },
  ],
};
const KIND_NAMES: Record<string, string> = {
  kerosene: "汽油／煤油", methane: "甲烷／瓦斯", lox: "液氧", xenon: "氙／氬推進劑",
  hydrogen: "液氫", he3: "氦-3", antimatter: "反物質", exotic: "奇異物質",
  power: "電力", waste: "有機廢棄物", crude: "原油類原料", ice: "水冰",
  water: "飲用水", oxygen: "氧氣", food: "食物", parts: "零件", seeds: "種子",
  rareMetal: "稀有金屬", iron: "鐵礦",
};
const kindName = (k: string) => KIND_NAMES[k] ?? k;
function kindStore(k: string): "resources" | "elements" {
  return fuelKindOf(k)?.store === "elements" || ["rareMetal", "iron"].includes(k)
    ? "elements" : "resources";
}
const kindStock = (s: State, k: string) =>
  kindStore(k) === "elements" ? elem(s, k) : res(s, k);
function setKindStock(s: State, k: string, v: number): void {
  const clamped = Math.max(0, v);
  if (kindStore(k) === "elements") s.elements[k] = clamped;
  else s.resources[k] = clamped;
}
const powerCap = (s: State) => 180 + (s.fuelSystem?.solarPanels ?? 0) * 60;
function addKind(s: State, k: string, amt: number): void {
  if (amt === 0) return;
  let v = kindStock(s, k) + amt;
  if (k === "power") v = Math.min(powerCap(s), v);
  if (k === "waste") v = Math.min(300, v);
  setKindStock(s, k, v);
}
function applyKindRecord(s: State, rec: Record<string, number>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(rec)) {
    if (v <= 0) continue;
    addKind(s, k, v);
    parts.push(`${kindName(k)} +${Math.round(v * 10) / 10}`);
  }
  return parts.join("、");
}
/** Simulate burning `units`: returns the per-kind deduction, or null if
 *  stock (including emergency substitutes, sharing e.g. power between
 *  the main and substitute roles) cannot cover it. */
function burnPlan(s: State, units: number): Record<string, number> | null {
  const comps = ENGINE_FUEL[s.engineId] ?? ENGINE_FUEL.chem!;
  const stock = new Map<string, number>();
  const get = (k: string) => stock.get(k) ?? kindStock(s, k);
  const used: Record<string, number> = {};
  for (const c of comps) {
    let need = units * c.ratio;
    for (const k of c.kinds) {
      const take = Math.min(get(k), need);
      if (take > 0) {
        stock.set(k, get(k) - take);
        used[k] = (used[k] ?? 0) + take;
        need -= take;
      }
      if (need <= 1e-9) break;
    }
    if (need > 1e-9) {
      if (!c.subKind || !c.subRatio) return null;
      const subNeed = (need / c.ratio) * c.subRatio;
      if (get(c.subKind) < subNeed - 1e-9) return null;
      stock.set(c.subKind, get(c.subKind) - subNeed);
      used[c.subKind] = (used[c.subKind] ?? 0) + subNeed;
    }
  }
  return used;
}
/** Fuel units the current engine can actually burn right now, by the
 *  limiting kind (binary search over the exact burn simulation). */
function fuelAvailable(s: State): number {
  if (!burnPlan(s, 0.1)) return 0;
  let lo = 0;
  let hi = 1;
  while (burnPlan(s, hi) && hi < 1_000_000) hi *= 2;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (burnPlan(s, mid)) lo = mid;
    else hi = mid;
  }
  return Math.floor(lo * 10) / 10;
}
/** Burn `units` of engine fuel. All-or-nothing unless partial=true (auto-
 *  bypass). Returns a human-readable deduction summary, or null. */
function burnFuel(s: State, units: number, partial = false): { burned: number; detail: string } | null {
  const avail = fuelAvailable(s);
  const burn = partial ? Math.min(units, avail) : units;
  if (burn <= 0) return null;
  const used = burnPlan(s, burn);
  if (!used) return null;
  for (const [k, v] of Object.entries(used)) setKindStock(s, k, kindStock(s, k) - v);
  s.fuelSystem.totalBurned += burn;
  const detail = Object.entries(used)
    .map(([k, v]) => `${kindName(k)} -${Math.round(v * 10) / 10}`).join("、");
  return { burned: burn, detail };
}
const FUEL_SUPPLY_HINT =
  "補給方式：等太陽能充電＋廢棄物分解產甲烷、在燃料面板精煉原料（水冰／原油／廢棄物）、去附近小行星探險採集原料，或呼叫 SOS／基地物資艙補給。";
function requireFuel(s: State, units: number, purpose: string): { burned: number; detail: string } {
  const r = burnFuel(s, units);
  if (!r) {
    throw new Error(
      `燃料不足：${purpose}需要 ${units} 單位${engineOf(s.engineId).name}燃料（${engineOf(s.engineId).fuelLabel}），目前可用約 ${Math.floor(fuelAvailable(s))} 單位。${FUEL_SUPPLY_HINT}`,
    );
  }
  return r;
}
/** Add a supply bundle of fuel compatible with an engine (rescue/base/
 *  launch): `units` of burnable fuel in that engine's own kinds. */
function addFuelBundle(s: State, units: number, engineId = s.engineId): string {
  const rec: Record<string, number> = {};
  switch (engineId) {
    case "chem": rec.methane = units * 0.6; rec.kerosene = units * 0.4; rec.lox = units * 0.6; break;
    case "sail": rec.power = units * 0.4; break;
    case "ion": rec.xenon = units; rec.power = units * 0.2; break;
    case "nuclear": rec.hydrogen = units; rec.power = units * 0.15; break;
    case "fusion": rec.he3 = units * 0.02; rec.power = units * 0.3; break;
    case "antimatter": rec.antimatter = units * 0.01; rec.power = units * 0.4; break;
    case "warp": rec.exotic = units * 0.01; rec.power = units * 0.5; break;
    default: rec.methane = units; rec.lox = units * 0.6;
  }
  return applyKindRecord(s, rec);
}
/** Solar strength by distance from the Sun (1 at Earth, inverse square). */
function solarFactor(s: State): number {
  const au = (149_600_000 + Math.max(0, currentDistFromEarthKm(s))) / 149_600_000;
  return clamp(1 / (au * au), 0.02, 1.15);
}
function solarPowerPerDay(s: State): number {
  const panels = Math.max(0, s.fuelSystem?.solarPanels ?? 0);
  return panels * 6 * solarFactor(s) * (s.tech.includes("solarArray") ? 1.8 : 1);
}
function wastePerDay(s: State): number {
  const n = s.crew.filter((c) => c.alive !== false).length;
  return n * 0.55 + 0.8 + (s.tech.includes("greenhouse") ? 0.4 : 0);
}
function cruisePerDay(s: State): number {
  return (engineOf(s.engineId).cruisePerDay ?? 0.6) *
    (heroPresent(s, "ironman") ? 0.7 : 1) *
    (1 - crewEffects(s).navigationFuelDiscount);
}
const TYPICAL_LANDING_FUEL = 18;
function fuelInfo(s: State) {
  const available = fuelAvailable(s);
  const cruise = cruisePerDay(s);
  return {
    availableUnits: available,
    cruisePerDay: Math.round(cruise * 100) / 100,
    cruiseDays: cruise > 0 ? Math.floor(available / cruise) : 9999,
    explorationTrips: Math.floor(available / TYPICAL_LANDING_FUEL),
    typicalLandingFuel: TYPICAL_LANDING_FUEL,
    solarPowerPerDay: Math.round(solarPowerPerDay(s) * 10) / 10,
    solarFactor: Math.round(solarFactor(s) * 100) / 100,
    wastePerDay: Math.round(wastePerDay(s) * 10) / 10,
    powerCap: powerCap(s),
    lowFuel: available < 60,
    criticalFuel: available < 25,
  };
}
/** Refining output/time for a recipe at the ship's current tech level. */
function refineQuote(s: State, recipeId: string, batches: number) {
  const recipe = REFINE_RECIPES.find((r) => r.id === recipeId);
  if (!recipe) return null;
  const refinery = s.tech.includes("fuelRefinery");
  const outputs: Record<string, number> = {};
  for (const [k, v] of Object.entries(recipe.outputs)) {
    let per = v;
    if (recipe.id === "wasteToMethane" && k === "methane" && s.tech.includes("recycler")) per = 5;
    outputs[k] = Math.round(per * batches * (refinery ? 1.4 : 1) * (1 + crewEffects(s).refiningYield) * 10) / 10;
  }
  const inputs: Record<string, number> = {};
  for (const [k, v] of Object.entries(recipe.inputs)) inputs[k] = v * batches;
  return {
    recipe, inputs, outputs,
    hours: ((recipe.hours * batches) / (refinery ? 2 : 1)) * (1 - crewEffects(s).refiningTimeDiscount),
  };
}
/** Feedstock an explored body yields, by its (revealed) style. */
function feedstockReward(styleId: string, size: number, timely: boolean): Record<string, number> {
  const base: Record<string, Record<string, number>> = {
    ocean: { ice: 2, crude: 6 },
    ice: { ice: 3 },
    desert: { crude: 12 },
    rainbow: { xenon: 6, rareMetal: 1 },
    lava: { crude: 8, rareMetal: 1 },
    forest: { waste: 25, crude: 6 },
    gas: { methane: 20, hydrogen: 3 },
    crystal: { exotic: 1, xenon: 8 },
    toxic: { antimatter: 1, crude: 6 },
    rocky: { crude: 10, iron: 1 },
  };
  const scale = (size === 5 ? 0.7 : size === 10 ? 1.5 : 1) * (timely ? 1 : 0.5);
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(base[styleId] ?? base.rocky!)) {
    out[k] = Math.max(k === "ice" || k === "exotic" || k === "antimatter" || k === "rareMetal" || k === "iron" ? 1 : 2, Math.round(v * scale));
  }
  return out;
}

/** Roll a random planet style (never blackhole for a planet body). */
function randomStyle(s: State, kinds?: string[]): (typeof PLANET_STYLES)[number] {
  const pool = PLANET_STYLES.filter((st) => st.id !== "blackhole" && (!kinds || kinds.includes(st.id)));
  return pool[Math.floor(rng(s) * pool.length)] ?? PLANET_STYLES[0];
}
function hashName(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return Math.abs(h);
}
/** Add/update an explored body. Dedupe by id, then by name; earliest
 *  exploredAt wins, the newest note is kept for review. */
function upsertExplored(s: State, entry: ExploredBody): boolean {
  const existing = s.exploredBodies.find((b) => b.id === entry.id || b.name === entry.name);
  if (existing) {
    // Reconcile style/type/description so a body's revealed style always
    // matches its recorded type (e.g. 望舒星 stays 冰封, not ocean).
    if (entry.kind === "discovered" || existing.style !== entry.style) {
      existing.style = entry.style;
      existing.type = entry.type;
      existing.desc = entry.desc;
      existing.color = entry.color;
      existing.accent = entry.accent;
      existing.resource = entry.resource || existing.resource;
      existing.ring = entry.ring;
    }
    existing.note = entry.note || existing.note;
    if (existing.exploredAt === null) existing.exploredAt = entry.exploredAt;
    if (!existing.desc) existing.desc = entry.desc;
    return false;
  }
  s.exploredBodies = [...s.exploredBodies, entry].slice(-60);
  return true;
}
function exploredFromDestination(id: string, source: string, now: number | null, note: string): ExploredBody {
  const dest = DESTINATIONS.find((d) => d.id === id) ?? DESTINATIONS[0];
  const planet = PLANETS.find((pl) => pl.id === id);
  const style = styleOf(DEST_STYLE[id]);
  return {
    id: dest.id,
    name: planet?.name ?? dest.name,
    kind: id === "galactic" ? "blackhole" : "destination",
    style: style.id,
    type: planet?.type ?? dest.bodyType,
    desc: planet?.features ?? dest.desc,
    resource: dest.mineName,
    color: planet?.color ?? dest.color,
    accent: planet?.accent ?? style.accent,
    diameterKm: planet?.diameterKm ?? dest.diameterKm,
    ring: planet?.ring ?? dest.ring,
    source, exploredAt: now, note,
  };
}
function exploredFromPlanet(p: Planet, source: string, now: number | null, note: string): ExploredBody {
  const style = styleOf(p.style ?? (styleFromText(p.type) !== "rocky" ? styleFromText(p.type) : styleFromText(p.desc)));
  return {
    id: p.id, name: p.name, kind: "discovered", style: style.id,
    type: p.type || style.name, desc: p.desc || style.desc,
    resource: p.resource || style.resource,
    color: p.color || style.color, accent: p.accent ?? style.accent,
    diameterKm: p.diameterKm ?? 6000 + (hashName(p.name) % 24000),
    ring: p.ring ?? style.ring, source, exploredAt: p.exploredAt ?? now, note,
  };
}
function exploredFromTask(task: ExplorationTask, source: string, now: number | null, note: string): ExploredBody {
  const clean = task.sourceName.replace(/^小星球「|」$/g, "");
  const style = styleOf(task.bodyStyle ?? PLANET_STYLES[hashName(task.sourceName) % 10]?.id);
  return {
    id: `body-${hashName(task.sourceName)}`,
    name: task.sourceKind === "planet" ? clean : task.sourceName,
    kind: task.sourceKind === "planet" ? "planet" : "asteroid",
    style: style.id,
    type: task.sourceKind === "planet" ? style.name : `小行星・${style.name}地表`,
    desc: task.bodyDesc ?? style.desc,
    resource: task.bodyResource ?? style.resource,
    color: task.bodyColor ?? style.color,
    accent: task.bodyAccent ?? style.accent,
    diameterKm: task.bodyDiameterKm ?? (task.sourceKind === "planet" ? 4000 + (hashName(task.sourceName) % 20000) : 2 + (hashName(task.sourceName) % 40)),
    ring: style.ring, source, exploredAt: now, note,
  };
}
/** Backfill the explored list from current state (sync part): Earth by
 *  default, the Moon and any destination already departed/arrived at,
 *  scanned planets, landed exploration bodies, and bases. The mission
 *  record (commits) part runs once in tick(). Never invents a visit. */
function ensureExplored(s: State, _now: number): void {
  if (!Array.isArray(s.exploredBodies)) s.exploredBodies = [];
  upsertExplored(s, exploredFromDestination("earth", "任務起點（預設）", s.launchedAt, "台北發射場，任務的家。"));
  if (s.phase === "arrived" && s.currentId !== "earth") {
    upsertExplored(s, exploredFromDestination(s.currentId, "抵達停靠", null, `目前停靠在${destOf(s.currentId).name}。`));
  }
  if (s.leg) {
    upsertExplored(s, exploredFromDestination(s.leg.fromId, "曾停靠出發", null, `已從${destOf(s.leg.fromId).name}出發，航向${destOf(s.leg.toId).name}。`));
  }
  // Moon evidence: departed/arrived there (above), or helium-3 aboard.
  if ((s.elements.he3 ?? 0) > 0 || s.tech.includes("fusionEngine")) {
    upsertExplored(s, exploredFromDestination("moon", "已探險", null, "月球已去過，月壤氦-3 是核融合燃料。"));
  }
  for (const p of s.discovered) {
    upsertExplored(s, exploredFromPlanet(p, "掃描發現", p.exploredAt ?? null, "掃描發現後登錄，細節已解鎖。"));
  }
  for (const task of s.explorationTasks) {
    if (task.status === "active") {
      upsertExplored(s, exploredFromTask(task, "降落探險", task.startedAt, `正在${task.sourceName}探險解謎。`));
    }
  }
  for (const base of s.bases) {
    if (base.locationId) {
      upsertExplored(s, exploredFromDestination(base.locationId, "建立基地", base.establishedAt, `基地：${base.name}。`));
    } else {
      const style = styleOf(PLANET_STYLES[hashName(base.sourceName) % 10]?.id);
      upsertExplored(s, {
        id: `body-${hashName(base.sourceName)}`,
        name: base.sourceName.replace(/^小星球「|」$/g, ""),
        kind: base.sourceName.includes("小行星") ? "asteroid" : "planet",
        style: style.id, type: style.name, desc: style.desc, resource: style.resource,
        color: style.color, accent: style.accent,
        diameterKm: 4000 + (hashName(base.sourceName) % 20000), ring: style.ring,
        source: "建立基地", exploredAt: base.establishedAt, note: `基地：${base.name}。`,
      });
    }
  }
}

function legFrac(s: State): number {
  return s.leg ? clamp(s.leg.traveledKm / Math.max(1, s.leg.distanceKm), 0, 1) : 0;
}
function addPathPoint(s: State, point: Omit<FlightPathPoint, "id">): void {
  const id = `path-${point.at ?? 0}-${s.flightPath.length}-${hashName(point.label)}`;
  if (s.flightPath.some((x) => x.id === id)) return;
  s.flightPath = [...s.flightPath, { ...point, id }].slice(-160);
}
/** Record where the ship is right now on its leg (or docked). */
function pathHere(
  s: State, kind: FlightPathPoint["kind"], label: string, detail: string,
  segment: FlightPathPoint["segment"], now: number,
): void {
  if (s.leg) {
    addPathPoint(s, {
      at: now, kind, label, detail,
      legFrom: s.leg.fromId, legTo: s.leg.toId,
      frac: legFrac(s), lateral: s.shipLateral, segment,
    });
  } else {
    addPathPoint(s, {
      at: now, kind, label, detail,
      legFrom: s.currentId, legTo: s.currentId, frac: 0, lateral: 0, segment,
    });
  }
}
const TREASURE_KINDS = [
  { kind: "supply" as const, icon: "📦", name: "漂流物資艙", label: "物資艙訊號" },
  { kind: "rare" as const, icon: "💎", name: "稀有礦脈", label: "稀有礦訊號" },
  { kind: "element" as const, icon: "🔮", name: "元素結晶", label: "元素訊號" },
  { kind: "hero" as const, icon: "🦸", name: "英雄訊號", label: "英雄求救訊號" },
];
/** Spawn a treasure point ahead on the current leg, off to one side, so
 *  collecting it means deliberately deviating with the joystick. */
function spawnTreasure(s: State, now: number, aheadFrac?: number): TreasurePoint | null {
  if (!s.leg || s.phase !== "traveling") return null;
  if (s.treasures.some((x) => x.status === "available")) return null;
  const frac = clamp(aheadFrac ?? legFrac(s) + 0.1 + rng(s) * 0.12, 0.03, 0.96);
  if (frac <= legFrac(s) + 0.015) return null;
  const def = TREASURE_KINDS[Math.floor(rng(s) * TREASURE_KINDS.length)] ?? TREASURE_KINDS[0]!;
  const lateral = (rng(s) < 0.5 ? -1 : 1) * (0.45 + rng(s) * 0.4);
  const treasure: TreasurePoint = {
    id: `treasure-${now}-${Math.floor(rng(s) * 1e9)}`,
    name: def.name, kind: def.kind, icon: def.icon, label: def.label,
    legFrom: s.leg.fromId, legTo: s.leg.toId, frac, lateral,
    status: "available", spawnedAt: now, resolvedAt: null, rewardText: "",
  };
  s.treasures = [...s.treasures, treasure].slice(-30);
  return treasure;
}
function treasureReward(s: State, treasure: TreasurePoint): string {
  switch (treasure.kind) {
    case "supply": {
      const food = 25 + Math.round(rng(s) * 25);
      const water = 30 + Math.round(rng(s) * 30);
      const parts = 6 + Math.round(rng(s) * 8);
      s.resources.food = res(s, "food") + food;
      s.resources.water = res(s, "water") + water;
      s.resources.parts = res(s, "parts") + parts;
      addKind(s, "methane", 15); addKind(s, "lox", 10); addKind(s, "xenon", 8);
      return `食物 +${food}、飲用水 +${water}、零件 +${parts}、甲烷 +15、液氧 +10、氙推進劑 +8`;
    }
    case "rare": {
      const amt = 2 + Math.floor(rng(s) * 3);
      s.elements.rareMetal = elem(s, "rareMetal") + amt;
      s.resources.parts = res(s, "parts") + 10;
      return `稀有金屬 +${amt}、零件 +10`;
    }
    case "element": {
      const pool = ["he3", "ice", "iron", "antimatter"] as const;
      const key = pool[Math.floor(rng(s) * pool.length)] ?? "ice";
      const names: Record<string, string> = { he3: "氦-3", ice: "水冰", iron: "鐵礦", antimatter: "反物質" };
      const amt = 2 + Math.floor(rng(s) * 3);
      s.elements[key] = elem(s, key) + amt;
      return `${names[key]} +${amt}`;
    }
    case "hero": {
      for (const c of aliveCrew(s)) c.morale = clamp(c.morale + 12, 0, 100);
      // The signal pinpoints a hero: guarantee an offer on the next task.
      const task = s.explorationTasks.find((x) => x.status === "offered" || x.status === "active");
      if (task && !task.heroOffer) {
        const offer = makeHeroOffer(s);
        if (offer) task.heroOffer = offer;
      }
      return "船員心情 +12，英雄位置已標定（下一個探險任務會有英雄等待邀請）";
    }
  }
}
/** Collect/miss check for the available treasure as the ship passes it. */
function resolveTreasurePass(s: State, now: number, commits: string[]): void {
  if (!s.leg) return;
  const treasure = s.treasures.find((x) => x.status === "available" && x.legFrom === s.leg!.fromId && x.legTo === s.leg!.toId);
  if (!treasure) return;
  const frac = legFrac(s);
  const close = Math.abs(s.shipLateral - treasure.lateral) <= crewEffects(s).treasureRadius;
  if (frac >= treasure.frac - 0.02 && close) {
    treasure.status = "collected";
    treasure.resolvedAt = now;
    treasure.rewardText = treasureReward(s, treasure);
    awardBestSkillXp(s, "navigation", 8);
    s.treasureCollectedCount += 1;
    const msg = `🎁 偏航取得寶物：${treasure.icon}${treasure.name}（${treasure.rewardText}）。搖桿偏航靠近寶物點成功，飛船自動修正回原航線。`;
    s.lastSummary = msg;
    commits.push(msg);
    addPathPoint(s, {
      at: now, kind: "treasure", label: `🎁 取得${treasure.name}`,
      detail: `${msg}偏航原因：追蹤${treasure.label}。`,
      legFrom: treasure.legFrom, legTo: treasure.legTo,
      frac: treasure.frac, lateral: treasure.lateral, segment: "deviation",
    });
  } else if (frac > treasure.frac + 0.04) {
    treasure.status = "missed";
    treasure.resolvedAt = now;
    const msg = `錯過寶物：${treasure.icon}${treasure.name}已落在航線後方（偏航位置不夠靠近）。下次看到寶物點，用座艙搖桿往${treasure.lateral < 0 ? "左" : "右"}偏航靠近。`;
    commits.push(msg);
    addPathPoint(s, {
      at: now, kind: "treasure", label: `錯過${treasure.name}`,
      detail: msg, legFrom: treasure.legFrom, legTo: treasure.legTo,
      frac: treasure.frac, lateral: treasure.lateral, segment: "deviation",
    });
  }
}

/** Backfill the flown path for older saves from what state proves:
 *  Taipei launch -> Moon (if explored) -> current leg/position. The
 *  commit-record pass in tick() adds dated event markers on top. */
function ensureFlightPath(s: State): void {
  if (!Array.isArray(s.flightPath)) s.flightPath = [];
  if (!Array.isArray(s.treasures)) s.treasures = [];
  if (typeof s.shipLateral !== "number") s.shipLateral = 0;
  if (s.phase === "prelaunch" || s.flightPath.length > 0) return;
  addPathPoint(s, {
    at: s.launchedAt, kind: "depart", label: "🚀 台北發射",
    detail: "從地球・台北升空，飛行路徑從這裡開始記錄。",
    legFrom: "earth", legTo: "moon", frac: 0, lateral: 0, segment: "actual",
  });
  const moonExplored = s.exploredBodies.some((b) => b.id === "moon");
  if (moonExplored && (s.leg?.fromId === "moon" || (s.currentId !== "earth" && s.currentId !== "moon"))) {
    addPathPoint(s, {
      at: null, kind: "arrival", label: "🌙 抵達月球",
      detail: "依既有任務紀錄補畫：已探險月球後再出發前往下一站。",
      legFrom: "earth", legTo: "moon", frac: 1, lateral: 0, segment: "actual",
    });
  }
  if (s.leg) {
    addPathPoint(s, {
      at: s.leg.departedAt, kind: "depart",
      label: `出發：${destOf(s.leg.fromId).name} → ${destOf(s.leg.toId).name}`,
      detail: "原定航線以虛線呈現，實際飛行路徑以實線呈現，偏航段以橘色呈現。",
      legFrom: s.leg.fromId, legTo: s.leg.toId, frac: 0, lateral: 0, segment: "actual",
    });
  } else if (s.currentId !== "earth") {
    addPathPoint(s, {
      at: null, kind: "arrival", label: `抵達${destOf(s.currentId).name}`,
      detail: "目前停靠位置（依既有進度補畫）。",
      legFrom: s.currentId, legTo: s.currentId, frac: 0, lateral: 0, segment: "actual",
    });
  }
}

/** AI nearby scan: generate candidate asteroids / small planets near the
 *  current position and heading. This is the same encounter system as
 *  before — candidates simply make the choice explicit (distance, bearing,
 *  estimated resource, difficulty, landing fuel) before committing to a
 *  deviation. Choosing one creates the usual exploration task. */
const STYLE_HINTS: Record<string, { hint: string; est: string }> = {
  ocean: { hint: "疑似海洋小行星", est: "水冰、碳氫原料" },
  ice: { hint: "疑似冰質天體", est: "水冰（可電解氫氧）" },
  desert: { hint: "疑似乾燥碳質天體", est: "原油類原料" },
  rainbow: { hint: "疑似金屬礦脈天體", est: "氙推進劑、稀有金屬" },
  lava: { hint: "疑似火山天體", est: "原油類原料、稀有金屬" },
  forest: { hint: "疑似有機質豐富天體", est: "有機廢棄物、碳氫原料" },
  gas: { hint: "疑似氣態小天體", est: "甲烷瓦斯、液氫" },
  crystal: { hint: "疑似晶體天體", est: "奇異物質、氙推進劑" },
  toxic: { hint: "疑似毒霧天體", est: "反物質微粒、碳氫原料" },
  rocky: { hint: "疑似岩石碳質天體", est: "原油類原料、鐵礦" },
};
function makeNearbyCandidate(s: State, now: number, aiName?: string, aiHint?: string): NearbyCandidate {
  const isPlanet = rng(s) < 0.45;
  // Never re-offer an already-explored/discovered body as an unknown
  // silhouette: candidate names are always fresh bodies.
  const takenNames = new Set([
    ...s.exploredBodies.map((b) => b.name),
    ...s.discovered.map((d) => d.name),
    ...s.explorationTasks.map((x) => x.sourceName),
    ...s.nearbyCandidates.map((x) => x.sourceName),
  ]);
  let sourceName: string;
  if (isPlanet) {
    let base = aiName ?? `${SMALL_PLANET_NAMES[Math.floor(rng(s) * SMALL_PLANET_NAMES.length)] ?? "玉兔"}星`;
    if (takenNames.has(base) || takenNames.has(`小星球「${base}」`)) base = `${base}-${2 + Math.floor(rng(s) * 8)}`;
    sourceName = `小星球「${base}」`;
  } else {
    const code = ASTEROID_CODES[Math.floor(rng(s) * ASTEROID_CODES.length)] ?? "XK";
    sourceName = aiName && !takenNames.has(aiName)
      ? `小行星「${aiName}」`
      : `小行星 2026-${code}${1 + Math.floor(rng(s) * 89)}`;
  }
  const bodyStyle = isPlanet
    ? randomStyle(s)
    : randomStyle(s, ["rocky", "ice", "crystal", "rainbow", "lava", "desert", "forest", "gas"]);
  const distanceKm = isPlanet
    ? Math.round(120_000 + rng(s) * 1_800_000)
    : Math.round(8_000 + rng(s) * 420_000);
  const bearing = ["左前方", "右前方", "航線左側", "航線右側", "正前方偏左", "正前方偏右"][Math.floor(rng(s) * 6)] ?? "航線旁";
  const difficultyScore = distanceKm / (isPlanet ? 900_000 : 220_000) + rng(s) * 0.7;
  const difficulty = difficultyScore < 0.8 ? "簡單" : difficultyScore < 1.6 ? "普通" : "困難";
  const fuelCost = Math.max(6, Math.min(34, Math.round(
    6 + Math.log10(1 + distanceKm / 10_000) * 9 + (difficulty === "困難" ? 6 : difficulty === "普通" ? 3 : 0),
  )));
  const hint = STYLE_HINTS[bodyStyle.id] ?? STYLE_HINTS.rocky!;
  return {
    id: `near-${now}-${Math.floor(rng(s) * 1e9)}`,
    sourceKind: isPlanet ? "planet" : "asteroid",
    sourceName,
    distanceKm,
    bearing,
    typeHint: aiHint ?? hint.hint,
    estResource: hint.est,
    difficulty,
    fuelCost,
    detectedAt: now,
    expiresAt: now + 6 * 3600_000,
    bodyStyle: bodyStyle.id,
    bodyColor: bodyStyle.color,
    bodyAccent: bodyStyle.accent,
    bodyDiameterKm: isPlanet ? 3500 + Math.round(rng(s) * 42000) : 2 + Math.round(rng(s) * 60),
    bodyResource: bodyStyle.resource,
    bodyDesc: bodyStyle.desc,
    heroOffer: null,
  };
}
/** Run a nearby scan: replace unchosen candidates with a fresh batch of 3
 *  (one may carry a hero). Returns a summary for the mission log. */
function runNearbyScan(s: State, now: number, aiNames?: { name: string; hint: string }[]): string {
  const candidates = [0, 1, 2].map((i) =>
    makeNearbyCandidate(s, now, aiNames?.[i]?.name, aiNames?.[i]?.hint));
  // Hero encounter rides on one candidate (first scan after heroes shipped
  // guarantees one; later scans usually do while a berth is free).
  if (s.heroOfferCount === 0 || rng(s) < 0.65) {
    const target = candidates[Math.floor(rng(s) * candidates.length)];
    if (target) target.heroOffer = makeHeroOffer(s);
  }
  s.nearbyCandidates = candidates;
  s.fuelSystem.lastNearbyScanAt = now;
  s.nextExplorationAt = now + Math.round((3 + rng(s) * 3) * 3600_000);
  const where = s.leg
    ? `${destOf(s.leg.fromId).name} → ${destOf(s.leg.toId).name} 航線上`
    : `${destOf(s.currentId).name}附近`;
  const list = candidates
    .map((c) => `${c.sourceName}（${c.bearing}約 ${c.distanceKm.toLocaleString()} km、${c.typeHint}、預估${c.estResource}、難度${c.difficulty}、降落耗燃料 ${c.fuelCost}）`)
    .join("；");
  const heroCand = candidates.find((c) => c.heroOffer);
  const hero = heroCand?.heroOffer ? heroOf(heroCand.heroOffer.heroId) : undefined;
  return `🔭 AI 附近探測（${where}）：掃到 ${candidates.length} 個可探險天體 — ${list}。在探險面板選一個偏航前往，1 小時內降落得完整物資，逾時任務存入待處理、物資減半；候選 6 小時後飛離探測範圍。航行不會因此停下。` +
    (hero && heroCand ? `另外，${hero.name}的訊號在${heroCand.sourceName}，選它探險可邀請上船。` : "");
}
/** Choosing a candidate creates the exploration task (same 1-hour timely
 *  window from detection, same hero offer, same Slitherlink landing). */
function taskFromCandidate(s: State, c: NearbyCandidate): ExplorationTask {
  return {
    id: `exp-${Date.now()}-${Math.floor(rng(s) * 1e9)}`,
    sourceKind: c.sourceKind,
    sourceName: c.sourceName,
    bodyStyle: c.bodyStyle,
    bodyColor: c.bodyColor,
    bodyAccent: c.bodyAccent,
    bodyDiameterKm: c.bodyDiameterKm,
    bodyResource: c.bodyResource,
    bodyDesc: c.bodyDesc,
    createdAt: c.detectedAt,
    deadlineAt: c.detectedAt + EXPLORATION_WINDOW_MS,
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
    heroOffer: c.heroOffer,
    distanceKm: c.distanceKm,
    bearing: c.bearing,
    difficulty: c.difficulty,
    estResource: c.estResource,
    fuelCost: c.fuelCost,
  };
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
    commits.push(`船員過世：${crewDisplayName(c)}（${c.role}）${cause}，全船默哀，遺照已以黑白紀念形式留在船艙`);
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
    s.lastSummary = `🕯 ${crewDisplayName(c)}（${c.role}）過世了（${cause}）。船艙裡留下了黑白紀念照片。請盡快求救或補給，別再失去任何人。`;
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
    const add = { food: 180, water: 250, oxygen: 120, parts: 30, medicine: 10, seeds: 2 };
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
      upgradeText = `地球最新發明的${engineOf(nextEngine).name}也裝上了，新船更快！燃料需求跟著換成${engineOf(nextEngine).fuelLabel}。`;
    }
    // Fuel arrives in kinds the (possibly new) engine can burn; old stock
    // of other kinds stays aboard for refining / future engines.
    const fuelText = addFuelBundle(s, 200);
    addKind(s, "methane", 40); addKind(s, "lox", 30);
    s.fuelSystem.solarPanels = Math.max(s.fuelSystem.solarPanels, 3);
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
      const nick = NEW_CREW_POOL.find((c) => !s.crew.some((x) => x.originalName === c.name || x.name === c.name)) ??
        { name: `新船員${s.shipGeneration}`, role: "科學家" };
      const joined = makeStarCrew(s, nick.name, nick.role, { random: true });
      // The arriving star's own preferred role wins when it differs, so a
      // botanist star does not board labelled as a miner.
      const joinedProfile = starProfileOf(joined.starId);
      if (joinedProfile) joined.role = joinedProfile.preferredRole;
      s.crew.push(joined);
      joinText = `新船員${crewDisplayName(joined)}（${joined.role}・${joined.age} 歲，主技能${skillDefOf(joined.skills?.[0]?.id ?? "")?.name ?? ""} Lv${joined.skills?.[0] ? skillLevelFromXp(joined.skills[0].xp) : 1}）從地球新船加入任務。`;
    }
    s.waitingForRescue = false;
    const msg = `🚀 地球救援船抵達！全員換上新飛船「${s.shipName}」（第 ${s.shipGeneration} 代，取代${oldShip}），船體全新、物資補給：食物 +180、水 +250、氧氣 +120、零件 +30，燃料依${engineOf(s.engineId).name}配給（${fuelText}，另甲烷 +40、液氧 +30 備用）。舊燃料存量保留，可精煉轉換。${upgradeText}${joinText}`;
    s.lastSummary = msg;
    commits.push(`救援抵達：換乘新飛船${s.shipName}（第 ${s.shipGeneration} 代）${upgradeText ? `，換裝${engineOf(s.engineId).name}` : ""}`);
  } else if (m.source === "base" && isFirst) {
    const add = { food: 90, water: 120, oxygen: 60, parts: 15, medicine: 5, seeds: 1 };
    for (const [k, v] of Object.entries(add)) s.resources[k] = res(s, k) + v;
    const fuelText = addFuelBundle(s, 80);
    s.waitingForRescue = false;
    s.lastSummary = `📦 基地物資艙抵達（${m.sourceName}）：食物 +90、水 +120、氧氣 +60、零件 +15，燃料依${engineOf(s.engineId).name}配給（${fuelText}）。先撐過去了！`;
    commits.push(`基地物資艙抵達：${m.sourceName}`);
  } else {
    const add = { food: 60, water: 80, oxygen: 40, parts: 10 };
    for (const [k, v] of Object.entries(add)) s.resources[k] = res(s, k) + v;
    const fuelText = addFuelBundle(s, 60);
    s.lastSummary = `📦 額外補給抵達（${m.sourceName}）：食物 +60、水 +80、氧氣 +40、零件 +10，燃料依${engineOf(s.engineId).name}配給（${fuelText}）。`;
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

  // AI nearby scan: when due (including the first tick after launch /
  // update), scan the neighbourhood and list candidate asteroids / small
  // planets to choose from. Unchosen candidates expire after 6 hours;
  // chosen ones become exploration tasks whose 1-hour landing window
  // auto-queues at half reward — travel never waits for any of this.
  const exploredCandidateNames = s.exploredBodies.map((b) => b.name);
  s.nearbyCandidates = (s.nearbyCandidates ?? []).filter(
    (c) => now <= c.expiresAt && !exploredCandidateNames.some((n) => c.sourceName.includes(n)),
  );
  if (explorationDue) {
    const msg = runNearbyScan(s, now);
    commits.push(`AI 附近探測：掃到 ${s.nearbyCandidates.map((c) => c.sourceName).join("、")}（在探險面板選一個偏航探險，1 小時內降落物資完整）`);
    if (realElapsed <= 600) s.lastSummary = msg;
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
    const burn = burnFuel(s, 30, true);
    const fuelCost = burn ? Math.round(burn.burned) : 0;
    if (s.leg) s.leg.traveledKm = Math.max(0, s.leg.traveledKm - s.leg.distanceKm * 0.03);
    if (ev.kind === "blackhole") {
      upsertExplored(s, {
        id: `blackhole-${hashName(ev.bodyName ?? ev.id)}`,
        name: ev.bodyName ?? "未命名黑洞", kind: "blackhole", style: "blackhole",
        type: "黑洞", desc: ev.bodyDesc ?? styleOf("blackhole").desc,
        resource: "奇異物質", color: "#05050a", accent: "#ff8a3c",
        diameterKm: ev.bodyDiameterKm ?? 0, ring: "吸積盤",
        source: "從旁經過（自動繞行）", exploredAt: now,
        note: "逾時未回應，飛船自動繞過黑洞引力範圍，航行繼續。",
      });
      pathHere(s, "blackhole", `🕳 繞過${ev.bodyName ?? "黑洞"}`,
        "偏航原因：黑洞引力警告，逾時未回應自動繞行。", "deviation", now);
    }
    s.pendingEvent = null;
    travelGameSec = s.waitingForRescue ? 0 : Math.min(gameSec, ((now - eventDeadline) / 1000) * s.speed);
    const msg = `逾時未回應，自動繞過「${ev.title}」${fuelCost > 0 ? `，消耗 ${fuelCost} 單位引擎燃料（${burn?.detail ?? ""}）` : "（燃料不足，靠慣性滑行繞過）"}，航行繼續。`;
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
    speedFactor: (1 + 0.25 * heroFraction("ironman")) * crewEffects(s).navigationSpeed,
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
  // v10 fuel economy, all in crew game-days (offline included):
  //  - cruise burn: the current engine eats its compatible kinds;
  //  - waste: crew + ship produce organic waste every day;
  //  - solar: panels charge power, weaker farther from the Sun;
  //  - refining jobs complete when their crew-time is up.
  // Running dry never strands the ship: it coasts on inertia (slower,
  // see travel below) while solar/waste/refining rebuild a reserve.
  if (s.phase === "traveling" && travelGameSec > 0) {
    burnFuel(s, cruisePerDay(s) * (travelGameSec / 86400), true);
  }
  addKind(s, "waste", wastePerDay(s) * crewDays);
  addKind(s, "power", solarPowerPerDay(s) * crewDays);
  if (fx.thor > 0) addKind(s, "power", 2 * fx.thor * crewDays);
  const refining = s.fuelSystem.refining;
  if (refining && s.crewGameSec >= refining.readyAtCrewSec) {
    const gained = applyKindRecord(s, refining.outputs);
    const recipe = REFINE_RECIPES.find((r) => r.id === refining.recipeId);
    s.fuelSystem.totalRefined += 1;
    s.fuelSystem.refining = null;
    awardBestSkillXp(s, "refining", 10);
    const msg = `🧪 精煉完成：${recipe?.name ?? "燃料精煉"}（${refining.batches} 批）產出 ${gained}，已入庫。`;
    commits.push(msg);
    if (realElapsed <= 3600) s.lastSummary = msg;
    const engineer = aliveCrew(s).find((c) => c.role === "工程師") ?? aliveCrew(s)[0];
    if (engineer) {
      s.crewOs = [...s.crewOs, {
        id: `refine-${now}`, batchId: "ship-record", crewName: engineer.name,
        role: engineer.role, model: "船上紀錄",
        text: `精煉好了，${gained}。${engine.name}吃${engine.fuelLabel}，庫存還能用約 ${Math.floor(fuelAvailable(s))} 單位，夠再探險 ${Math.floor(fuelAvailable(s) / TYPICAL_LANDING_FUEL)} 次左右。`,
        tag: "normal" as const, createdAt: now,
      }].slice(-CREW_OS_MAX_ENTRIES);
    }
  }
  // Low-fuel warning once per dip (crew OS + mission log), reset on refill.
  const availNow = fuelAvailable(s);
  if (availNow < 60 && !s.fuelSystem.lowFuelWarned) {
    s.fuelSystem.lowFuelWarned = true;
    commits.push(`⚠ 低燃料警告：${engine.name}可用燃料剩約 ${Math.floor(availNow)} 單位（約可探險 ${Math.floor(availNow / TYPICAL_LANDING_FUEL)} 次）。${FUEL_SUPPLY_HINT}`);
    const engineer = aliveCrew(s).find((c) => c.role === "工程師") ?? aliveCrew(s)[0];
    if (engineer) {
      s.crewOs = [...s.crewOs, {
        id: `lowfuel-${now}`, batchId: "ship-record", crewName: engineer.name,
        role: engineer.role, model: "船上紀錄",
        text: `燃料警戒！${engine.name}吃${engine.fuelLabel}，可用只剩約 ${Math.floor(availNow)} 單位。先把廢棄物分解產甲烷、等太陽能充電，或去附近小行星採原料精煉，別等到歸零靠慣性滑行。`,
        tag: "important" as const, createdAt: now,
      }].slice(-CREW_OS_MAX_ENTRIES);
    }
  } else if (availNow >= 90) {
    s.fuelSystem.lowFuelWarned = false;
  }

  // Greenhouse growth: crew game-time (offline included, capped with the
  // rest of advance), faster with the 太空溫室 tech. Mature plants give a
  // small oxygen trickle; a mature fruit tree gives more.
  const growthRate = (s.tech.includes("greenhouse") ? 1.5 : 1) * fx.plantFactor * (1 + crewEffects(s).botanyGrowth);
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
    const moraleTarget = 55 + (res(s, "books") > 0 ? 15 : 0) + (s.tech.includes("greenhouse") ? 10 : 0) + fx.moraleBonus + crewEffects(s).leadershipMorale + crewEffects(s).performanceMorale + petBonus - (starving ? 35 : 0);
    c.morale = clamp(c.morale + (moraleTarget - c.morale) * Math.min(1, crewDays * 0.2), 0, 100);
    if (starving) {
      // Supplies truly gone: health falls fast (oxygen worst), and a crew
      // member at 0 health dies — memorial portrait, log, mourning OS.
      const rate = (res(s, "oxygen") <= 0 ? 18 : res(s, "water") <= 0 ? 12 : 8) *
        (1 - crewEffects(s).medicalRecovery * 0.5);
      c.health = clamp(c.health - rate * crewDays, 0, 100);
    } else {
      const healthTarget = Math.min(100, 92 + 8 * fx.captain + crewEffects(s).medicalTarget);
      c.health = clamp(c.health + (healthTarget - c.health) * Math.min(1, crewDays * (0.1 + 0.15 * fx.captain) * (1 + crewEffects(s).medicalRecovery)), 5, 100);
    }
  }
  if (starving) {
    const cause = res(s, "oxygen") <= 0 ? "因氧氣耗盡" : res(s, "water") <= 0 ? "因飲用水耗盡" : "因食物耗盡";
    processDeaths(s, now, cause, commits);
  }

  // Crew skill teaching: about one lesson per crew game-day (offline
  // included, capped per read so a long absence does not flood the log).
  if (aliveCrew(s).length >= 2 && s.crewGameSec - s.lastSkillLessonCrewSec >= 86400) {
    const due = Math.floor((s.crewGameSec - s.lastSkillLessonCrewSec) / 86400);
    const lessons = Math.min(3, due);
    for (let i = 0; i < lessons; i++) runSkillLesson(s, now, commits);
    s.lastSkillLessonCrewSec = s.crewGameSec - ((s.crewGameSec - s.lastSkillLessonCrewSec) % 86400);
  }

  if (s.phase === "traveling" && s.leg && !s.pendingEvent && travelGameSec > 0) {
    const prevFrac = legFrac(s);
    // Empty tanks: coast on inertia at quarter speed while solar / waste
    // recycling / refining rebuild fuel — slower, never fully stuck.
    const coastFactor = fuelAvailable(s) > 0.5 ? 1 : 0.25;
    s.leg.traveledKm += engine.speedKmS * fx.speedFactor * coastFactor * travelGameSec;
    const nowFrac = legFrac(s);
    // Joystick deviation auto-corrects back toward the planned route as
    // the ship flies on, forming a visible deviation segment on the path.
    if (s.shipLateral !== 0) {
      s.shipLateral *= Math.max(0, 1 - (nowFrac - prevFrac) * 1.1);
      if (Math.abs(s.shipLateral) < 0.02) s.shipLateral = 0;
    }
    // Treasure points appear ahead off-route; steer to collect them.
    if (now >= (s.nextTreasureAt ?? 0) && nowFrac < 0.92) {
      const spawned = spawnTreasure(s, now);
      if (spawned) {
        s.nextTreasureAt = now + 45 * 60_000;
        commits.push(`寶物點出現：${spawned.icon}${spawned.name}在航線${spawned.lateral < 0 ? "左" : "右"}前方（${destOf(s.leg.fromId).name} → ${destOf(s.leg.toId).name} 約 ${Math.round(spawned.frac * 100)}% 處），到座艙用搖桿偏航靠近即可取得`);
        if (realElapsed <= 600) {
          s.lastSummary = `🎁 前方航線${spawned.lateral < 0 ? "左" : "右"}側出現${spawned.icon}${spawned.name}！到座艙用搖桿往${spawned.lateral < 0 ? "左" : "右"}偏航靠近，經過時即可取得（偏航耗少量燃料、稍微拉長航程，之後自動修正回航線）。`;
        }
      }
    }
    resolveTreasurePass(s, now, commits);
    const frac = s.leg.traveledKm / s.leg.distanceKm;
    for (const threshold of [0.25, 0.5, 0.75]) {
      const flag = `${s.leg.fromId}->${s.leg.toId}@${threshold}`;
      if (frac >= threshold && !s.eventFlags.includes(flag)) {
        s.eventFlags.push(flag);
        if (rng(s) < 0.6 && frac < 1) {
          const ev = EVENT_POOL[Math.floor(rng(s) * EVENT_POOL.length)] ?? { kind: "storm", title: "太空風暴來襲", desc: "高能粒子撲向火箭。" };
          const encounterStyle = ev.kind === "planet" ? randomStyle(s) : styleOf("blackhole");
          const encounterName = ev.kind === "blackhole"
            ? `黑洞「${["吞星", "暗潮", "夜淵", "引力井", "星塵墓"][Math.floor(rng(s) * 5)] ?? "暗潮"}」`
            : ev.kind === "planet"
              ? `${["望舒", "星野", "雲海", "琉璃", "霜華", "金砂", "霧島", "虹橋"][Math.floor(rng(s) * 8)] ?? "星野"}星`
              : undefined;
          s.pendingEvent = {
            id: flag, kind: ev.kind, title: ev.title,
            desc: ev.kind === "blackhole"
              ? `${encounterName}就在航線旁邊：吸積盤發出橘色光環，星光被引力扭曲。繞行最安全，加速逃離燒燃料，靠近觀測可能借引力彈弓加速，但靠太近會傷船體。逾時未回應會自動繞過，不會卡死航行。`
              : ev.kind === "planet"
                ? `感測器掃到未登錄行星「${encounterName}」，地圖上只看得到剪影與問號；停靠探險後才會揭曉它的風格、地表與資源，並加入已探險清單。`
                : ev.desc,
            createdAt: now, deadlineAt: now + EVENT_RESPONSE_MS,
            ...(ev.kind === "blackhole" || ev.kind === "planet"
              ? {
                  bodyName: encounterName, bodyStyle: encounterStyle.id,
                  bodyColor: encounterStyle.color, bodyAccent: encounterStyle.accent,
                  bodyDiameterKm: ev.kind === "planet" ? 4000 + Math.round(rng(s) * 50000) : 0,
                  bodyResource: encounterStyle.resource, bodyDesc: encounterStyle.desc,
                }
              : {}),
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
          pathHere(s, ev.kind === "blackhole" ? "blackhole" : "event",
            ev.kind === "blackhole" ? `🕳 ${encounterName ?? "黑洞"}從旁經過` : `⚠ ${ev.title}`,
            s.pendingEvent.desc, "actual", now);
          break;
        }
      }
    }
    if (s.leg.traveledKm >= s.leg.distanceKm && !s.pendingEvent) {
      const dest = destOf(s.leg.toId);
      s.currentId = s.leg.toId;
      s.leg = null;
      s.phase = "arrived";
      s.shipLateral = 0;
      addPathPoint(s, {
        at: now, kind: "arrival", label: `抵達${dest.name}`,
        detail: `完成航段，抵達${dest.name}並加入已探險清單。`,
        legFrom: dest.id, legTo: dest.id, frac: 0, lateral: 0, segment: "actual",
      });
      const addedExplored = upsertExplored(s, exploredFromDestination(dest.id, "抵達停靠", now, `抵達${dest.name}，細節已解鎖並加入已探險清單。`));
      s.lastSummary = `已抵達${dest.name}！${addedExplored ? "已加入地圖的已探險清單，可點選查看細節。" : ""}可以在此採礦、補給、研發，再決定下一站。`;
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
  // v11: star personas + skills for the existing roster. Role, health,
  // morale and the original nickname are preserved; nothing resets.
  merged.crewProfileVersion = parsed.crewProfileVersion ?? 1;
  merged.lastSkillLessonCrewSec = typeof parsed.lastSkillLessonCrewSec === "number"
    ? parsed.lastSkillLessonCrewSec : Math.max(0, (parsed.crewGameSec ?? 0) - 86400);
  merged.skillLessonCount = parsed.skillLessonCount ?? 0;
  ensureCrewProfiles(merged);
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
  // v9: explored-bodies list. Older saves backfill from state + mission
  // record (tick); unexplored planets stay silhouettes, nothing resets.
  merged.exploredBodies = Array.isArray(parsed.exploredBodies) ? parsed.exploredBodies : [];
  merged.exploredBackfilled = parsed.exploredBackfilled ?? false;
  merged.discovered = (parsed.discovered ?? []).map((p) => {
    const typeStyle = styleFromText(p.type);
    const style = styleOf(typeStyle !== "rocky" ? typeStyle : p.style ?? styleFromText(p.desc));
    return {
      ...p, style: style.id, color: typeStyle !== "rocky" ? style.color : p.color, accent: style.accent,
      diameterKm: p.diameterKm ?? 6000 + (hashName(p.name) % 24000),
      ring: p.ring ?? style.ring, exploredAt: p.exploredAt ?? null, source: p.source ?? "掃描發現",
    };
  });
  if (merged.pendingEvent && (merged.pendingEvent.kind === "blackhole" || merged.pendingEvent.kind === "planet") && !merged.pendingEvent.bodyName) {
    const st = merged.pendingEvent.kind === "blackhole" ? styleOf("blackhole") : styleOf(PLANET_STYLES[hashName(merged.pendingEvent.id) % 10]?.id);
    merged.pendingEvent.bodyName = merged.pendingEvent.kind === "blackhole" ? "黑洞「暗潮」" : "未登錄行星";
    merged.pendingEvent.bodyStyle = st.id;
    merged.pendingEvent.bodyColor = st.color;
    merged.pendingEvent.bodyAccent = st.accent;
    merged.pendingEvent.bodyDiameterKm = merged.pendingEvent.kind === "planet" ? 12000 : 0;
    merged.pendingEvent.bodyResource = st.resource;
    merged.pendingEvent.bodyDesc = st.desc;
  }
  // v10: nearby candidates + engine-specific fuel. Legacy generic fuel
  // converts 1:1 into the current engine's primary kind (ion -> xenon,
  // chem -> methane/kerosene + liquid oxygen, fusion -> helium-3 at its
  // burn ratio…), plus a buffer of methane/liquid oxygen/waste so the
  // current leg never stalls on the update. Nothing else resets.
  merged.nearbyCandidates = Array.isArray(parsed.nearbyCandidates) ? parsed.nearbyCandidates : [];
  merged.explorationTasks = merged.explorationTasks.map((task) => ({
    ...task,
    fuelCost: task.fuelCost ?? 15,
    difficulty: task.difficulty ?? "普通",
    estResource: task.estResource ?? "燃料原料",
    bearing: task.bearing ?? "航線旁",
  }));
  const storedFuel = (parsed as Record<string, unknown>).fuelSystem as Partial<FuelSystem> | undefined;
  merged.fuelSystem = {
    migrated: storedFuel?.migrated ?? false,
    justMigrated: storedFuel?.justMigrated ?? false,
    solarPanels: storedFuel?.solarPanels ?? 0,
    refining: storedFuel?.refining ?? null,
    lastNearbyScanAt: storedFuel?.lastNearbyScanAt ?? 0,
    lowFuelWarned: storedFuel?.lowFuelWarned ?? false,
    totalBurned: storedFuel?.totalBurned ?? 0,
    totalRefined: storedFuel?.totalRefined ?? 0,
  };
  if (!merged.fuelSystem.migrated) {
    merged.fuelSystem.migrated = true;
    if (merged.phase !== "prelaunch") {
      const legacyFuel = Math.max(0, merged.resources.fuel ?? 0);
      delete merged.resources.fuel;
      merged.fuelSystem.solarPanels = Math.max(1, Math.min(10, Math.round((merged.resources.power ?? 60) / 60) || 1));
      // Primary kind only (no secondary bonus): legacy units become
      // burnable units 1:1, e.g. ion xenon = legacy fuel.
      const primary: Record<string, Record<string, number>> = {
        chem: { methane: legacyFuel * 0.6, kerosene: legacyFuel * 0.4, lox: legacyFuel * 0.6 },
        sail: { power: legacyFuel * 0.4 },
        ion: { xenon: legacyFuel },
        nuclear: { hydrogen: legacyFuel },
        fusion: { he3: legacyFuel * 0.02 },
        antimatter: { antimatter: legacyFuel * 0.01 },
        warp: { exotic: legacyFuel * 0.01 },
      };
      applyKindRecord(merged, primary[merged.engineId] ?? primary.chem!);
      addKind(merged, "methane", 60);
      addKind(merged, "lox", 60);
      addKind(merged, "waste", 40);
      merged.fuelSystem.justMigrated = true;
      // First nearby scan is due immediately so the candidate list shows.
      if (merged.nearbyCandidates.length === 0) merged.nextExplorationAt = Math.min(merged.nextExplorationAt || Date.now(), Date.now());
    }
  }
  merged.flightPath = Array.isArray(parsed.flightPath) ? parsed.flightPath : [];
  merged.treasures = Array.isArray(parsed.treasures) ? parsed.treasures : [];
  merged.shipLateral = typeof parsed.shipLateral === "number" ? clamp(parsed.shipLateral, -1, 1) : 0;
  merged.deviationCount = parsed.deviationCount ?? 0;
  merged.treasureCollectedCount = parsed.treasureCollectedCount ?? 0;
  merged.nextTreasureAt = parsed.nextTreasureAt ?? 0;
  merged.beamColor = BEAM_COLORS.some((c) => c.id === parsed.beamColor) ? parsed.beamColor! : "blue";
  ensureExplored(merged, Date.now());
  ensureFlightPath(merged);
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
/** One-time v9 backfill from the mission record: destinations arrived at,
 *  planets scanned, and asteroid/small-planet bodies landed on or solved
 *  in past exploration tasks all join the explored list with their record
 *  date. Only what the log actually says — no invented visits. */
async function backfillExploredFromRecord(ctx: Ctx, s: State): Promise<void> {
  if (s.exploredBackfilled) return;
  s.exploredBackfilled = true;
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.commits).orderBy(desc(schema.commits.id)).limit(500);
  for (const row of [...rows].reverse()) {
    const at = row.createdAt.getTime();
    const msg = row.message;
    for (const dest of DESTINATIONS) {
      if (msg.startsWith(`抵達 ${dest.name}`) || msg.startsWith(`抵達${dest.name}`)) {
        upsertExplored(s, exploredFromDestination(dest.id, "任務紀錄・抵達", at, `任務紀錄：${msg}`));
      }
    }
    const solved = msg.match(/數迴完成！(.+?)探險成功/);
    const landed = msg.match(/^降落探險：(.+?)（/);
    const sourceName = solved?.[1] ?? landed?.[1];
    if (sourceName) {
      const kind = sourceName.includes("小行星") ? "asteroid" as const : "planet" as const;
      const pool = kind === "asteroid" ? ["rocky", "ice", "crystal", "rainbow", "lava", "desert"] : PLANET_STYLES.slice(0, 10).map((x) => x.id);
      const style = styleOf(pool[hashName(sourceName) % pool.length]);
      upsertExplored(s, {
        id: `body-${hashName(sourceName)}`,
        name: sourceName.replace(/^小星球「|」$/g, ""),
        kind, style: style.id,
        type: kind === "planet" ? style.name : `小行星・${style.name}地表`,
        desc: style.desc, resource: style.resource,
        color: style.color, accent: style.accent,
        diameterKm: kind === "planet" ? 4000 + (hashName(sourceName) % 20000) : 2 + (hashName(sourceName) % 40),
        ring: style.ring,
        source: solved ? "任務紀錄・探險完成" : "任務紀錄・降落探險",
        exploredAt: at, note: `任務紀錄：${msg.slice(0, 120)}`,
      });
    }
    const scanned = msg.match(/^發現新行星：(.+?)（/);
    if (scanned?.[1]) {
      const p = s.discovered.find((d) => d.name === scanned[1]);
      if (p) upsertExplored(s, exploredFromPlanet(p, "任務紀錄・掃描發現", at, `任務紀錄：${msg}`));
    }
    if (msg.includes("黑洞") && (msg.includes("自動繞過") || msg.includes("事件處理"))) {
      upsertExplored(s, {
        id: `blackhole-${hashName(msg)}`, name: "黑洞（曾從旁經過）", kind: "blackhole",
        style: "blackhole", type: "黑洞", desc: styleOf("blackhole").desc,
        resource: "奇異物質", color: "#05050a", accent: "#ff8a3c", diameterKm: 0,
        ring: "吸積盤", source: "任務紀錄・從旁經過", exploredAt: at,
        note: `任務紀錄：${msg.slice(0, 120)}`,
      });
    }
    // Dated path markers from the record (exploration / hero / rescue /
    // blackhole), placed on the leg the ship is on or last flew.
    const legFrom = s.leg?.fromId ?? (s.exploredBodies.some((b) => b.id === "moon") ? "moon" : "earth");
    const legTo = s.leg?.toId ?? s.currentId;
    const marker = (kind: FlightPathPoint["kind"], label: string) =>
      addPathPoint(s, {
        at, kind, label, detail: `任務紀錄：${msg.slice(0, 140)}`,
        legFrom, legTo, frac: 0.5, lateral: 0, segment: "actual",
      });
    if (msg.includes("數迴完成")) marker("exploration", "🪨 探險完成");
    else if (msg.startsWith("邀請英雄")) marker("hero", "🦸 英雄加入");
    else if (msg.startsWith("求救 SOS") || msg.includes("救援船抵達") || msg.includes("物資艙抵達")) marker("rescue", "🆘 求救／救援");
    else if (msg.includes("黑洞")) marker("blackhole", "🕳 黑洞從旁經過");
  }
  ensureExplored(s, Date.now());
  ensureFlightPath(s);
}

async function tick(ctx: Ctx): Promise<State> {
  const s = await loadState(ctx);
  await backfillExploredFromRecord(ctx, s);
  const migrationMessages: string[] = [];
  if (s.fuelSystem.justMigrated) {
    s.fuelSystem.justMigrated = false;
    const engine = engineOf(s.engineId);
    const msg = `⛽ 燃料系統上線：舊推進燃料已換算為${engine.name}相容燃料（吃${engine.fuelLabel}），另備甲烷 +60、液氧 +60、有機廢棄物 +40 緩衝，太陽能板 ${s.fuelSystem.solarPanels} 組開始每天充電。可用燃料約 ${Math.floor(fuelAvailable(s))} 單位（約可探險 ${Math.floor(fuelAvailable(s) / TYPICAL_LANDING_FUEL)} 次），任務不重置、航行不中斷。AI 附近探測會列出附近小行星清單供選擇偏航探險。`;
    migrationMessages.push(msg);
    s.lastSummary = msg;
    const engineer = aliveCrew(s).find((c) => c.role === "工程師") ?? aliveCrew(s)[0];
    if (engineer) {
      s.crewOs = [...s.crewOs, {
        id: `fuel-migration-${Date.now()}`, batchId: "ship-record",
        crewName: engineer.name, role: engineer.role, model: "船上紀錄",
        text: `燃料分種類了！我們現在是${engine.name}，吃${engine.fuelLabel}。舊燃料全換算過來，還多了甲烷和液氧緩衝。船員廢棄物能產甲烷、太陽能能充電、探險原料能精煉，以後探險前先看還剩幾次燃料。`,
        tag: "important" as const, createdAt: Date.now(),
      }].slice(-CREW_OS_MAX_ENTRIES);
    }
  }
  const messages = [...migrationMessages, ...advance(s, Date.now())];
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
    originalName: z.string().optional(), starId: z.string().optional(),
    starName: z.string().optional(), shortName: z.string().optional(),
    age: z.number().optional(), personality: z.array(z.string()).optional(),
    catchphrase: z.string().optional(), habit: z.string().optional(),
    earthActorNote: z.string().optional(),
    avatar: z.object({
      skin: z.string(), hair: z.string(), hairStyle: z.string(),
      outfit: z.string(), accent: z.string(), accessory: z.string(),
    }).optional(),
    skills: z.array(z.object({ id: z.string(), xp: z.number() })).optional(),
    profileModel: z.string().optional(), profileUpdatedAt: z.number().nullable().optional(),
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
    z.object({
      id: z.string(), name: z.string(), type: z.string(), desc: z.string(), resource: z.string(), color: z.string(),
      style: z.string().optional(), accent: z.string().optional(), diameterKm: z.number().optional(),
      ring: z.string().optional(), exploredAt: z.number().nullable().optional(), source: z.string().optional(),
    }),
  ),
  exploredBodies: z.array(z.object({
    id: z.string(), name: z.string(),
    kind: z.enum(["destination", "planet", "asteroid", "discovered", "blackhole"]),
    style: z.string(), type: z.string(), desc: z.string(), resource: z.string(),
    color: z.string(), accent: z.string(), diameterKm: z.number(), ring: z.string(),
    source: z.string(), exploredAt: z.number().nullable(), note: z.string(),
  })),
  exploredBackfilled: z.boolean(),
  flightPath: z.array(z.object({
    id: z.string(), at: z.number().nullable(),
    kind: z.enum(["depart", "waypoint", "deviation", "treasure", "event", "arrival", "rescue", "hero", "blackhole", "exploration"]),
    label: z.string(), detail: z.string(),
    legFrom: z.string(), legTo: z.string(), frac: z.number(), lateral: z.number(),
    segment: z.enum(["planned", "actual", "deviation"]),
  })),
  treasures: z.array(z.object({
    id: z.string(), name: z.string(),
    kind: z.enum(["supply", "rare", "element", "hero"]),
    icon: z.string(), label: z.string(),
    legFrom: z.string(), legTo: z.string(), frac: z.number(), lateral: z.number(),
    status: z.enum(["available", "collected", "missed"]),
    spawnedAt: z.number(), resolvedAt: z.number().nullable(), rewardText: z.string(),
  })),
  shipLateral: z.number(),
  deviationCount: z.number(),
  treasureCollectedCount: z.number(),
  nextTreasureAt: z.number(),
  beamColor: z.string(),
  pendingEvent: z.object({
    id: z.string(), kind: z.string(), title: z.string(), desc: z.string(),
    createdAt: z.number().optional(), deadlineAt: z.number().optional(),
    weakPoint: z.object({ x: z.number(), y: z.number() }).optional(),
    shotsLeft: z.number().optional(), enemyName: z.string().optional(),
    enemyHp: z.number().optional(), enemyMaxHp: z.number().optional(),
    weakPointVel: z.object({ x: z.number(), y: z.number() }).optional(),
    weakPointAt: z.number().optional(), cooldownUntil: z.number().optional(),
    bodyName: z.string().optional(), bodyStyle: z.string().optional(),
    bodyColor: z.string().optional(), bodyAccent: z.string().optional(),
    bodyDiameterKm: z.number().optional(), bodyResource: z.string().optional(),
    bodyDesc: z.string().optional(),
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
      bodyStyle: z.string().optional(), bodyColor: z.string().optional(),
      bodyAccent: z.string().optional(), bodyDiameterKm: z.number().optional(),
      bodyResource: z.string().optional(), bodyDesc: z.string().optional(),
      distanceKm: z.number().optional(), bearing: z.string().optional(),
      difficulty: z.string().optional(), estResource: z.string().optional(),
      fuelCost: z.number().optional(),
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
  nearbyCandidates: z.array(z.object({
    id: z.string(),
    sourceKind: z.enum(["asteroid", "planet"]),
    sourceName: z.string(),
    distanceKm: z.number(), bearing: z.string(), typeHint: z.string(),
    estResource: z.string(), difficulty: z.string(), fuelCost: z.number(),
    detectedAt: z.number(), expiresAt: z.number(),
    bodyStyle: z.string().optional(), bodyColor: z.string().optional(),
    bodyAccent: z.string().optional(), bodyDiameterKm: z.number().optional(),
    bodyResource: z.string().optional(), bodyDesc: z.string().optional(),
    heroOffer: z.object({
      heroId: z.string(),
      status: z.enum(["offered", "invited", "declined"]),
      inviteCost: z.record(z.string(), z.number()),
      stayDays: z.number(),
    }).nullable(),
  })),
  fuelSystem: z.object({
    migrated: z.boolean(), justMigrated: z.boolean(), solarPanels: z.number(),
    refining: z.object({
      recipeId: z.string(), batches: z.number(),
      outputs: z.record(z.string(), z.number()),
      startedAtCrewSec: z.number(), readyAtCrewSec: z.number(),
    }).nullable(),
    lastNearbyScanAt: z.number(), lowFuelWarned: z.boolean(),
    totalBurned: z.number(), totalRefined: z.number(),
  }),
  crewProfileVersion: z.number(),
  lastSkillLessonCrewSec: z.number(),
  skillLessonCount: z.number(),
});

const catalogSchema = z.object({
  engines: z.array(z.object({ id: z.string(), name: z.string(), speedKmS: z.number(), initial: z.boolean(), fuelLabel: z.string(), cruisePerDay: z.number(), desc: z.string() })),
  fuelKinds: z.array(z.object({ id: z.string(), name: z.string(), icon: z.string(), store: z.string(), desc: z.string() })),
  refineRecipes: z.array(z.object({
    id: z.string(), name: z.string(), icon: z.string(), hours: z.number(),
    inputs: z.record(z.string(), z.number()), outputs: z.record(z.string(), z.number()),
    desc: z.string(),
  })),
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
  beamColors: z.array(z.object({
    id: z.string(), name: z.string(), core: z.string(), mid: z.string(), edge: z.string(),
  })),
  planetStyles: z.array(z.object({
    id: z.string(), name: z.string(), color: z.string(), accent: z.string(),
    resource: z.string(), ring: z.string(), desc: z.string(),
  })),
  crewSkills: z.array(z.object({
    id: z.string(), name: z.string(), icon: z.string(), effect: z.string(),
  })),
  starCrewPool: z.array(z.object({
    id: z.string(), starName: z.string(), shortName: z.string(), preferredRole: z.string(),
    age: z.number(), personality: z.array(z.string()), catchphrase: z.string(),
    habit: z.string(), earthActorNote: z.string(),
    avatar: z.object({
      skin: z.string(), hair: z.string(), hairStyle: z.string(),
      outfit: z.string(), accent: z.string(), accessory: z.string(),
    }),
    skills: z.array(z.object({ id: z.string(), xp: z.number() })),
  })),
  skillXpPerLevel: z.number(),
  skillMaxLevel: z.number(),
  explorationRewards: z.array(
    z.object({
      size: z.number(), food: z.number(), water: z.number(), parts: z.number(), seeds: z.number(),
    }),
  ),
});

const catalog = {
  engines: ENGINES.map((e) => ({ ...e })),
  fuelKinds: FUEL_KINDS.map((k) => ({ ...k })),
  refineRecipes: REFINE_RECIPES.map((r) => ({
    ...r, inputs: { ...r.inputs } as Record<string, number>,
    outputs: { ...r.outputs } as Record<string, number>,
  })),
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
  beamColors: BEAM_COLORS.map((c) => ({ ...c })),
  planetStyles: PLANET_STYLES.map((s) => ({ ...s })),
  crewSkills: CREW_SKILLS.map((x) => ({ ...x })),
  starCrewPool: STAR_CREW_POOL.map((x) => ({
    ...x, personality: [...x.personality], avatar: { ...x.avatar },
    skills: x.skills.map((sk) => ({ id: sk.id, xp: sk.xp })),
  })),
  skillXpPerLevel: SKILL_XP_PER_LEVEL,
  skillMaxLevel: SKILL_MAX_LEVEL,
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
  const factor = 1 + Math.min(0.65, heroEffects(s).explorationBonus + crewEffects(s).explorationBonus);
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
    (1 - heroEffects(s).answerDiscount) * (1 - crewEffects(s).communicationDiscount);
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
  skillLesson: z.object({
    teacherName: z.string(), studentName: z.string(), skillId: z.string(),
    xp: z.number(), xpAwarded: z.number(), studentLevel: z.number(),
  }).optional(),
});

// Unified scan (merged 2026-12-12): the old free "AI 掃描新行星" (scanPlanet,
// generated a new planet straight into the explored list, no cost/cooldown)
// and the later "AI 附近探測" (scanNearby, power 8 + 15-min cooldown, listed
// nearby landable asteroids/small planets) overlapped, so one manual scan now
// does both: (a) discover + register a new planet, (b) refresh the nearby
// exploration candidate list. One power cost, one cooldown. Both legacy
// action names delegate here so old clients keep working; automatic scans
// every 3-6h still only refresh candidates (no planet spam).
async function runUnifiedScan(ctx: Ctx, s: State): Promise<{ message: string; commit: string }> {
  if (s.phase === "prelaunch") throw new Error("發射後才能進行 AI 掃描與附近探測。");
  if (s.missionEnded) throw new Error("任務已結束，無法掃描。");
  const now = Date.now();
  const cooldownMs = 15 * 60_000;
  const since = now - (s.fuelSystem.lastNearbyScanAt || 0);
  if (s.fuelSystem.lastNearbyScanAt > 0 && since < cooldownMs) {
    throw new Error(`AI 掃描冷卻中，還需約 ${Math.ceil((cooldownMs - since) / 60000)} 分鐘才能再掃（掃描與附近探測已整合，冷卻共用）；目前附近清單還有 ${s.nearbyCandidates.length} 個候選可選，下次自動探測約 ${new Date(s.nextExplorationAt).toLocaleTimeString("zh-TW", { timeZone: "Asia/Taipei", hour12: false })}。`);
  }
  const scanPowerCost = crewEffects(s).scanPowerCost;
  if (res(s, "power") < scanPowerCost) {
    throw new Error(`電力不足，AI 掃描與附近探測需要 ${scanPowerCost} 單位電力（目前 ${Math.floor(res(s, "power"))}）。等太陽能充電（目前約 +${fuelInfo(s).solarPowerPerDay}/遊戲日）後再掃。`);
  }
  s.resources.power = res(s, "power") - scanPowerCost;
  awardBestSkillXp(s, "communication", 4);
  awardBestSkillXp(s, "research", 3);
  const near = destOf(s.leg?.toId ?? s.currentId).name;
  const where = s.leg
    ? `${destOf(s.leg.fromId).name}前往${destOf(s.leg.toId).name}的航線上（已飛 ${Math.round(legFrac(s) * 100)}%）`
    : `${destOf(s.currentId).name}附近`;
  const scanStyle = randomStyle(s);
  let planetName = "";
  let planetDesc = "";
  let planetResource: string = scanStyle.resource;
  let aiNames: { name: string; hint: string }[] | undefined;
  try {
    const generated = await ctx.inference.complete(
      `為一款繁體中文宇宙任務遊戲做一次 AI 掃描，飛船目前在「${where}」。同時給兩部分：(1) 在「${near}」附近新發現一顆行星，風格已隨機決定為「${scanStyle.name}」（${scanStyle.desc}），給有想像力的中文名字、一句話描述（符合${scanStyle.name}地表）、富含的一種資源（氦-3、稀有金屬、水冰、鐵礦、反物質微粒、奇異物質其中之一）；(2) 3 個附近可探險天體候選，每個給中文短名（2-5字，不要加星球/小行星後綴）和一句類型提示（例如「疑似冰質小行星，表面有水冰反光」）。`,
      {
        schema: z.object({
          planet: z.object({
            name: z.string().min(2).max(16),
            desc: z.string().min(6).max(80),
            resource: z.string().min(2).max(16),
          }),
          candidates: z.array(z.object({
            name: z.string().min(2).max(10),
            hint: z.string().min(4).max(40),
          })).min(3).max(3),
        }),
        timeout_secs: 30,
      },
    );
    planetName = generated.planet.name;
    planetDesc = generated.planet.desc;
    planetResource = generated.planet.resource;
    aiNames = generated.candidates;
  } catch {
    const names = ["新竹星", "福爾摩沙-9", "玉山星", "黑潮星", "蘭嶼星", "澎湖星", "阿里山星", "墾丁星", "望舒星", "琉璃星", "霜華星", "虹橋星"];
    planetName = names[(s.scanCount + Math.floor(rng(s) * names.length)) % names.length] ?? "新行星";
    planetDesc = `在${near}附近掃描到的${scanStyle.name}：${scanStyle.desc}`;
    aiNames = undefined; // deterministic candidate names still work
  }
  const planet: Planet = {
    id: `p${now}`,
    name: planetName,
    type: scanStyle.name,
    desc: planetDesc,
    resource: planetResource,
    color: scanStyle.color, style: scanStyle.id, accent: scanStyle.accent,
    diameterKm: scanStyle.id === "gas" ? 60000 + Math.round(rng(s) * 70000) : 3500 + Math.round(rng(s) * 42000),
    ring: scanStyle.ring, exploredAt: now, source: "掃描發現",
  };
  s.scanCount += 1;
  s.discovered = [planet, ...s.discovered.filter((d) => d.name !== planet.name)].slice(0, 24);
  upsertExplored(s, exploredFromPlanet(planet, "掃描發現", now, `掃描發現${planet.name}（${planet.type}），細節已解鎖。`));
  pathHere(s, "exploration", `🔭 發現${planet.name}`, `掃描發現${planet.type}「${planet.name}」，富含${planet.resource}。${planet.desc}`, "actual", now);
  const nearbyMessage = runNearbyScan(s, now, aiNames);
  const message = `🔭 AI 掃描與附近探測完成（電力 -${scanPowerCost}，通訊技能折抵，冷卻 15 分鐘）：① 掃描發現新行星「${planet.name}」（${planet.type}），富含${planet.resource}，已加入已探險清單（目前 ${s.exploredBodies.length} 個天體，點清單可放大看地表）。${planet.desc} ② ${nearbyMessage}`;
  const commit = `AI 掃描與附近探測（手動，耗電力 ${scanPowerCost}）：發現新行星「${planet.name}」（${planet.type}，富含${planet.resource}）＋附近候選 ${s.nearbyCandidates.map((c) => `${c.sourceName}（${c.bearing} ${c.distanceKm.toLocaleString()} km、預估${c.estResource}、難度${c.difficulty}、降落耗燃料 ${c.fuelCost}）`).join("、")}`;
  return { message, commit };
}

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
      fuelInfo: z.object({
        availableUnits: z.number(), cruisePerDay: z.number(), cruiseDays: z.number(),
        explorationTrips: z.number(), typicalLandingFuel: z.number(),
        solarPowerPerDay: z.number(), solarFactor: z.number(), wastePerDay: z.number(),
        powerCap: z.number(), lowFuel: z.boolean(), criticalFuel: z.boolean(),
      }),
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
      // Unexplored bodies stay silhouettes: strip their rolled style /
      // surface details from the client payload until landing/docking.
      const publicState: State = {
        ...s,
        explorationTasks: s.explorationTasks.map((task) =>
          task.status === "active"
            ? task
            : { ...task, bodyStyle: undefined, bodyColor: undefined, bodyAccent: undefined, bodyDiameterKm: undefined, bodyResource: undefined, bodyDesc: undefined },
        ),
        nearbyCandidates: s.nearbyCandidates.map((c) => ({
          ...c, bodyStyle: undefined, bodyColor: undefined, bodyAccent: undefined,
          bodyDiameterKm: undefined, bodyResource: undefined, bodyDesc: undefined,
        })),
        pendingEvent: s.pendingEvent && s.pendingEvent.kind === "planet"
          ? { ...s.pendingEvent, bodyStyle: undefined, bodyColor: undefined, bodyAccent: undefined, bodyDiameterKm: undefined, bodyResource: undefined, bodyDesc: undefined }
          : s.pendingEvent,
      };
      return {
        state: publicState,
        catalog,
        commits: rows.map((r) => ({ hash: r.hash, message: r.message, createdAt: r.createdAt.getTime() })),
        crewOs,
        serverNow: Date.now(),
        fuelInfo: fuelInfo(s),
      };
    },
  }),

  appendCrewOs: defineAction({
    description:
      "接收外部（VM 上 Ollama/llama 不同模型）產生的船員 OS 對話批次並存入單一任務線：batchId 冪等去重，funny/argument/important 會以「船員 OS 精選」寫入任務紀錄供 review，normal 只進船員 OS 區。船員以原暱稱為主名（與任務日誌一致），可用原暱稱、明星原名或短名對應，伺服器存入時統一用原暱稱，精選進任務紀錄時旁邊附明星原名（例如「阿哲 · 小勞勃·道尼」）；entry 可附 skillLesson{teacherName,studentName,skillId,xp} 表示技能互相教學，伺服器驗證並發放經驗（每筆上限 20、每批上限 60、技能 Lv10 上限），教學會記錄進任務紀錄。對話可包含個性、口頭禪、技能教學、好笑互動與地球演員/K-pop 笑話。",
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
            skillLesson: z.object({
              teacherName: z.string().trim().min(1).max(40),
              studentName: z.string().trim().min(1).max(40),
              skillId: z.string().trim().min(1).max(30),
              xp: z.number().int().min(1).max(30),
            }).optional(),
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
      skillLessonsApplied: z.number(),
      skillXpAwarded: z.number(),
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
          skillLessonsApplied: 0,
          skillXpAwarded: 0,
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
      // Normalize speaker aliases (star name / original nickname / short
      // name) to the current crew file, and apply any skill-teaching XP
      // the dialogue claims — validated and capped server-side.
      let skillLessonsApplied = 0;
      let skillXpAwarded = 0;
      const lessonCommits: string[] = [];
      const entries: CrewOsEntry[] = args.entries
        .map((e, i) => {
          const speaker = findCrewByAnyName(s, e.crewName);
          let skillLesson: CrewOsEntry["skillLesson"];
          if (e.skillLesson && skillXpAwarded < 60) {
            const teacher = findCrewByAnyName(s, e.skillLesson.teacherName);
            const student = findCrewByAnyName(s, e.skillLesson.studentName);
            if (
              teacher && student && teacher !== student &&
              teacher.alive !== false && student.alive !== false &&
              skillDefOf(e.skillLesson.skillId)
            ) {
              const xp = Math.min(20, e.skillLesson.xp, 60 - skillXpAwarded);
              const award = awardSkillXp(student, e.skillLesson.skillId, xp);
              awardSkillXp(teacher, e.skillLesson.skillId, Math.max(1, Math.floor(xp / 3)));
              skillLessonsApplied += 1;
              skillXpAwarded += award.awarded;
              skillLesson = {
                teacherName: teacher.name, studentName: student.name,
                skillId: e.skillLesson.skillId, xp,
                xpAwarded: award.awarded, studentLevel: award.level,
              };
              lessonCommits.push(
                `技能教學（船員 OS・${e.model}）：${crewDisplayName(teacher)}教${crewDisplayName(student)}${skillDefOf(e.skillLesson.skillId)?.name ?? e.skillLesson.skillId}，${award.text || "經驗已達上限"}`,
              );
              s.lastSkillLessonCrewSec = s.crewGameSec;
              s.skillLessonCount += 1;
            }
          }
          return {
            id: `${args.batchId}:${i}`,
            batchId: args.batchId,
            crewName: speaker?.name ?? e.crewName,
            role: speaker?.role ?? e.role,
            model: e.model,
            text: e.text,
            tag: e.tag,
            // Clamp future timestamps so folding/sorting stays sane.
            createdAt: Math.min(e.createdAt ?? now, now),
            ...(skillLesson ? { skillLesson } : {}),
          };
        })
        .sort((a, b) => a.createdAt - b.createdAt);
      s.crewOs = [...s.crewOs, ...entries].slice(-CREW_OS_MAX_ENTRIES);
      s.crewOsBatchIds = [...s.crewOsBatchIds, args.batchId].slice(-CREW_OS_MAX_BATCH_IDS);
      await saveState(ctx, s);
      // Highlights go to the mission log for review; normal chatter does not
      // flood it. Batch-id dedupe above guarantees no duplicate highlights.
      for (const m of lessonCommits) await addCommit(ctx, m);
      let highlighted = 0;
      for (const e of entries) {
        if (e.tag === "normal") continue;
        highlighted += 1;
        const speaker = findCrewByAnyName(s, e.crewName);
        await addCommit(
          ctx,
          `船員 OS 精選【${tagLabel[e.tag]}】${speaker ? crewDisplayName(speaker) : e.crewName}（${e.role}・${e.model}）：「${e.text}」`,
          e.createdAt,
        );
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        duplicate: false,
        added: entries.length,
        highlighted,
        skillLessonsApplied,
        skillXpAwarded,
        message: `已寫入 ${entries.length} 筆船員 OS 對話，其中 ${highlighted} 筆精選進任務紀錄${skillLessonsApplied > 0 ? `，並完成 ${skillLessonsApplied} 次技能教學（經驗 +${skillXpAwarded}）` : ""}。`,
      };
    },
  }),

  updateCrewProfiles: defineAction({
    description:
      "接收外部 llama/Ollama 為每位船員產生的個性檔案並寫入任務線：以原暱稱為主名對應船員（明星原名或短名也可），回報與紀錄以「暱稱 · 明星原名」呈現，可更新年紀、個性特質（2-3 個）、口頭禪、習慣、地球演員/K-pop 笑話梗與專業技能經驗。伺服器驗證上限（年紀 18-80、技能最多 4 項、經驗不倒退且不超過 Lv10 上限），不改變職務、健康、心情與任務進度。",
    request: z.object({
      model: z.string().trim().min(1).max(80),
      entries: z.array(z.object({
        crewName: z.string().trim().min(1).max(40),
        age: z.number().int().min(18).max(80).optional(),
        personality: z.array(z.string().trim().min(1).max(30)).min(2).max(3).optional(),
        catchphrase: z.string().trim().min(1).max(80).optional(),
        habit: z.string().trim().min(1).max(160).optional(),
        earthActorNote: z.string().trim().min(1).max(240).optional(),
        skills: z.array(z.object({
          id: z.string().trim().min(1).max(30),
          xp: z.number().int().min(0).max(SKILL_MAX_XP),
        })).min(2).max(4).optional(),
      })).min(1).max(8),
    }),
    response: z.object({
      ok: z.boolean(), updated: z.number(), skipped: z.number(), message: z.string(),
    }),
    async handler(ctx, args) {
      const s = await tick(ctx);
      let updated = 0;
      let skipped = 0;
      const names: string[] = [];
      for (const entry of args.entries) {
        const crew = findCrewByAnyName(s, entry.crewName);
        if (!crew) { skipped += 1; continue; }
        if (entry.age !== undefined) crew.age = clamp(entry.age, 18, 80);
        if (entry.personality) crew.personality = entry.personality.slice(0, 3);
        if (entry.catchphrase) crew.catchphrase = entry.catchphrase;
        if (entry.habit) crew.habit = entry.habit;
        if (entry.earthActorNote) crew.earthActorNote = entry.earthActorNote;
        if (entry.skills) {
          const submitted = normalizeSkills(entry.skills, crew.skills ?? []);
          // XP never goes backwards: llama profiles can raise proficiency,
          // mission-earned progress is preserved.
          crew.skills = submitted.map((sk) => ({
            id: sk.id,
            xp: Math.max(sk.xp, crewSkillXp(crew, sk.id)),
          }));
          for (const old of normalizeSkills(crew.skills, [])) {
            if (!crew.skills.some((x) => x.id === old.id) && crew.skills.length < 4) {
              crew.skills.push(old);
            }
          }
        }
        crew.profileModel = args.model;
        crew.profileUpdatedAt = Date.now();
        updated += 1;
        names.push(`${crewDisplayName(crew)}（${crew.role}）`);
      }
      if (updated > 0) {
        await saveState(ctx, s);
        await addCommit(ctx, `船員檔案更新（${args.model}）：${names.join("、")}的年紀、個性與專業技能已寫入`);
        ctx.invalidateQueries();
      }
      return {
        ok: true, updated, skipped,
        message: updated > 0
          ? `已用 ${args.model} 更新 ${updated} 位船員檔案：${names.join("、")}。${skipped > 0 ? `另有 ${skipped} 筆找不到對應船員，已略過。` : ""}`
          : "沒有找到對應船員，檔案未更新。請用原暱稱、明星原名或短名對應。",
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
      s.crew = [];
      for (const c of args.crew) {
        s.crew.push(makeStarCrew(s, c.name, c.role, { health: 100, morale: 85 }));
      }
      s.lastSkillLessonCrewSec = 0;
      s.skillLessonCount = 0;
      s.shipName = "台北號";
      s.shipGeneration = 1;
      s.engineId = engine.id;
      s.resources = resources;
      // v10: the generic fuel item becomes kinds this engine can burn,
      // solar items become counted panels that charge every day.
      const fuelUnits = resources.fuel ?? 0;
      delete s.resources.fuel;
      s.fuelSystem = {
        migrated: true, justMigrated: false,
        solarPanels: Math.max(1, Math.min(args.items.solar ?? 0, 10)),
        refining: null, lastNearbyScanAt: 0, lowFuelWarned: false,
        totalBurned: 0, totalRefined: 0,
      };
      s.nearbyCandidates = [];
      const launchFuel = addFuelBundle(s, fuelUnits, engine.id);
      addKind(s, "waste", 10);
      addKind(s, "methane", 20); addKind(s, "lox", 15);
      s.exploredBodies = [exploredFromDestination("earth", "任務起點（預設）", now, "台北發射場，任務的家。")];
      s.flightPath = [];
      addPathPoint(s, {
        at: now, kind: "depart", label: "🚀 台北發射",
        detail: "從地球・台北升空，飛行路徑從這裡開始記錄。",
        legFrom: "earth", legTo: "moon", frac: 0, lateral: 0, segment: "actual",
      });
      s.lastSummary = `火箭已從台北升空，進入地球軌道。${args.crew.length} 名船員（${s.crew.map((c) => `${crewDisplayName(c)}・${c.role}`).join("、")}）、${engine.name}（吃${engine.fuelLabel}）、總重 ${weight} kg。燃料配給：${launchFuel || "無"}；太陽能板 ${s.fuelSystem.solarPanels} 組每天充電，船員廢棄物也可分解產甲烷。下令航向月球吧！`;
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
      const departFuel = Math.max(1, Math.round(
        (12 + 18 * Math.log10(1 + distanceKm / 1_000_000)) *
        (1 - crewEffects(s).navigationFuelDiscount),
      ));
      const burn = requireFuel(s, departFuel, `出發航向${dest.name}`);
      const navXp = awardBestSkillXp(s, "navigation", 4);
      const travelGameSec = distanceKm / (engineOf(s.engineId).speedKmS * heroEffects(s).speedFactor * crewEffects(s).navigationSpeed);
      const fromId = s.currentId;
      s.leg = { fromId, toId: dest.id, distanceKm, traveledKm: 0, departedAt: Date.now() };
      s.phase = "traveling";
      s.pendingEvent = null;
      s.shipLateral = 0;
      s.nextTreasureAt = Math.min(s.nextTreasureAt || Date.now(), Date.now());
      upsertExplored(s, exploredFromDestination(fromId, "曾停靠出發", null, `已從${from.name}出發。`));
      addPathPoint(s, {
        at: Date.now(), kind: "depart", label: `出發：${from.name} → ${dest.name}`,
        detail: `原定航線 ${from.name} → ${dest.name}（虛線）；實際路徑（實線）與偏航段（橘色）會記錄在飛行路徑圖上。`,
        legFrom: fromId, legTo: dest.id, frac: 0, lateral: 0, segment: "actual",
      });
      s.lastSummary = `已離開${from.name}，航向${dest.name}。距離約 ${Math.round(distanceKm).toLocaleString()} km，以${engineOf(s.engineId).name}${heroPresent(s, "ironman") ? "（鋼鐵人加速 +25%）" : ""}需約 ${(travelGameSec / 86400).toFixed(1)} 個遊戲日。出發加速耗燃料 ${departFuel} 單位（${burn.detail}，導航技能已折抵），巡航每天再耗約 ${cruisePerDay(s).toFixed(1)} 單位；可用燃料剩約 ${Math.floor(fuelAvailable(s))} 單位。${navXp ? ` ${navXp}。` : ""}`;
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
    description: "處理航行事件：繞行、迎戰、逃離、停靠補給，或黑洞事件的靠近觀測（引力彈弓機會但傷船體）；逾時未回應會自動繞過，不卡航行。",
    request: z.object({ token: tokenField, choice: z.enum(["detour", "fight", "flee", "dock", "pay", "approach"]) }),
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
      if (args.choice === "approach") {
        if (ev.kind !== "blackhole") throw new Error("只有黑洞事件可以靠近觀測。");
        const fuelCost = Math.max(1, Math.round(15 * (1 - crewEffects(s).navigationFuelDiscount)));
        const burn = requireFuel(s, fuelCost, "靠近黑洞觀測");
        if (rng(s) < 0.62) {
          const dmg = Math.round((3 + rng(s) * 5) * defense);
          s.hull = clamp(s.hull - dmg, 1, 100);
          if (s.leg) s.leg.traveledKm = Math.min(s.leg.distanceKm * 0.99, s.leg.traveledKm + s.leg.distanceKm * 0.04);
          s.elements.exotic = elem(s, "exotic") + 1;
          message = `靠近${ev.bodyName ?? "黑洞"}觀測成功！借引力彈弓加速（航程 +4%）、採集奇異物質 +1，但潮汐力讓船體受損 ${dmg}%，消耗燃料 ${fuelCost}（${burn.detail}）。吸積盤與扭曲星光已記錄。`;
        } else {
          const dmg = Math.round((10 + rng(s) * 10) * defense);
          s.hull = clamp(s.hull - dmg, 1, 100);
          if (s.leg) s.leg.traveledKm = Math.max(0, s.leg.traveledKm - s.leg.distanceKm * 0.03);
          for (const c of aliveCrew(s)) c.morale = clamp(c.morale - 8, 0, 100);
          message = `靠${ev.bodyName ?? "黑洞"}太近了！引力拉扯船體受損 ${dmg}%、航程倒退 3%、船員驚魂未定，消耗燃料 ${fuelCost}（${burn.detail}）才掙脫。黑洞已記錄，下次繞遠一點。`;
        }
      } else if (args.choice === "detour") {
        const fuelCost = Math.max(1, Math.round(30 * (1 - crewEffects(s).navigationFuelDiscount)));
        const burn = requireFuel(s, fuelCost, "繞行");
        if (s.leg) s.leg.traveledKm = Math.max(0, s.leg.traveledKm - s.leg.distanceKm * 0.03);
        message = ev.kind === "blackhole"
          ? `繞行避開${ev.bodyName ?? "黑洞"}的引力範圍，消耗 ${fuelCost} 燃料（${burn.detail}），航程稍微拉長。黑洞吸積盤已記錄進已探險清單與飛行路徑。`
          : `成功繞開「${ev.title}」，消耗 ${fuelCost} 燃料（${burn.detail}），航程稍微拉長。`;
      } else if (args.choice === "flee") {
        const fuelCost = Math.max(1, Math.round(50 * (1 - crewEffects(s).navigationFuelDiscount)));
        const burn = requireFuel(s, fuelCost, "逃離");
        const dmg = Math.round((4 + rng(s) * 8) * defense);
        s.hull = clamp(s.hull - dmg, 1, 100);
        message = ev.kind === "blackhole"
          ? `加速逃離${ev.bodyName ?? "黑洞"}引力，船體受損 ${dmg}%，消耗 ${fuelCost} 燃料（${burn.detail}）。黑洞已記錄進已探險清單與飛行路徑。`
          : `全速逃離「${ev.title}」，船體受損 ${dmg}%，消耗 ${fuelCost} 燃料（${burn.detail}）。`;
      } else if (args.choice === "fight") {
        if (ev.kind === "blackhole") throw new Error("黑洞不能迎戰：請選擇繞行、加速逃離，或靠近觀測。");
        const hasLaser = s.tech.includes("laser");
        const missiles = res(s, "missiles");
        if (!hasLaser && missiles <= 0) throw new Error("沒有可用武器：需要雷射武器或飛彈才能迎戰。");
        if (!hasLaser) s.resources.missiles = missiles - 1;
        const power = Math.min(0.95, (hasLaser ? 0.75 : 0.45) + (s.tech.includes("missileSys") ? 0.15 : 0) + (heroPresent(s, "thor") || heroPresent(s, "hulk") ? 0.15 : 0) + crewEffects(s).weaponDamage * 0.5);
        awardBestSkillXp(s, "weapons", 6);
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
        const style = styleOf(ev.bodyStyle);
        const planet: Planet = {
          id: `p${Date.now()}`, name: ev.bodyName ?? "未登錄行星",
          type: style.name, desc: ev.bodyDesc ?? style.desc,
          resource: ev.bodyResource ?? style.resource,
          color: ev.bodyColor ?? style.color, style: style.id,
          accent: ev.bodyAccent ?? style.accent,
          diameterKm: ev.bodyDiameterKm ?? 12000, ring: style.ring,
          exploredAt: Date.now(), source: "停靠探險",
        };
        s.discovered = [planet, ...s.discovered.filter((d) => d.name !== planet.name)].slice(0, 24);
        upsertExplored(s, exploredFromPlanet(planet, "停靠探險", Date.now(), `停靠${planet.name}揭曉風格：${style.name}。${style.desc}`));
        message = `停靠探險完成：揭曉「${planet.name}」是${style.name}（${style.desc}），已加入已探險清單。補給食物 +${food}、水 +${water}、水冰元素 +2。`;
      }
      if (ev.kind === "blackhole") {
        upsertExplored(s, {
          id: `blackhole-${hashName(ev.bodyName ?? ev.id)}`,
          name: ev.bodyName ?? "未命名黑洞", kind: "blackhole", style: "blackhole",
          type: "黑洞", desc: ev.bodyDesc ?? styleOf("blackhole").desc,
          resource: "奇異物質", color: "#05050a", accent: "#ff8a3c",
          diameterKm: ev.bodyDiameterKm ?? 0, ring: "吸積盤",
          source: "從旁經過", exploredAt: Date.now(), note: message,
        });
        pathHere(s, "blackhole", `🕳 ${ev.bodyName ?? "黑洞"}`,
          `偏航原因：黑洞引力。${message}`, "deviation", Date.now());
      } else if (ev.kind === "planet" && args.choice === "dock") {
        pathHere(s, "exploration", `🪐 探險${ev.bodyName ?? "未登錄行星"}`, message, "deviation", Date.now());
      } else {
        pathHere(s, "event", `⚠ ${ev.title}`, message, args.choice === "detour" || args.choice === "flee" ? "deviation" : "actual", Date.now());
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
      const yieldAmt = Math.ceil((1 + Math.floor(rng(s) * 3)) * heroEffects(s).mineFactor * (1 + crewEffects(s).miningYield));
      const mineXp = awardBestSkillXp(s, "mining", 6);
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
      const mineFeed: Record<string, Record<string, number>> = {
        moon: { he3: 1 }, mars: { ice: 1, methane: 10 }, belt: { xenon: 8, crude: 8 },
        jupiter: { methane: 25, hydrogen: 4 }, saturn: { hydrogen: 3, ice: 2 },
        kuiper: { methane: 20, ice: 2 }, oort: { antimatter: 1 }, proxima: { exotic: 1 },
      };
      const feedText = applyKindRecord(s, mineFeed[dest.id] ?? {});
      if (feedText) extra += `，燃料原料入庫：${feedText}`;
      upsertExplored(s, exploredFromDestination(dest.id, "抵達停靠・採礦", Date.now(), `在${dest.name}採礦取得${dest.mineName}。`));
      const message = `在${dest.name}採礦完成：${dest.mineName} +${yieldAmt}${extra}。${heroPresent(s, "hulk") ? "（浩克幫忙，產量 ×2）" : ""}${mineXp ? ` ${mineXp}。` : ""}`;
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
      const discount = Math.min(0.4, heroEffects(s).researchDiscount + crewEffects(s).researchDiscount);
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
      const researchXp = awardBestSkillXp(s, "research", 10);
      let message = `研發完成：${tech.name}。${tech.desc}${discount > 0 ? `（材料成本 -${Math.round(discount * 100)}%：黑豹科技與船員研究技能）` : ""}${researchXp ? ` ${researchXp}。` : ""}`;
      const engineFor: Record<string, string> = {
        fusionEngine: "fusion",
        antimatterEngine: "antimatter",
        warpEngine: "warp",
      };
      const newEngine = engineFor[tech.id];
      if (newEngine) {
        s.engineId = newEngine;
        const starter = addFuelBundle(s, 60, newEngine);
        message += ` 已換裝${engineOf(newEngine).name}，航速大幅提升。燃料需求換成${engineOf(newEngine).fuelLabel}，附試車燃料（${starter}）；舊燃料保留，可精煉轉換或等換船使用。`;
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
      const repairFx = crewEffects(s);
      const partsCost = Math.max(3, Math.round((thorAboard ? 5 : 10) * (1 - repairFx.repairBonus)));
      if (res(s, "parts") < partsCost) throw new Error(`零件不足，維修需要 ${partsCost} 單位零件。`);
      s.resources.parts = res(s, "parts") - partsCost;
      const repairGain = Math.round((thorAboard ? 30 : 20) * (1 + repairFx.repairBonus));
      s.hull = clamp(s.hull + repairGain, 0, 100);
      const repairXp = awardBestSkillXp(s, "repair", 8);
      const message = `維修完成（零件 -${partsCost}、船體 +${repairGain}%），船體完整度提升至 ${Math.round(s.hull)}%。${thorAboard ? "（雷神索爾協助）" : ""}維修技能讓成本降低、修復量提升。${repairXp ? ` ${repairXp}。` : ""}`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `維修船體至 ${Math.round(s.hull)}%`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),


  scanPlanet: defineAction({
    description: "（相容保留）AI 掃描與附近探測：一次掃描同時發現並登錄新行星（加入已探險清單）＋列出附近可探險天體候選；耗電力依通訊技能約 5-8，冷卻 15 分鐘。與 scanNearby 為同一整合功能。",
    request: z.object({ token: tokenField }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      const { message, commit } = await runUnifiedScan(ctx, s);
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, commit);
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

  // ------------------------------------------ v10 nearby scan + refining
  scanNearby: defineAction({
    description: "AI 掃描與附近探測（整合舊掃描新行星）：一次掃描同時 (a) 發現並登錄新行星加入已探險清單、(b) 依目前位置與航向列出附近小行星／小星球候選（名稱、距離、方位、類型提示、預估資源、探險難度、降落燃料消耗）供選擇偏航探險；耗電力依通訊技能約 5-8，冷卻 15 分鐘。自動探測每 3–6 小時只更新候選清單。",
    request: z.object({ token: tokenField }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      const { message, commit } = await runUnifiedScan(ctx, s);
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, commit);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  chooseNearby: defineAction({
    description: "選擇附近探測候選天體偏航探險：建立探險任務（1 小時內降落完整物資，逾時存入待處理減半），降落時依候選距離扣引擎燃料。",
    request: z.object({ token: tokenField, candidateId: z.string().min(1).max(80) }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (s.phase === "prelaunch") throw new Error("發射後才能探險。");
      const candidate = s.nearbyCandidates.find((c) => c.id === args.candidateId);
      if (!candidate) throw new Error("這個候選天體已飛離探測範圍或已被選擇，請重新探測附近天體。");
      if (s.explorationTasks.length >= 12) {
        throw new Error("探險任務清單已排滿（12 個），先完成或移除待處理任務再選新的候選。");
      }
      s.nearbyCandidates = s.nearbyCandidates.filter((c) => c.id !== candidate.id);
      const task = taskFromCandidate(s, candidate);
      s.explorationTasks = [...s.explorationTasks, task].slice(-12);
      const timely = Date.now() <= task.deadlineAt;
      const message = `已選擇偏航探險${candidate.sourceName}（${candidate.bearing}約 ${candidate.distanceKm.toLocaleString()} km、${candidate.typeHint}、預估${candidate.estResource}、難度${candidate.difficulty}）。降落耗燃料 ${candidate.fuelCost} 單位（目前可用約 ${Math.floor(fuelAvailable(s))} 單位，約可探險 ${Math.floor(fuelAvailable(s) / TYPICAL_LANDING_FUEL)} 次）。${timely ? "1 小時內降落得完整物資。" : "已超過 1 小時即時窗口，任務存入待處理、物資減半。"}在探險面板選數迴尺寸後降落。`;
      pathHere(s, "exploration", `🔭 偏航探險${candidate.sourceName}`,
        `偏航原因：AI 附近探測候選。${message}`, "deviation", Date.now());
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `選擇附近探險候選：${candidate.sourceName}（${candidate.bearing} ${candidate.distanceKm.toLocaleString()} km、預估${candidate.estResource}、難度${candidate.difficulty}、降落耗燃料 ${candidate.fuelCost}）`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  startRefine: defineAction({
    description: "開始燃料精煉：廢棄物分解產甲烷、水電解產氫氧、水冰融化電解、原油精煉汽油、甲烷重組產液氫、氣體分離產氙。扣除原料後依船員遊戲時間完成入庫；研發燃料精煉廠產量 +40%、時間減半，高效回收系統提升廢棄物產甲烷。",
    request: z.object({
      token: tokenField,
      recipeId: z.string().min(1).max(40),
      batches: z.number().int().min(1).max(10),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (s.phase === "prelaunch") throw new Error("發射後才能精煉燃料。");
      if (s.fuelSystem.refining) {
        const r = REFINE_RECIPES.find((x) => x.id === s.fuelSystem.refining!.recipeId);
        throw new Error(`精煉爐忙碌中：正在${r?.name ?? "精煉"}（${s.fuelSystem.refining.batches} 批），完成入庫後才能開始下一批。`);
      }
      const quote = refineQuote(s, args.recipeId, args.batches);
      if (!quote) throw new Error("找不到這個精煉配方。");
      const missing = Object.entries(quote.inputs)
        .filter(([k, v]) => kindStock(s, k) < v)
        .map(([k, v]) => `${kindName(k)}需要 ${v}，目前 ${Math.floor(kindStock(s, k))}`);
      if (missing.length > 0) {
        throw new Error(`精煉原料不足：${missing.join("；")}（未扣除任何原料）。${FUEL_SUPPLY_HINT}`);
      }
      for (const [k, v] of Object.entries(quote.inputs)) setKindStock(s, k, kindStock(s, k) - v);
      s.fuelSystem.refining = {
        recipeId: quote.recipe.id,
        batches: args.batches,
        outputs: quote.outputs,
        startedAtCrewSec: s.crewGameSec,
        readyAtCrewSec: s.crewGameSec + quote.hours * 3600,
      };
      const outText = Object.entries(quote.outputs)
        .map(([k, v]) => `${kindName(k)} +${v}`).join("、");
      const inText = Object.entries(quote.inputs)
        .map(([k, v]) => `${kindName(k)} -${v}`).join("、");
      const refineXp = awardBestSkillXp(s, "refining", 5);
      const message = `🧪 開始精煉：${quote.recipe.name}（${args.batches} 批，${inText}），約 ${quote.hours.toFixed(1)} 個船員遊戲小時後產出 ${outText} 入庫（精煉技能提升產量並縮短時間）。精煉期間航行照常，離線也會計時。${refineXp ? ` ${refineXp}。` : ""}`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `開始精煉：${quote.recipe.name}（${args.batches} 批，${inText} → ${outText}）`);
      ctx.invalidateQueries();
      return { ok: true, message };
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
      const landingFuel = Math.max(1, Math.round((task.fuelCost ?? 15) * (1 - crewEffects(s).navigationFuelDiscount)));
      const burn = requireFuel(s, landingFuel, `偏航降落${task.sourceName}探險`);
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
      const style = styleOf(task.bodyStyle);
      upsertExplored(s, exploredFromTask(task, "降落探險", now, `降落${task.sourceName}揭曉風格：${style.name}。${task.bodyDesc ?? style.desc}`));
      pathHere(s, "exploration", `🪨 降落${task.sourceName}`,
        `降落探險揭曉風格：${style.name}。完成數迴可得物資獎勵。`, "deviation", now);
      const message = timely
        ? `已降落${task.sourceName}（即時探險加成），揭曉風格：${style.name}（${task.bodyDesc ?? style.desc}）已加入已探險清單。完成 ${args.size}×${args.size} 數迴可得食物 +${reward.food}、水 +${reward.water}、零件 +${reward.parts}、種子 +${reward.seeds}，另有燃料原料入庫。降落耗燃料 ${landingFuel} 單位（${burn.detail}），可用剩約 ${Math.floor(fuelAvailable(s))} 單位。`
        : `已降落${task.sourceName}（延後探險，物資減少），揭曉風格：${style.name}（${task.bodyDesc ?? style.desc}）已加入已探險清單。完成 ${args.size}×${args.size} 數迴可得食物 +${reward.food}、水 +${reward.water}、零件 +${reward.parts}、種子 +${reward.seeds}，另有燃料原料入庫。降落耗燃料 ${landingFuel} 單位（${burn.detail}），可用剩約 ${Math.floor(fuelAvailable(s))} 單位。`;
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
      // Fuel feedstock by body style, into its own kind for refining /
      // the engine that can burn it.
      const feedstock = feedstockReward(task.bodyStyle ?? "rocky", task.size, task.timelyLocked);
      const feedText = applyKindRecord(s, feedstock);
      upsertExplored(s, exploredFromTask(task, "探險完成", Date.now(), `數迴探險完成，取得食物 +${reward.food}、水 +${reward.water}、零件 +${reward.parts}、種子 +${reward.seeds}，燃料原料：${feedText}。`));
      pathHere(s, "exploration", `🎁 探險完成：${task.sourceName}`,
        `數迴答對領獎：食物 +${reward.food}、水 +${reward.water}、零件 +${reward.parts}、種子 +${reward.seeds}，燃料原料：${feedText}。`, "deviation", Date.now());
      s.explorationTasks = s.explorationTasks.filter((t) => t.id !== task.id);
      awardBestSkillXp(s, "mining", 8);
      awardBestSkillXp(s, "research", 4);
      s.explorationSolvedCount += 1;
      s.minigameLastAt = Date.now();
      const mins = task.startedAt ? Math.max(1, Math.round((Date.now() - task.startedAt) / 60000)) : 0;
      const message =
        `🎉 數迴完成！${task.sourceName}探險成功（${task.size}×${task.size}，用時約 ${mins} 分鐘` +
        `${task.timelyLocked ? "，即時探險加成" : "，延後探險物資減半"}${task.hintsUsed > 0 ? `，使用 ${task.hintsUsed} 次提示` : ""}${task.answerRevealed ? "，曾付物資看答案" : ""}${heroEffects(s).explorationBonus + crewEffects(s).explorationBonus > 0 ? `，英雄與採礦技能加成 +${Math.round(Math.min(0.65, heroEffects(s).explorationBonus + crewEffects(s).explorationBonus) * 100)}%` : ""}）：` +
        `食物 +${reward.food}、水 +${reward.water}、零件 +${reward.parts}、種子 +${reward.seeds}，燃料原料入庫：${feedText}（可用燃料約 ${Math.floor(fuelAvailable(s))} 單位，可再探險約 ${Math.floor(fuelAvailable(s) / TYPICAL_LANDING_FUEL)} 次）。`;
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
      pathHere(s, "hero", `🦸 ${hero.name}加入`, message, "actual", Date.now());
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
      const plantXp = awardBestSkillXp(s, "botany", 3);
      const message = `🌰 已在溫室第 ${args.plotIndex + 1} 格種下${crop.name}，約 ${crop.growDays} 個遊戲日後收成（太空溫室科技與種植技能可加速）。${plantXp ? ` ${plantXp}。` : ""}`;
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
      const bonus = (s.tech.includes("greenhouse") ? 1.25 : 1) * (1 + crewEffects(s).botanyYield);
      const harvestXp = awardBestSkillXp(s, "botany", 6);
      const food = Math.round(crop.foodYield * bonus);
      const oxygen = Math.round(crop.oxygenYield * bonus);
      s.resources.food = res(s, "food") + food;
      s.resources.oxygen = res(s, "oxygen") + oxygen;
      s.harvestCount += 1;
      let message: string;
      if (crop.regrowDays > 0) {
        plant.harvestCount += 1;
        plant.growthSec = matureSec - crop.regrowDays * 86400;
        message = `🧺 收成${crop.name}：食物 +${food}、氧氣 +${oxygen}（種植技能加成）。植株保留，約 ${crop.regrowDays} 個遊戲日後再結果。${harvestXp ? ` ${harvestXp}。` : ""}`;
      } else {
        s.resources.seeds = res(s, "seeds") + 1;
        s.greenhouse.plots[args.plotIndex] = null;
        message = `🧺 收成${crop.name}：食物 +${food}、氧氣 +${oxygen}（種植技能加成），並留種 +1 包種子，種植格已清空可再種。${harvestXp ? ` ${harvestXp}。` : ""}`;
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
      pathHere(s, "rescue", "🆘 發出求救 SOS", message, "actual", Date.now());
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
        if (s.nearbyCandidates.length === 0) runNearbyScan(s, now);
        const nearest = [...s.nearbyCandidates].sort((a, b) => a.distanceKm - b.distanceKm)[0];
        if (nearest) {
          s.nearbyCandidates = s.nearbyCandidates.filter((c) => c.id !== nearest.id);
          s.explorationTasks = [...s.explorationTasks, taskFromCandidate(s, nearest)].slice(-12);
          message = `改去附近的${nearest.sourceName}等待並尋找物資（${nearest.bearing}約 ${nearest.distanceKm.toLocaleString()} km、預估${nearest.estResource}、降落耗燃料 ${nearest.fuelCost}）：完成數迴探險可得補給與燃料原料。救援／物資艙仍會照 ETA 過來會合。`;
        } else {
          message = "附近暫時沒有可探險天體，先等下一次 AI 附近探測；救援／物資艙仍會照 ETA 抵達。";
        }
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
      if (locationId) upsertExplored(s, exploredFromDestination(locationId, "建立基地", Date.now(), `基地：${base.name}。`));
      pathHere(s, "exploration", `🏠 建立基地：${base.name}`, `在${sourceName}建立基地，之後可派物資艙競速救援。`, "actual", Date.now());
      const message = `🏠 基地建立完成：${base.name}（耗零件 30、食物 40、水 40），已標在宇宙地圖地標上。之後按求救時，基地可派物資艙與地球救援競速，先到先補給。`;
      s.lastSummary = message;
      await saveState(ctx, s);
      await addCommit(ctx, `建立基地：${base.name}`);
      ctx.invalidateQueries();
      return { ok: true, message };
    },
  }),

  steerShip: defineAction({
    description: "座艙搖桿偏航：delta 為 -1（左）到 1（右）的偏航量，耗少量燃料、稍微拉長航程，偏航靠近寶物點經過時自動取得寶物，之後自動修正回原航線；每次偏航的方向、原因（目標寶物）、燃料與結果都寫入任務紀錄與飛行路徑圖。",
    request: z.object({
      token: tokenField,
      delta: z.number().min(-1).max(1),
      targetTreasureId: z.string().max(80).optional(),
    }),
    response: z.object({
      ok: z.boolean(), message: z.string(),
      shipLateral: z.number(), fuelCost: z.number(),
      collected: z.string().nullable(),
    }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      if (s.phase !== "traveling" || !s.leg) {
        throw new Error("搖桿偏航要在航行中才能使用；停靠或尚未發射時無法偏航。");
      }
      if (s.pendingEvent) {
        throw new Error(`正在處理事件「${s.pendingEvent.title}」，先回應事件再偏航（逾時會自動繞過）。`);
      }
      const delta = clamp(args.delta, -1, 1);
      if (Math.abs(delta) < 0.05) throw new Error("搖桿偏航量太小，請往左或往右推多一點。");
      const fuelCost = Math.max(1, Math.round(Math.abs(delta) * 10 * (1 - crewEffects(s).navigationFuelDiscount)));
      awardBestSkillXp(s, "navigation", 3);
      const burn = requireFuel(s, fuelCost, "搖桿偏航");
      const treasure = s.treasures.find(
        (x) => x.status === "available" && (!args.targetTreasureId || x.id === args.targetTreasureId),
      );
      const before = s.shipLateral;
      s.shipLateral = clamp(s.shipLateral + delta, -1, 1);
      // Deviation lengthens the trip a little.
      s.leg.traveledKm = Math.max(0, s.leg.traveledKm - s.leg.distanceKm * 0.004 * Math.abs(delta));
      s.deviationCount += 1;
      const direction = delta < 0 ? "左" : "右";
      const reason = treasure
        ? `追蹤寶物點${treasure.icon}${treasure.name}（在航線${treasure.lateral < 0 ? "左" : "右"}側、航程約 ${Math.round(treasure.frac * 100)}% 處）`
        : "手動調整航線位置";
      const commits: string[] = [];
      resolveTreasurePass(s, Date.now(), commits);
      const collectedTreasure = s.treasures.find((x) => x.status === "collected" && x.resolvedAt && Date.now() - x.resolvedAt < 5000);
      const aligned = treasure && treasure.status === "available"
        ? Math.abs(s.shipLateral - treasure.lateral) <= crewEffects(s).treasureRadius
        : false;
      const message =
        `🕹 搖桿偏航：往${direction}偏航（位置 ${before.toFixed(2)} → ${s.shipLateral.toFixed(2)}），原因：${reason}，耗燃料 ${fuelCost}（${burn.detail}），航程稍微拉長，之後自動修正回原航線。` +
        (collectedTreasure
          ? ` 已取得寶物${collectedTreasure.icon}${collectedTreasure.name}（${collectedTreasure.rewardText}）！`
          : treasure && treasure.status === "available"
            ? aligned
              ? ` 已對準寶物點，經過航程 ${Math.round(treasure.frac * 100)}% 處時自動取得。`
              : ` 寶物點在${treasure.lateral < s.shipLateral ? "更左邊" : "更右邊"}，再往${treasure.lateral < s.shipLateral ? "左" : "右"}推一點。`
            : " 目前前方沒有寶物點。");
      s.lastSummary = message;
      pathHere(s, "deviation", `🕹 往${direction}偏航`,
        `偏航原因：${reason}。燃料 -${fuelCost}（${burn.detail}），位置 ${before.toFixed(2)} → ${s.shipLateral.toFixed(2)}。${collectedTreasure ? `結果：取得${collectedTreasure.name}（${collectedTreasure.rewardText}）。` : "結果：等待經過寶物點或自動修正回航線。"}`,
        "deviation", Date.now());
      await saveState(ctx, s);
      await addCommit(ctx, message);
      for (const m of commits) await addCommit(ctx, m);
      ctx.invalidateQueries();
      return {
        ok: true, message, shipLateral: s.shipLateral, fuelCost,
        collected: collectedTreasure ? collectedTreasure.name : null,
      };
    },
  }),

  setBeamColor: defineAction({
    description: "相容保留（已停用）：座艙光束顏色已改為依選擇的武器與研發進度自動分配（雷射藍→紫→金、飛彈紅→金→紫、氣功波金→紅→藍，最高階七彩），不需也不能手動設定；呼叫只回報說明，不改變任務狀態。",
    request: z.object({ token: tokenField, colorId: z.string().min(1).max(20) }),
    response: z.object({ ok: z.boolean(), message: z.string(), beamColor: z.string() }),
    async handler(ctx, args) {
      await requireControl(ctx, args.token);
      const s = await tick(ctx);
      const color = BEAM_COLORS.find((c) => c.id === args.colorId);
      if (!color) throw new Error("找不到這個光束顏色。");
      // No-op for backward compatibility: color now follows the selected
      // weapon and research stage automatically; legacy saved value stays
      // untouched and ignored, mission never resets.
      const message = "光束顏色已改為依選擇的武器與研發進度自動分配（隨研發新科技換色，最高階七彩），不需手動設定。";
      return { ok: true, message, beamColor: s.beamColor };
    },
  }),

  fireLaser: defineAction({
    description:
      "座艙武器射擊：對外星飛船／外星生物的移動弱點開火（x、y 為座艙畫面 0–1 座標，weapon 選 laser 雷射或 missile 飛彈，省略時沿用舊行為：有雷射用雷射、否則用飛彈）。雷射需研發雷射武器、每發耗電力 5、冷卻 0.8 秒、連發低傷；飛彈每發耗 1 枚、冷卻 2.5 秒、高傷且命中半徑較寬，研發飛彈發射系統再提升。命中弱點核心獎勵最高、擦傷船身有少量傷害、未命中遭反擊（防護罩／裝甲／雷神減少反擊傷害）。敵方有血量，擊毀得獎勵；彈藥與電力由伺服器驗證扣除、不會負數；逾時事件自動繞過不卡航行。回報 weapon、tier、damage、enemyHp、shotsLeft、cooldownMs 與剩餘彈藥。",
    request: z.object({
      token: tokenField,
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
      weapon: z.enum(["laser", "missile", "ki"]).optional(),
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
      if ((weaponId === "laser" || weaponId === "ki") && !hasLaser) {
        throw new Error(`尚未研發雷射武器，無法使用${weapon.name}；請改用飛彈，或回主畫面研發雷射武器。`);
      }
      const ammoBefore = res(s, weapon.ammoResource);
      if (ammoBefore < weapon.ammoCost) {
        throw new Error(
          weaponId !== "missile"
            ? `電力不足，${weapon.name}發射需要 ${weapon.ammoCost} 單位電力（目前 ${Math.floor(ammoBefore)}）。`
            : `飛彈已用完（剩 0 枚），無法發射；${hasLaser ? "請改用雷射炮" : "也尚未研發雷射武器，只能逃跑、繞行或付物資引開對方"}。`,
        );
      }
      if (ev.cooldownUntil && now < ev.cooldownUntil) {
        throw new Error(`武器冷卻中，還需 ${((ev.cooldownUntil - now) / 1000).toFixed(1)} 秒才能再發射。`);
      }
      s.resources[weapon.ammoResource] = Math.max(0, ammoBefore - weapon.ammoCost);
      const weaponFx = crewEffects(s);
      const effectiveCooldownMs = Math.round(weapon.cooldownMs * (1 - weaponFx.weaponCooldownDiscount));
      ev.cooldownUntil = now + effectiveCooldownMs;
      ev.shotsLeft = Math.max(0, (ev.shotsLeft ?? 8) - 1);

      const missileSys = s.tech.includes("missileSys");
      const radius = weapon.radius + (weaponId === "missile" && missileSys ? 0.05 : 0) + weaponFx.weaponRadius;
      const bodyRadius = weapon.bodyRadius + (weaponId === "missile" && missileSys ? 0.04 : 0) + weaponFx.weaponRadius;
      const wp = weakPointAtTime(ev, now);
      const dist = Math.hypot(args.x - wp.x, args.y - wp.y);
      const enemy = ev.enemyName ?? "外星目標";
      const tier: "critical" | "weak" | "graze" | "miss" =
        dist <= 0.05 ? "critical" : dist <= radius ? "weak" : dist <= bodyRadius ? "graze" : "miss";
      const sysBonus = weaponId === "missile" && missileSys ? 15 : 0;
      const baseDamage =
        tier === "critical" ? weapon.damageCritical + sysBonus
        : tier === "weak" ? weapon.damageWeak + sysBonus
        : tier === "graze" ? weapon.damageGraze + Math.round(sysBonus / 2)
        : 0;
      const damage = Math.round(baseDamage * (1 + weaponFx.weaponDamage));
      if (tier !== "miss") awardBestSkillXp(s, "weapons", tier === "critical" ? 8 : 5);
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
        cooldownMs: effectiveCooldownMs,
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
