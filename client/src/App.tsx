import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";
import { ExplorationPanel, HeroIcon, heroFactors } from "./gamePanels";
import { FuelPanel, FuelSummary } from "./fuelPanels";
import { SurvivalPanel, drawPlanet } from "./survivalPanels";
import { CockpitScreen } from "./cockpit";
import { LoungeScene } from "./lounge";
import { friendlyError } from "./errorText";
import {
  CrewAvatar, CrewPhotoFloat, CrewProfileCard, CrewSkillChips, TeamSkillSummary,
  crewNickname, crewSkillEffects, findCrewByAnyName,
} from "./crewProfiles";

type Data = ApiResponse<typeof api, "getState">;
type State = Data["state"];
type Catalog = Data["catalog"];

const RESOURCE_LABELS: Record<string, string> = {
  food: "食物", water: "飲用水", oxygen: "氧氣", power: "電力",
  kerosene: "汽油／煤油", methane: "甲烷／瓦斯", lox: "液氧", xenon: "氙／氬推進劑",
  waste: "有機廢棄物", crude: "原油類原料",
  medicine: "醫療", parts: "零件", seeds: "種子", drill: "採礦鑽頭",
  armorplate: "裝甲板", laserparts: "雷射組件", missiles: "飛彈",
  comms: "通訊陣列", books: "娛樂書籍",
};
const ELEMENT_LABELS: Record<string, string> = {
  he3: "氦-3", rareMetal: "稀有金屬", iron: "鐵礦", hydrogen: "液氫",
  ice: "水冰", antimatter: "反物質", exotic: "奇異物質",
};
// Cabin display metadata: unit, a reference stock level for the bar, and
// daily consumption (mirrors the server's advance() rates) so the panel can
// show remaining ratio and estimated days left, not just a raw number.
const RESOURCE_META: Record<string, { unit: string; ref: number; perDay?: (crew: number, tech: string[]) => number }> = {
  food: { unit: "公斤", ref: 240, perDay: (n, tech) => n * (tech.includes("greenhouse") ? 0.45 : 0.9) },
  water: { unit: "公升", ref: 400, perDay: (n, tech) => n * 2.2 * (tech.includes("recycler") ? 0.5 : 1) },
  oxygen: { unit: "公斤", ref: 200, perDay: (n, tech) => n * 0.84 * (tech.includes("recycler") ? 0.5 : 1) },
  kerosene: { unit: "單位", ref: 200 },
  methane: { unit: "單位", ref: 200 },
  lox: { unit: "單位", ref: 150 },
  xenon: { unit: "單位", ref: 300 },
  waste: { unit: "單位", ref: 120 },
  crude: { unit: "單位", ref: 100 },
  power: { unit: "單位", ref: 180 },
  medicine: { unit: "單位", ref: 20 },
  parts: { unit: "單位", ref: 60 },
  seeds: { unit: "包", ref: 10 },
  drill: { unit: "組", ref: 6 },
  armorplate: { unit: "片", ref: 12 },
  laserparts: { unit: "組", ref: 8 },
  missiles: { unit: "枚", ref: 12 },
  comms: { unit: "組", ref: 6 },
  books: { unit: "箱", ref: 10 },
};
const ACTIVITIES = ["在溫室澆水", "檢修引擎", "做體能訓練", "寫任務日誌", "觀測星圖", "準備餐點", "在睡眠艙休息", "校準通訊陣列", "練習太空漫步", "下棋放鬆"];

function fmtKm(km: number): string {
  if (km >= 9.46e12) return `${(km / 9.46e12).toLocaleString(undefined, { maximumFractionDigits: 2 })} 光年`;
  if (km >= 1e8) return `${(km / 1e8).toFixed(2)} 億 km`;
  if (km >= 1e4) return `${(km / 1e4).toFixed(1)} 萬 km`;
  return `${Math.round(km).toLocaleString()} km`;
}
function fmtDuration(sec: number): string {
  if (sec < 3600) return `${Math.max(1, Math.round(sec / 60))} 分鐘`;
  if (sec < 86400 * 2) return `${(sec / 3600).toFixed(1)} 小時`;
  if (sec < 86400 * 730) return `${(sec / 86400).toFixed(1)} 天`;
  return `${(sec / 86400 / 365.25).toFixed(2)} 年`;
}
function fmtClock(date: Date, tz: string): string {
  return new Intl.DateTimeFormat("zh-TW", {
    timeZone: tz, month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).format(date);
}
function fmtDateTime(ms: number): string {
  return new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(ms));
}

// ---------------------------------------------------------- crew OS panel
// Dialogue generated outside the artifact by different Ollama models on the
// owner's VM (each model voices a crew member, riffing on the mission log)
// and appended via the appendCrewOs action. Newest first; funny / argument /
// important entries also land in the mission log as 船員 OS 精選 for review.

type CrewOsEntry = Data["crewOs"][number];
const CREW_OS_TAGS: Record<CrewOsEntry["tag"], { label: string; className: string }> = {
  normal: { label: "一般", className: "border-[var(--border)] text-[var(--dim)]" },
  funny: { label: "😂 好笑", className: "border-[var(--gold)] text-[var(--gold)]" },
  argument: { label: "🔥 吵架", className: "border-[var(--red)] text-[var(--red)]" },
  important: { label: "⭐ 重要", className: "border-[var(--orange)] text-[var(--orange)]" },
};

function CrewOsPanel({ entries, state, catalog }: { entries: CrewOsEntry[]; state: State; catalog: Catalog }) {
  return (
    <div className="mt-3">
      <h3 className="pixel-font font-bold">
        💬 船員 OS（近期對話{entries.length > 0 ? `・最近 ${entries.length} 筆` : ""}）
      </h3>
      <p className="mt-0.5 text-xs text-[var(--dim)]">
        llama／不同 AI 模型扮演船員（暱稱為主名、旁邊是明星原名，與任務日誌一致），依個性、專業技能與任務紀錄對話：會互相教學提升技能，也會分享地球演員與 K-pop 笑話；好笑／吵架／重要的會同步進任務紀錄「船員 OS 精選」。
      </p>
      {entries.length === 0 ? (
        <p className="mt-2 rounded border-2 border-dashed border-[var(--border)] px-3 py-3 text-sm text-[var(--dim)]">
          船員 OS 還沒開始對話。AI 模型依任務紀錄產生對話後，會自動出現在這裡。
        </p>
      ) : (
        <ul
          className="mt-2 max-h-[360px] space-y-2 overflow-y-auto pr-1"
          aria-label="船員 OS 近期對話（可捲動）"
          tabIndex={0}
        >
          {entries.map((e) => {
            const tag = CREW_OS_TAGS[e.tag];
            const speaker = findCrewByAnyName(state, e.crewName);
            const lessonSkill = e.skillLesson
              ? catalog.crewSkills.find((x) => x.id === e.skillLesson?.skillId)
              : undefined;
            return (
              <li key={e.id} className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-3 py-2">
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                  {speaker && <CrewAvatar crew={speaker} size={28} dead={speaker.alive === false} />}
                  <span className="font-bold">{speaker ? crewNickname(speaker) : e.crewName}</span>
                  {speaker?.starName && speaker.starName !== crewNickname(speaker) && (
                    <span className="text-[var(--dim)]">· {speaker.starName}</span>
                  )}
                  <span className="text-[var(--gold)]">{speaker?.role ?? e.role}</span>
                  {e.skillLesson && (
                    <span className="rounded border-2 border-[var(--accent)] px-1.5 py-0.5 text-[11px] font-bold text-[var(--accent)]">
                      🎓 技能教學：{lessonSkill?.icon ?? "⭐"}{lessonSkill?.name ?? e.skillLesson.skillId}
                      {" "}經驗 +{e.skillLesson.xpAwarded ?? e.skillLesson.xp}
                      {e.skillLesson.studentLevel ? `（Lv${e.skillLesson.studentLevel}）` : ""}
                    </span>
                  )}
                  <span className="pixel-font rounded border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5 text-[11px] text-[var(--dim)]">
                    {e.model}
                  </span>
                  {e.tag !== "normal" && (
                    <span className={`rounded border-2 px-1.5 py-0.5 text-[11px] font-bold ${tag.className}`}>
                      {tag.label}
                    </span>
                  )}
                  <span className="pixel-font ml-auto text-[11px] text-[var(--dim)]">{fmtDateTime(e.createdAt)}</span>
                </p>
                <p className="mt-1 text-sm leading-relaxed">{e.text}</p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ----------------------------------------------------------- mission log
// Fixed-height scroll area with week/month folding so a long mission stays
// reviewable: newest group open by default, older groups collapsed.

type Commit = Data["commits"][number];

function taipeiYmd(ms: number): { y: number; m: number; d: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { y: get("year"), m: get("month"), d: get("day") };
}
const fmtYmd = (y: number, m: number, d: number) => `${y}/${String(m).padStart(2, "0")}/${String(d).padStart(2, "0")}`;

function groupCommits(commits: Commit[], mode: "week" | "month"): { key: string; label: string; items: Commit[] }[] {
  const sorted = [...commits].sort((a, b) => b.createdAt - a.createdAt);
  const groups = new Map<string, { key: string; label: string; items: Commit[] }>();
  for (const c of sorted) {
    const { y, m, d } = taipeiYmd(c.createdAt);
    let key: string;
    let label: string;
    if (mode === "month") {
      key = `${y}-${String(m).padStart(2, "0")}`;
      label = `${y} 年 ${m} 月`;
    } else {
      // Monday-start week in Taipei dates.
      const date = new Date(Date.UTC(y, m - 1, d));
      const monday = new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * 86_400_000);
      const sunday = new Date(monday.getTime() + 6 * 86_400_000);
      key = monday.toISOString().slice(0, 10);
      label = `${fmtYmd(monday.getUTCFullYear(), monday.getUTCMonth() + 1, monday.getUTCDate())} – ${fmtYmd(sunday.getUTCFullYear(), sunday.getUTCMonth() + 1, sunday.getUTCDate())} 週`;
    }
    const group = groups.get(key) ?? { key, label, items: [] };
    group.items.push(c);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function MissionLog({ commits }: { commits: Commit[] }) {
  const [mode, setMode] = useState<"week" | "month">("week");
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const groups = useMemo(() => groupCommits(commits, mode), [commits, mode]);
  return (
    <section aria-label="任務紀錄" className="block-panel mt-3 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="pixel-font text-lg font-bold">
          📜 任務紀錄 <span className="text-sm font-normal text-[var(--dim)]">git log・main 單一線程（只有一條任務線，不分叉）</span>
        </h2>
        <div className="ml-auto flex gap-2" role="group" aria-label="任務紀錄摺疊方式">
          <button
            type="button"
            aria-pressed={mode === "week"}
            className={`block-btn px-3 py-1.5 text-sm ${mode === "week" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface2)]"}`}
            onClick={() => setMode("week")}
          >
            依週摺疊
          </button>
          <button
            type="button"
            aria-pressed={mode === "month"}
            className={`block-btn px-3 py-1.5 text-sm ${mode === "month" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface2)]"}`}
            onClick={() => setMode("month")}
          >
            依月摺疊
          </button>
        </div>
      </div>
      {commits.length === 0 ? (
        <p className="mt-1 text-sm text-[var(--dim)]">尚無紀錄。發射後，每個重要決定都會在這裡留下一筆 commit。</p>
      ) : (
        <div
          className="mt-2 max-h-[440px] overflow-y-auto pr-1"
          aria-label="任務紀錄捲動區（可往下捲）"
          tabIndex={0}
        >
          {groups.map((group, gi) => {
            const open = openGroups[`${mode}:${group.key}`] ?? gi === 0;
            return (
              <div key={group.key} className="mb-2">
                <button
                  type="button"
                  aria-expanded={open}
                  aria-label={`${open ? "摺疊" : "展開"} ${group.label} 的任務紀錄（${group.items.length} 筆）`}
                  className="block-btn flex w-full items-center gap-2 bg-[var(--surface2)] px-3 py-1.5 text-left text-sm"
                  onClick={() =>
                    setOpenGroups((prev) => ({ ...prev, [`${mode}:${group.key}`]: !open }))
                  }
                >
                  <span aria-hidden>{open ? "▾" : "▸"}</span>
                  <span className="pixel-font font-bold">{group.label}</span>
                  <span className="text-[var(--dim)]">{group.items.length} 筆</span>
                </button>
                {open && (
                  <ol className="pixel-font mt-1 space-y-1 pl-2 text-sm">
                    {group.items.map((c) => (
                      <li key={c.hash + c.createdAt} className="flex flex-wrap gap-x-2">
                        <span className="text-[var(--gold)]">{c.hash}</span>
                        <span className="text-[var(--dim)]">{fmtDateTime(c.createdAt)}</span>
                        <span className="min-w-0 flex-1">{c.message}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------- map layers

type Body = { name: string; color: string; size: number; frac: number; angle: number; diameterKm?: number; ring?: "strong" | "faint" };
// Nine logarithmic map layers ported from the original static game
// (yu-zhou-ren-wu-you-xi): Earth/Moon -> inner/outer solar system ->
// heliosphere/Oort cloud -> nearby stars -> Milky Way -> Local Group ->
// Laniakea supercluster -> observable universe. Log scale, not to scale.
type Layer = { name: string; short: string; scale: string; ruler: string; desc: string; maxKm: number; center: string; centerColor: string; bodies: Body[] };
const LAYERS: Layer[] = [
  {
    name: "地球與月球", short: "地球月球", scale: "約 40 萬 km", ruler: "384,400 km", maxKm: 6e5, center: "地球・台北", centerColor: "#4da3ff",
    desc: "台北在地球表面，月球繞地球運行。這是任務的第一站。",
    bodies: [
      { name: "月球", color: "#cfd6e4", size: 9, frac: 0.72, angle: -0.7, diameterKm: 3474 },
      { name: "太空站", color: "#ffd28f", size: 4, frac: 0.3, angle: 2.4 },
    ],
  },
  {
    name: "內太陽系", short: "內太陽系", scale: "約 5 億 km", ruler: "1 AU ≈ 1.5 億 km", maxKm: 5e8, center: "太陽", centerColor: "#ffd23c",
    desc: "水星、金星、地球、火星，與火星—木星之間的小行星帶（黃帶區）。目前月球 → 火星就在這一層。",
    bodies: [
      { name: "水星", color: "#b8a89a", size: 5, frac: 0.34, angle: 0.6, diameterKm: 4879 },
      { name: "金星", color: "#e8c88a", size: 7, frac: 0.46, angle: 2.2, diameterKm: 12104 },
      { name: "地球", color: "#4da3ff", size: 7, frac: 0.56, angle: -0.7, diameterKm: 12742 },
      { name: "火星", color: "#ff7a4d", size: 6, frac: 0.68, angle: -1.6, diameterKm: 6779 },
      { name: "黃帶區", color: "#f2c94c", size: 5, frac: 0.84, angle: -0.2 },
    ],
  },
  {
    name: "外太陽系", short: "外太陽系", scale: "約 100 億 km", ruler: "10 AU", maxKm: 8e9, center: "太陽", centerColor: "#ffd23c",
    desc: "木星、土星、天王星、海王星、冥王星與古柏帶。",
    bodies: [
      { name: "地球", color: "#4da3ff", size: 5, frac: 0.42, angle: -0.7, diameterKm: 12742 },
      { name: "黃帶區", color: "#f2c94c", size: 5, frac: 0.55, angle: -0.2 },
      { name: "木星", color: "#e0a878", size: 12, frac: 0.66, angle: 1.1, diameterKm: 139820, ring: "faint" },
      { name: "土星", color: "#e8d29a", size: 10, frac: 0.76, angle: 2.6, diameterKm: 116460, ring: "strong" },
      { name: "天王星", color: "#8fd8e8", size: 8, frac: 0.86, angle: -2.4, diameterKm: 50724, ring: "faint" },
      { name: "海王星", color: "#5a7dff", size: 8, frac: 0.92, angle: 0.2, diameterKm: 49244, ring: "faint" },
      { name: "冥王星", color: "#c9b8a8", size: 4, frac: 0.94, angle: 0.85, diameterKm: 2377 },
      { name: "古柏帶", color: "#b8e8f2", size: 5, frac: 0.97, angle: -1.2 },
    ],
  },
  {
    name: "日球層與歐特雲", short: "歐特雲", scale: "約 0.03–3.2 光年（推測）", ruler: "1 光年", maxKm: 2e13, center: "太陽", centerColor: "#ffd23c",
    desc: "太陽風吹出的日球層之外，是推測中的歐特雲彗星殼；整個太陽系在這層縮成太陽旁的一個小點。",
    bodies: [
      { name: "古柏帶", color: "#b8e8f2", size: 6, frac: 0.52, angle: -1.2 },
      { name: "日球層頂", color: "#7ee8a2", size: 5, frac: 0.66, angle: 0.9 },
      { name: "歐特雲", color: "#b8c8ff", size: 7, frac: 0.94, angle: -0.5 },
    ],
  },
  {
    name: "鄰近恆星", short: "鄰近恆星", scale: "約 30 光年", ruler: "4.24 光年（比鄰星）", maxKm: 1.2e14, center: "太陽", centerColor: "#ffd23c",
    desc: "比鄰星（4.24 光年）、天狼星（8.6 光年）、織女星（25 光年）。比鄰星可選為航向目的地。",
    bodies: [
      { name: "比鄰星", color: "#ff9a8a", size: 7, frac: 0.62, angle: -0.9 },
      { name: "半人馬座 α", color: "#ffe9a8", size: 8, frac: 0.66, angle: -0.55 },
      { name: "巴納德星", color: "#ffb3e2", size: 6, frac: 0.74, angle: 1.8 },
      { name: "天狼星", color: "#cfe4ff", size: 9, frac: 0.92, angle: 2.7 },
      { name: "織女星", color: "#dfeaf8", size: 8, frac: 0.95, angle: 0.6 },
    ],
  },
  {
    name: "銀河系", short: "🌌 銀河系", scale: "直徑約 10 萬光年", ruler: "1 萬光年", maxKm: 9.5e17, center: "銀心（人馬座 A*）", centerColor: "#ffe9a8",
    desc: "棒旋星系：太陽位在獵戶臂，銀心是超大質量黑洞人馬座 A*（約 2.6 萬光年，可選為航向目的地）。火箭目前在太陽系位置。",
    bodies: [
      { name: "太陽（獵戶臂）", color: "#ffd23c", size: 6, frac: 0.55, angle: -0.8 },
      { name: "英仙臂", color: "#8fd8e8", size: 5, frac: 0.78, angle: 0.7 },
      { name: "人馬臂", color: "#ffd28f", size: 5, frac: 0.62, angle: 1.7 },
      { name: "矩尺臂", color: "#c3a6ff", size: 5, frac: 0.7, angle: 2.5 },
    ],
  },
  {
    name: "本星系群", short: "🌌 本星系群", scale: "約 1,000 萬光年", ruler: "250 萬光年（仙女座）", maxKm: 9.5e19, center: "銀河系", centerColor: "#cfe4ff",
    desc: "約 80 個星系：銀河系、仙女座星系（約 250 萬光年）、三角座星系與大小麥哲倫雲。火箭在銀河系裡。",
    bodies: [
      { name: "仙女座星系", color: "#ffb3e2", size: 11, frac: 0.58, angle: -0.6 },
      { name: "三角座星系", color: "#8fd8e8", size: 8, frac: 0.72, angle: 0.4 },
      { name: "大麥哲倫雲", color: "#7ee8a2", size: 6, frac: 0.4, angle: 2.2 },
      { name: "小麥哲倫雲", color: "#ffe9b0", size: 5, frac: 0.5, angle: 2.75 },
    ],
  },
  {
    name: "拉尼亞凱亞超星系團", short: "🌌 超星系團", scale: "約 5 億光年", ruler: "1 億光年", maxKm: 4.7e21, center: "本星系群", centerColor: "#cfe4ff",
    desc: "包含室女座超星系團在內的巨大星系結構，我們只是其中一員；星系正被巨引源方向拉動。",
    bodies: [
      { name: "室女座星系團", color: "#ffd28f", size: 10, frac: 0.55, angle: -0.4 },
      { name: "巨引源", color: "#ff9a8a", size: 9, frac: 0.85, angle: 1.2 },
      { name: "長蛇座星系團", color: "#e8c5ff", size: 8, frac: 0.7, angle: 2.4 },
      { name: "半人馬座星系團", color: "#ffe9b0", size: 8, frac: 0.78, angle: 0.15 },
      { name: "孔雀-印第安座超星系團", color: "#9fe8c9", size: 8, frac: 0.66, angle: -2.2 },
    ],
  },
  {
    name: "可觀測宇宙", short: "🌌 可觀測宇宙", scale: "直徑約 930 億光年", ruler: "100 億光年", maxKm: 8.8e23, center: "我們的位置", centerColor: "#5fc94e",
    desc: "粒子視界以內能被我們看到的範圍，邊緣是宇宙微波背景。邊界外未知——這不是宇宙的全部。",
    bodies: [
      { name: "拉尼亞凱亞", color: "#ffd28f", size: 8, frac: 0.42, angle: -0.4 },
      { name: "宇宙微波背景邊界", color: "#b8c8ff", size: 6, frac: 0.97, angle: 2.8 },
    ],
  },
];

// Tappable galaxy-scale landmarks (scene:<name> info bubbles).
const SCENE_INFO: Record<string, string[]> = {
  "日球層頂": ["太陽風與星際介質交界，航海家 1 號已穿越，距太陽約 120 AU。"],
  "半人馬座 α": ["離太陽最近的恆星系統（約 4.37 光年），比鄰星是它的伴星。"],
  "巴納德星": ["紅矮星，約 6 光年，是自行速度最快的恆星。"],
  "天狼星": ["夜空最亮的恆星，約 8.6 光年，有一顆白矮星伴星天狼星 B。"],
  "織女星": ["天琴座主星，約 25 光年，曾是北極星，未來還會再當一次。"],
  "太陽（獵戶臂）": ["我們的位置：太陽在銀河系獵戶臂（本地臂）上，距銀心約 2.6 萬光年，繞銀心一圈約 2.3 億年。火箭目前就在太陽系內。"],
  "英仙臂": ["銀河系主要旋臂之一，在獵戶臂外側。"],
  "人馬臂": ["銀河系主要旋臂之一，在獵戶臂內側、朝銀心方向。"],
  "矩尺臂": ["銀河系內側旋臂，靠近銀心棒狀結構。"],
  "銀河系（我們）": ["棒旋星系，直徑約 10 萬光年，約 1,000–4,000 億顆恆星。火箭在其中的太陽系。"],
  "仙女座星系": ["本星系群最大星系，距我們約 250 萬光年，正朝銀河系靠近，約 45 億年後可能合併。"],
  "三角座星系": ["本星系群第三大星系，距我們約 273 萬光年。"],
  "大麥哲倫雲": ["銀河系的衛星星系，距我們約 16 萬光年。"],
  "小麥哲倫雲": ["銀河系的衛星星系，距我們約 20 萬光年。"],
  "本星系群（我們）": ["約 80 個星系組成的星系群，銀河系與仙女座是其中最大的兩個。火箭在銀河系裡。"],
  "室女座星系團": ["距我們約 5,400 萬光年，約 1,300 個星系，是拉尼亞凱亞的核心之一。"],
  "巨引源": ["拉尼亞凱亞深處的引力異常區，周圍星系正被它拉動。"],
  "長蛇座星系團": ["拉尼亞凱亞內的星系團之一。"],
  "半人馬座星系團": ["拉尼亞凱亞內的星系團之一，靠近巨引源方向。"],
  "孔雀-印第安座超星系團": ["我們所屬的超星系團結構，本星系群在它的邊緣。"],
  "拉尼亞凱亞": ["我們所屬的超星系團，約 5 億光年寬，含約 10 萬個星系。"],
  "宇宙微波背景邊界": ["粒子視界：約 138 億年前大霹靂留下的微波背景輻射（2.7K）。可觀測宇宙直徑約 930 億光年，邊界外未知。"],
};

function pixelCircle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  const step = Math.max(2, Math.round(r / 4));
  ctx.fillStyle = color;
  for (let dy = -r; dy <= r; dy += step) {
    for (let dx = -r; dx <= r; dx += step) {
      if (dx * dx + dy * dy <= r * r) ctx.fillRect(x + dx - step / 2, y + dy - step / 2, step, step);
    }
  }
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  ctx.fillRect(x - r * 0.45, y - r * 0.55, step, step);
}


// ---- galaxy-scale scene drawing (ported from the original static game) ----
function seededRand(seed: number) {
  let v = seed % 2147483648;
  if (v <= 0) v += 2147483647;
  return () => {
    v = (v * 1103515245 + 12345) % 2147483648;
    return v / 2147483648;
  };
}
function mapLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color = "#dbe6ff", bold = false) {
  ctx.font = `${bold ? "bold " : ""}11px 'Noto Sans TC', sans-serif`;
  ctx.textAlign = "center";
  const w = ctx.measureText(text).width;
  ctx.fillStyle = "rgba(2,6,16,0.82)";
  ctx.fillRect(x - w / 2 - 3, y - 11, w + 6, 16);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y + 1);
}
// Pixel spiral galaxy: 4 arms of star dots, warm core, tilted disk.
function drawSpiralGalaxy(
  ctx: CanvasRenderingContext2D, x: number, y: number, r: number,
  seed: number, tilt = 0.72, armColor = "rgba(210,228,255,0.85)",
) {
  const rnd = seededRand(seed);
  for (let arm = 0; arm < 4; arm++) {
    for (let i = 0; i < 300; i++) {
      const t = Math.pow(rnd(), 0.75);
      const ang = (arm * Math.PI) / 2 + t * 2.6 + (rnd() - 0.5) * 0.5;
      const rad = t * r;
      ctx.fillStyle = t < 0.18 ? "rgba(255,220,160,0.95)" : rnd() < 0.25 ? "rgba(150,190,255,0.9)" : armColor;
      const sz = t < 0.15 ? 3 : 2;
      ctx.fillRect(x + Math.cos(ang) * rad, y + Math.sin(ang) * rad * tilt, sz, sz);
    }
  }
  // central bar + bright core
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.5);
  ctx.fillStyle = "rgba(255,217,160,0.35)";
  ctx.fillRect(-r * 0.3, -r * 0.05, r * 0.6, r * 0.1);
  ctx.restore();
  pixelCircle(ctx, x, y, Math.max(5, r * 0.09), "#ffd76a");
}
// Loose cluster of galaxy dots (supercluster / dwarf galaxy).
function drawCluster(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, seed: number, count = 170) {
  const rnd = seededRand(seed);
  for (let i = 0; i < count; i++) {
    const ang = rnd() * Math.PI * 2;
    const rad = Math.pow(rnd(), 0.6) * r;
    ctx.globalAlpha = 0.2 + rnd() * 0.75;
    ctx.fillStyle = color;
    ctx.fillRect(x + Math.cos(ang) * rad, y + Math.sin(ang) * rad * 0.8, 2.5, 2.5);
  }
  ctx.globalAlpha = 1;
}

function drawRocket(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, flame: boolean) {
  const px = (dx: number, dy: number, w: number, h: number, c: string) => {
    ctx.fillStyle = c;
    ctx.fillRect(x + dx * s, y + dy * s, w * s, h * s);
  };
  px(-1, -6, 2, 2, "#ff5252"); // nose
  px(-2, -4, 4, 6, "#e8eefc"); // body
  px(-1, -3, 2, 2, "#4da3ff"); // window
  px(-4, 0, 2, 3, "#ff8a3c"); // fins
  px(2, 0, 2, 3, "#ff8a3c");
  px(-2, 2, 4, 1, "#93a4c8");
  if (flame) {
    px(-1, 3, 2, 3, "#ffd23c");
    px(-0.5, 6, 1, 2, "#ff8a3c");
  }
}

// Destination anchors per map layer, in the same polar space as LAYERS
// bodies (frac of the layer radius, angle). The rocket is always drawn at
// its destination's anchor — at Earth it sits on the Earth marker, never
// near the Sun — and interpolates anchor-to-anchor while traveling.
const DEST_ANCHORS: Record<string, { frac: number; angle: number }>[] = [
  // 0 地球與月球 (center: 地球・台北)
  { earth: { frac: 0, angle: -0.7 }, moon: { frac: 0.72, angle: -0.7 }, mars: { frac: 0.97, angle: -1.6 }, belt: { frac: 0.97, angle: -0.2 }, jupiter: { frac: 0.97, angle: 1.1 }, saturn: { frac: 0.97, angle: 2.6 }, kuiper: { frac: 0.97, angle: -1.2 }, oort: { frac: 0.97, angle: -0.5 }, proxima: { frac: 0.97, angle: -0.9 }, galactic: { frac: 0.97, angle: -0.8 } },
  // 1 內太陽系 (center: 太陽) — Earth body is frac .56 angle -.7; Moon hugs Earth
  { earth: { frac: 0.56, angle: -0.7 }, moon: { frac: 0.6, angle: -0.58 }, mars: { frac: 0.68, angle: -1.6 }, belt: { frac: 0.84, angle: -0.2 }, jupiter: { frac: 0.97, angle: 1.1 }, saturn: { frac: 0.97, angle: 2.6 }, kuiper: { frac: 0.97, angle: -1.2 }, oort: { frac: 0.97, angle: -0.5 }, proxima: { frac: 0.97, angle: -0.9 }, galactic: { frac: 0.97, angle: -0.8 } },
  // 2 外太陽系 (center: 太陽)
  { earth: { frac: 0.42, angle: -0.7 }, moon: { frac: 0.45, angle: -0.6 }, mars: { frac: 0.5, angle: -1.6 }, belt: { frac: 0.55, angle: -0.2 }, jupiter: { frac: 0.66, angle: 1.1 }, saturn: { frac: 0.76, angle: 2.6 }, kuiper: { frac: 0.97, angle: -1.2 }, oort: { frac: 0.97, angle: -0.5 }, proxima: { frac: 0.97, angle: -0.9 }, galactic: { frac: 0.97, angle: -0.8 } },
  // 3 日球層與歐特雲 (center: 太陽; whole inner system is a dot near the Sun)
  { earth: { frac: 0.14, angle: -0.7 }, moon: { frac: 0.15, angle: -0.6 }, mars: { frac: 0.16, angle: -1.6 }, belt: { frac: 0.18, angle: -0.2 }, jupiter: { frac: 0.22, angle: 1.1 }, saturn: { frac: 0.26, angle: 2.6 }, kuiper: { frac: 0.52, angle: -1.2 }, oort: { frac: 0.94, angle: -0.5 }, proxima: { frac: 0.97, angle: -0.9 }, galactic: { frac: 0.97, angle: -0.8 } },
  // 4 鄰近恆星 (center: 太陽)
  { earth: { frac: 0.12, angle: -0.7 }, moon: { frac: 0.13, angle: -0.6 }, mars: { frac: 0.14, angle: -1.6 }, belt: { frac: 0.15, angle: -0.2 }, jupiter: { frac: 0.17, angle: 1.1 }, saturn: { frac: 0.19, angle: 2.6 }, kuiper: { frac: 0.24, angle: -1.2 }, oort: { frac: 0.42, angle: -0.5 }, proxima: { frac: 0.62, angle: -0.9 }, galactic: { frac: 0.97, angle: -0.8 } },
  // 5 銀河系 (center: 銀心; Sun/Earth on the Orion arm)
  { earth: { frac: 0.57, angle: -0.74 }, moon: { frac: 0.575, angle: -0.72 }, mars: { frac: 0.58, angle: -0.78 }, belt: { frac: 0.585, angle: -0.7 }, jupiter: { frac: 0.59, angle: -0.68 }, saturn: { frac: 0.595, angle: -0.66 }, kuiper: { frac: 0.6, angle: -0.64 }, oort: { frac: 0.61, angle: -0.62 }, proxima: { frac: 0.62, angle: -0.9 }, galactic: { frac: 0, angle: -0.8 } },
  // 6 本星系群 (center: 銀河系)
  { earth: { frac: 0.1, angle: -0.74 }, moon: { frac: 0.105, angle: -0.72 }, mars: { frac: 0.11, angle: -0.78 }, belt: { frac: 0.115, angle: -0.7 }, jupiter: { frac: 0.12, angle: -0.68 }, saturn: { frac: 0.125, angle: -0.66 }, kuiper: { frac: 0.13, angle: -0.64 }, oort: { frac: 0.135, angle: -0.62 }, proxima: { frac: 0.14, angle: -0.9 }, galactic: { frac: 0.06, angle: -0.8 } },
  // 7 拉尼亞凱亞 (center: 本星系群)
  { earth: { frac: 0.08, angle: -0.74 }, moon: { frac: 0.085, angle: -0.72 }, mars: { frac: 0.09, angle: -0.78 }, belt: { frac: 0.095, angle: -0.7 }, jupiter: { frac: 0.1, angle: -0.68 }, saturn: { frac: 0.105, angle: -0.66 }, kuiper: { frac: 0.11, angle: -0.64 }, oort: { frac: 0.115, angle: -0.62 }, proxima: { frac: 0.12, angle: -0.9 }, galactic: { frac: 0.05, angle: -0.8 } },
  // 8 可觀測宇宙 (center: 我們的位置)
  { earth: { frac: 0.07, angle: -0.74 }, moon: { frac: 0.075, angle: -0.72 }, mars: { frac: 0.08, angle: -0.78 }, belt: { frac: 0.085, angle: -0.7 }, jupiter: { frac: 0.09, angle: -0.68 }, saturn: { frac: 0.095, angle: -0.66 }, kuiper: { frac: 0.1, angle: -0.64 }, oort: { frac: 0.105, angle: -0.62 }, proxima: { frac: 0.11, angle: -0.9 }, galactic: { frac: 0.04, angle: -0.8 } },
];
// Layer that frames each destination (and the rocket heading there) best.
const DEST_LAYER: Record<string, number> = {
  earth: 0, moon: 0, mars: 1, belt: 1, jupiter: 2, saturn: 2, kuiper: 2, oort: 3, proxima: 4, galactic: 5,
};
const BODY_DEST: Record<string, string> = {
  "地球": "earth", "月球": "moon", "火星": "mars", "黃帶區": "belt", "木星": "jupiter",
  "土星": "saturn", "古柏帶": "kuiper", "歐特雲": "oort", "比鄰星": "proxima",
};
// Map body name -> catalog planet id for the merged in-map zoom view:
// clicking a planet on the map zooms straight into its blocky surface
// inside this same map panel (no separate planet-explorer section).
const BODY_PLANET: Record<string, string> = {
  "水星": "mercury", "金星": "venus", "地球": "earth", "月球": "moon", "火星": "mars",
  "木星": "jupiter", "土星": "saturn", "天王星": "uranus", "海王星": "neptune",
};

function anchorUnit(layer: number, destId: string): { ux: number; uy: number } {
  const a = (DEST_ANCHORS[layer] ?? DEST_ANCHORS[0]!)[destId] ?? { frac: 0.1, angle: -0.7 };
  return { ux: Math.cos(a.angle) * a.frac, uy: Math.sin(a.angle) * a.frac };
}
// Rocket position in unit space (multiples of the layer radius): docked at
// its destination's anchor, or lerped anchor-to-anchor along the leg.
function legPointUnit(
  layer: number, fromId: string, toId: string, frac: number, lateral: number,
): { ux: number; uy: number } {
  const from = anchorUnit(layer, fromId);
  const to = anchorUnit(layer, toId);
  const dx = to.ux - from.ux;
  const dy = to.uy - from.uy;
  const len = Math.hypot(dx, dy) || 1;
  // Perpendicular offset: joystick deviation left/right of planned route.
  const px = (-dy / len) * lateral * 0.17;
  const py = (dx / len) * lateral * 0.17;
  return { ux: from.ux + dx * frac + px, uy: from.uy + dy * frac + py };
}
function rocketUnit(state: State, layer: number, traveledKm: number): { ux: number; uy: number } {
  if (state.leg) {
    const f = Math.min(1, Math.max(0, traveledKm / state.leg.distanceKm));
    return legPointUnit(layer, state.leg.fromId, state.leg.toId, f, state.shipLateral ?? 0);
  }
  return anchorUnit(layer, state.phase === "prelaunch" ? "earth" : state.currentId);
}
function bestLayerFor(state: State): number {
  if (state.leg) return Math.max(DEST_LAYER[state.leg.fromId] ?? 0, DEST_LAYER[state.leg.toId] ?? 0);
  return DEST_LAYER[state.phase === "prelaunch" ? "earth" : state.currentId] ?? 0;
}

function UniverseMap(props: {
  state: State;
  catalog: Catalog;
  layer: number;
  setLayer: (n: number) => void;
  traveledKm: number;
  selected: string | null; // "rocket" | destination id | null
  onSelectRocket: () => void;
  onSelectDest: (id: string) => void;
  onClearSelection: () => void;
  planetFocus: string | null; // explored body id zoomed inside the map
  setPlanetFocus: (id: string | null) => void;
  readOnly?: boolean;
  onDepart?: (id: string) => void;
}) {
  const { state, catalog, layer, setLayer, traveledKm, selected, onSelectRocket, onSelectDest, onClearSelection, planetFocus, setPlanetFocus } = props;
  const readOnly = props.readOnly ?? false;
  const explored = state.exploredBodies ?? [];
  const exploredIds = new Set(explored.map((b) => b.id));
  const exploredNames = new Set(explored.map((b) => b.name));
  const isExplored = (id?: string, name?: string) =>
    (!!id && exploredIds.has(id)) || (!!name && exploredNames.has(name));
  // Single map info bubble: the key is the tapped icon's hit id
  // ("rocket", a destination/planet/explored id, "treasure:<id>",
  // "path:<id>", "base:<id>", "rescue:<id>", "pending", "center").
  // Tapping the same icon closes it; tapping another replaces it, so
  // only one info bubble is ever open. The deviation record lines and
  // the short heading prediction show only while the rocket is
  // selected; by default the map shows just the green target route.
  const [mapInfoKey, setMapInfoKey] = useState<string | null>(null);
  const mapInfoAnchor = useRef<{ x: number; y: number }>({ x: 180, y: 170 });
  const showPath = selected === "rocket";
  const closeMapInfo = () => {
    setMapInfoKey(null);
    onClearSelection();
  };
  // Keep the bubble in sync when selection changes from outside the
  // canvas (route list, explored list, rocket panel close button):
  // selecting the rocket/destination opens its bubble, clearing the
  // selection closes a rocket/destination bubble. A path-marker
  // bubble survives while the rocket stays selected so the deviation
  // lines remain visible while reviewing a marker.
  useEffect(() => {
    if (selected === "rocket") {
      setMapInfoKey((k) => (k?.startsWith("path:") ? k : "rocket"));
    } else if (selected) {
      setMapInfoKey(selected);
    } else {
      setMapInfoKey((k) =>
        k === "rocket" || (k !== null && catalog.destinations.some((d) => d.id === k)) ? null : k,
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);
  const [planetZoom, setPlanetZoom] = useState(1);
  const [planetPan, setPlanetPan] = useState({ x: 0, y: 0 });
  const planetCanvasRef = useRef<HTMLCanvasElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const planetPointers = useRef(new Map<number, { x: number; y: number }>());
  const planetPinchDist = useRef(0);
  // Explored list folding: collapsed leaves only the title row; the
  // preference sticks across reloads on this device.
  const [exploredOpen, setExploredOpen] = useState(() => {
    try { return window.localStorage.getItem("explored-list-open") !== "0"; } catch { return true; }
  });
  const exploredScrollRef = useRef<HTMLUListElement>(null);
  const toggleExplored = () => {
    setExploredOpen((open) => {
      try { window.localStorage.setItem("explored-list-open", open ? "0" : "1"); } catch { /* private mode */ }
      return !open;
    });
  };
  const scrollExplored = (dir: -1 | 1) => {
    const el = exploredScrollRef.current;
    if (el) el.scrollBy({ left: dir * Math.max(240, el.clientWidth * 0.8), behavior: "smooth" });
  };
  // Keep the planet on screen: pan is clamped to the zoom level so the
  // view can never be dragged/pinched into empty black space.
  const clampPlanetPan = (pan: { x: number; y: number }, zoom: number) => {
    const maxX = Math.min(560, 150 + (zoom - 1) * 95);
    const maxY = Math.min(380, 105 + (zoom - 1) * 62);
    return {
      x: Math.min(maxX, Math.max(-maxX, pan.x)),
      y: Math.min(maxY, Math.max(-maxY, pan.y)),
    };
  };
  const focusExplored = planetFocus ? explored.find((b) => b.id === planetFocus) ?? null : null;
  const catalogFocus = planetFocus && isExplored(planetFocus)
    ? catalog.planets.find((pl) => pl.id === planetFocus) ?? null
    : null;
  const focusPlanet = catalogFocus
    ? { ...catalogFocus, style: focusExplored?.style }
    : focusExplored
      ? {
          id: focusExplored.id, name: focusExplored.name,
          diameterKm: focusExplored.diameterKm, color: focusExplored.color,
          accent: focusExplored.accent, type: focusExplored.type,
          ring: focusExplored.ring,
          features: `${focusExplored.desc}${focusExplored.resource ? ` 富含${focusExplored.resource}。` : ""}`,
          style: focusExplored.style,
        }
      : null;
  useEffect(() => {
    setPlanetZoom(1);
    setPlanetPan({ x: 0, y: 0 });
  }, [planetFocus]);
  useEffect(() => {
    const canvas = planetCanvasRef.current;
    if (canvas && focusPlanet) drawPlanet(canvas, focusPlanet, planetZoom, planetPan);
  }, [focusPlanet, planetZoom, planetPan]);
  // Zooming out re-clamps the pan so the planet slides back into frame.
  useEffect(() => {
    setPlanetPan((pan) => clampPlanetPan(pan, planetZoom));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planetZoom]);
  // Wheel / trackpad-pinch / Safari gesture zoom must stay inside the
  // canvas. React's onWheel is passive at the root, so it cannot
  // preventDefault: ctrl+wheel (trackpad pinch) then zooms the WHOLE
  // page, which is the "web enlarged and turned black" bug. Native
  // non-passive listeners intercept it and zoom only the canvas.
  const mapWheelRef = useRef<(deltaY: number) => void>(() => {});
  const planetWheelRef = useRef<(deltaY: number) => void>(() => {});
  planetWheelRef.current = (deltaY: number) =>
    setPlanetZoom((z) => Math.min(8, Math.max(1, z * (deltaY < 0 ? 1.12 : 0.89))));
  const hasFocusPlanet = !!focusPlanet;
  useEffect(() => {
    const canvas = hasFocusPlanet ? planetCanvasRef.current : canvasRef.current;
    if (!canvas) return;
    const onWheelNative = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (hasFocusPlanet) planetWheelRef.current(e.deltaY);
      else mapWheelRef.current(e.deltaY);
    };
    const onGesture = (e: Event) => { e.preventDefault(); };
    canvas.addEventListener("wheel", onWheelNative, { passive: false });
    // iOS Safari fires gesturestart for pinch and ignores
    // user-scalable=no; without this the page itself zooms.
    canvas.addEventListener("gesturestart", onGesture);
    canvas.addEventListener("gesturechange", onGesture);
    canvas.addEventListener("gestureend", onGesture);
    return () => {
      canvas.removeEventListener("wheel", onWheelNative);
      canvas.removeEventListener("gesturestart", onGesture);
      canvas.removeEventListener("gesturechange", onGesture);
      canvas.removeEventListener("gestureend", onGesture);
    };
  }, [hasFocusPlanet, planetFocus]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 360, h: 340 });
  const [view, setView] = useState({ scale: 1, ox: 0, oy: 0 });
  const [follow, setFollow] = useState(false);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const dragInfo = useRef<{ moved: number; pinchDist: number }>({ moved: 0, pinchDist: 0 });
  const hitTargets = useRef<{ id: string; x: number; y: number; r: number; planetId?: string }[]>([]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const rect = el.getBoundingClientRect();
      setSize({ w: Math.max(280, rect.width), h: Math.max(300, Math.min(520, rect.width * 0.92)) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const destOf = (id: string) => catalog.destinations.find((d) => d.id === id) ?? catalog.destinations[0];

  // Center the view on the rocket at a given layer/scale.
  const centerOnRocket = (targetLayer: number, scale: number) => {
    const u = rocketUnit(state, targetLayer, traveledKm);
    const baseR = Math.min(size.w, size.h) * 0.42 * scale;
    setView({ scale, ox: -u.ux * baseR, oy: -u.uy * baseR });
  };
  const locateRocket = () => {
    const target = bestLayerFor(state);
    setLayer(target);
    centerOnRocket(target, target === 0 ? 1 : 1.15);
    setMapInfoKey("rocket");
    onSelectRocket();
  };
  // Follow mode: re-center whenever the rocket moves, the layer changes,
  // or the canvas resizes. Manual dragging turns follow off (below).
  useEffect(() => {
    if (!follow) return;
    const u = rocketUnit(state, layer, traveledKm);
    const baseR = Math.min(size.w, size.h) * 0.42 * view.scale;
    setView((v) => ({ ...v, ox: -u.ux * baseR, oy: -u.uy * baseR }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow, layer, state, traveledKm, size, view.scale]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = size.w * dpr;
    canvas.height = size.h * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const L = LAYERS[layer] ?? LAYERS[0]!;
    ctx.fillStyle = "#05081a";
    ctx.fillRect(0, 0, size.w, size.h);
    // deterministic pixel stars
    let seed = 42 + layer * 1000;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let i = 0; i < 140; i++) {
      const sx = rand() * size.w;
      const sy = rand() * size.h;
      ctx.fillStyle = rand() > 0.85 ? "#ffe9a8" : "#aebfe8";
      const s = rand() > 0.9 ? 3 : 2;
      ctx.fillRect(sx, sy, s, s);
    }
    const cx = size.w / 2 + view.ox;
    const cy = size.h / 2 + view.oy;
    const baseR = Math.min(size.w, size.h) * 0.42 * view.scale;
    const px = (u: { ux: number; uy: number }) => ({ x: cx + u.ux * baseR, y: cy + u.uy * baseR });
    const hits: { id: string; x: number; y: number; r: number; planetId?: string }[] = [];
    if (layer <= 2) {
    // orbit rings
    ctx.strokeStyle = "rgba(120,150,220,0.25)";
    ctx.lineWidth = 1;
    for (const b of L.bodies) {
      ctx.beginPath();
      ctx.arc(cx, cy, baseR * b.frac, 0, Math.PI * 2);
      ctx.stroke();
    }
    // center body
    pixelCircle(ctx, cx, cy, Math.max(10, baseR * 0.07), L.centerColor);
    ctx.fillStyle = "#e8eefc";
    ctx.font = "bold 12px 'Noto Sans TC', sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(L.center, cx, cy + Math.max(10, baseR * 0.07) + 16);
    if (layer === 0) hits.push({ id: "earth", x: cx, y: cy, r: 40, planetId: "earth" });
    else hits.push({ id: "center", x: cx, y: cy, r: 38 });

    // Asteroid belt (layer 1) / Kuiper belt (layer 2) dot rings.
    if (layer === 1 || layer === 2) {
      const rndB = seededRand(layer === 1 ? 99 : 55);
      const ringFrac = layer === 1 ? 0.84 : 0.97;
      for (let i = 0; i < 150; i++) {
        const ang = rndB() * Math.PI * 2;
        const rad = ringFrac - 0.045 + rndB() * 0.09;
        ctx.fillStyle = layer === 1 ? (rndB() < 0.2 ? "#ffc53d" : "#a8895a") : "rgba(150,200,255,0.75)";
        ctx.fillRect(cx + Math.cos(ang) * baseR * rad, cy + Math.sin(ang) * baseR * rad, 3, 3);
      }
    }
    // bodies: unexplored planets/destinations are silhouettes with a
    // question mark — no surface, ring, diameter, or resource details
    // until arrived at, landed on, or scanned (then they join the list).
    for (const b of L.bodies) {
      const bx = cx + Math.cos(b.angle) * baseR * b.frac;
      const by = cy + Math.sin(b.angle) * baseR * b.frac;
      const bodyDestId = BODY_DEST[b.name];
      const bodyPlanetId = BODY_PLANET[b.name];
      const bodyExplored = isExplored(bodyPlanetId ?? bodyDestId, b.name);
      const hideDetail = (!!bodyPlanetId || !!bodyDestId) && !bodyExplored;
      if (hideDetail) {
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = "rgba(147,164,200,0.85)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(bx, by, Math.max(9, b.size + 3), 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = "rgba(30,40,66,0.9)";
        ctx.beginPath();
        ctx.arc(bx, by, Math.max(8, b.size + 2), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#cfe0ff";
        ctx.font = "bold 13px 'Noto Sans TC', sans-serif";
        ctx.fillText("?", bx, by + 5);
        ctx.font = "11px 'Noto Sans TC', sans-serif";
        ctx.fillStyle = "#93a4c8";
        ctx.fillText(`${b.name}・尚未探險`, bx, by + Math.max(9, b.size + 3) + 14);
        if (bodyDestId || bodyPlanetId) {
          hits.push({ id: bodyDestId ?? bodyPlanetId!, x: bx, y: by, r: 36, planetId: bodyPlanetId });
        }
        continue;
      }
      // Proportional size: log-scaled real diameter (Moon 3px -> Jupiter
      // ~14px) so relative sizes are correct yet small bodies stay visible.
      const br = (b.diameterKm
        ? Math.min(15, Math.max(3, 3 + Math.log10(b.diameterKm / 3474) * 7))
        : b.size) * Math.min(1.6, view.scale);
      if (b.ring) {
        ctx.save();
        ctx.translate(bx, by);
        ctx.scale(1, 0.34);
        ctx.beginPath();
        ctx.strokeStyle = b.ring === "strong" ? "rgba(232,210,154,0.95)" : "rgba(190,220,240,0.4)";
        ctx.lineWidth = b.ring === "strong" ? Math.max(2.5, br * 0.32) : 1.5;
        ctx.arc(0, 0, br * 1.65, 0, Math.PI * 2);
        ctx.stroke();
        if (b.ring === "strong") {
          ctx.beginPath();
          ctx.strokeStyle = "rgba(184,154,90,0.8)";
          ctx.lineWidth = Math.max(1.5, br * 0.16);
          ctx.arc(0, 0, br * 2.05, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }
      pixelCircle(ctx, bx, by, br, b.color);
      if (b.name === "木星") {
        // cloud bands + Great Red Spot
        ctx.fillStyle = "rgba(160,100,60,0.55)";
        ctx.fillRect(bx - br * 0.8, by - br * 0.45, br * 1.6, Math.max(2, br * 0.22));
        ctx.fillRect(bx - br * 0.85, by + br * 0.05, br * 1.7, Math.max(2, br * 0.2));
        ctx.beginPath();
        ctx.fillStyle = "#c0392b";
        ctx.ellipse(bx + br * 0.32, by + br * 0.34, br * 0.3, br * 0.17, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (b.name === "地球") {
        ctx.fillStyle = "#5fc94e";
        ctx.fillRect(bx - br * 0.5, by - br * 0.35, br * 0.55, br * 0.45);
        ctx.fillRect(bx + br * 0.15, by + br * 0.15, br * 0.45, br * 0.4);
      }
      ctx.fillStyle = "#dbe6ff";
      ctx.font = "11px 'Noto Sans TC', sans-serif";
      ctx.fillText(b.name, bx, by + br + 14);
      const destId = BODY_DEST[b.name];
      const planetId = BODY_PLANET[b.name];
      if (destId || planetId) {
        hits.push({ id: destId ?? planetId!, x: bx, y: by, r: 36, planetId });
      }
    }

    } else {
      // ---- galaxy-scale scenes (layers 3-8), ported from the original
      // static game's map: Oort shell, nearby stars, spiral Milky Way,
      // Local Group galaxies, Laniakea clusters, observable universe.
      const bodyPos = (b: Body) => ({ x: cx + Math.cos(b.angle) * baseR * b.frac, y: cy + Math.sin(b.angle) * baseR * b.frac });
      const sceneHit = (name: string, x: number, y: number, r = 40) => hits.push({ id: `scene:${name}`, x, y, r });
      if (layer === 3) {
        // Oort cloud shell of comet dots around the heliosphere.
        const rnd = seededRand(123);
        for (let i = 0; i < 420; i++) {
          const ang = rnd() * Math.PI * 2;
          const rad = 0.55 + Math.pow(rnd(), 0.7) * 0.5;
          ctx.fillStyle = `rgba(183,140,255,${0.3 + rnd() * 0.6})`;
          ctx.fillRect(cx + Math.cos(ang) * baseR * rad, cy + Math.sin(ang) * baseR * rad * 0.92, 3, 3);
        }
        ctx.save();
        ctx.setLineDash([5, 7]);
        ctx.strokeStyle = "rgba(183,140,255,0.45)";
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.ellipse(cx, cy, baseR * 1.05, baseR * 0.97, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([4, 5]);
        ctx.strokeStyle = "rgba(126,232,162,0.6)";
        ctx.beginPath(); ctx.arc(cx, cy, baseR * 0.66, 0, Math.PI * 2); ctx.stroke();
        ctx.strokeStyle = "rgba(150,200,255,0.5)";
        ctx.beginPath(); ctx.arc(cx, cy, baseR * 0.52, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
        pixelCircle(ctx, cx, cy, 8, "#ffb03d");
        mapLabel(ctx, "太陽系（縮成一點）", cx, cy + 26, "#ffc53d", true);
        mapLabel(ctx, "歐特雲（推測 0.03–3.2 光年）", cx, cy - baseR * 0.9, "#c9a8ff", true);
        mapLabel(ctx, "日球層頂", cx + baseR * 0.47, cy - baseR * 0.47, "#7ee8a2");
        mapLabel(ctx, "古柏帶", cx - baseR * 0.37, cy + baseR * 0.4, "#7ab8ff");
        mapLabel(ctx, "航海家1號方向・約 0.0025 光年", cx - baseR * 0.55, cy + baseR * 0.78, "#93a4c8");
        hits.push({ id: "center", x: cx, y: cy, r: 38 });
        const oortP = px(anchorUnit(layer, "oort"));
        hits.push({ id: "oort", x: oortP.x, y: oortP.y, r: 44 });
        const kuiperP = px(anchorUnit(layer, "kuiper"));
        hits.push({ id: "kuiper", x: kuiperP.x, y: kuiperP.y, r: 40 });
        sceneHit("日球層頂", cx + baseR * 0.47, cy - baseR * 0.47);
      } else if (layer === 4) {
        const distLabel: Record<string, string> = {
          "比鄰星": "比鄰星 4.24 光年", "半人馬座 α": "半人馬座 α 4.37 光年",
          "巴納德星": "巴納德星 6 光年", "天狼星": "天狼星 8.6 光年", "織女星": "織女星 25 光年",
        };
        const prox = L.bodies.find((b) => b.name === "比鄰星");
        if (prox) {
          const pp = bodyPos(prox);
          ctx.save();
          ctx.setLineDash([3, 6]);
          ctx.strokeStyle = "rgba(255,197,61,0.5)";
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(pp.x, pp.y); ctx.stroke();
          ctx.restore();
        }
        pixelCircle(ctx, cx, cy, 9, "#ffb03d");
        mapLabel(ctx, "太陽（我們）", cx, cy + 28, "#ffc53d", true);
        hits.push({ id: "center", x: cx, y: cy, r: 38 });
        for (const b of L.bodies) {
          const bp = bodyPos(b);
          ctx.strokeStyle = b.color;
          ctx.globalAlpha = 0.5;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(bp.x - b.size * 2.2, bp.y); ctx.lineTo(bp.x + b.size * 2.2, bp.y);
          ctx.moveTo(bp.x, bp.y - b.size * 2.2); ctx.lineTo(bp.x, bp.y + b.size * 2.2);
          ctx.stroke();
          ctx.globalAlpha = 1;
          pixelCircle(ctx, bp.x, bp.y, b.size, b.color);
          mapLabel(ctx, distLabel[b.name] ?? b.name, bp.x, bp.y - b.size - 12, b.name === "比鄰星" ? "#ffb59a" : "#dbe6ff", b.name === "比鄰星");
          if (b.name === "比鄰星") hits.push({ id: "proxima", x: bp.x, y: bp.y, r: 42 });
          else sceneHit(b.name, bp.x, bp.y);
        }
      } else if (layer === 5) {
        drawSpiralGalaxy(ctx, cx, cy, baseR * 1.04, 2024, 0.72);
        // Sagittarius A*: black hole + accretion disk at the galactic core.
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(1, 0.36);
        ctx.beginPath();
        ctx.strokeStyle = "rgba(255,150,60,0.95)";
        ctx.lineWidth = 5;
        ctx.arc(0, 0, 20, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = "#000";
        ctx.fillRect(cx - 6, cy - 6, 12, 12);
        ctx.strokeStyle = "#ff6b6b";
        ctx.lineWidth = 2;
        ctx.strokeRect(cx - 10, cy - 10, 20, 20);
        mapLabel(ctx, "銀心・人馬座 A* 黑洞", cx, cy - 30, "#ff9a9a", true);
        hits.push({ id: "galactic", x: cx, y: cy, r: 44 });
        for (const b of L.bodies) {
          const bp = bodyPos(b);
          if (b.name === "太陽（獵戶臂）") {
            ctx.fillStyle = "#ffc53d";
            ctx.fillRect(bp.x - 4, bp.y - 4, 8, 8);
            ctx.strokeStyle = "#ffc53d";
            ctx.lineWidth = 2;
            ctx.strokeRect(bp.x - 11, bp.y - 11, 22, 22);
            mapLabel(ctx, "太陽・獵戶臂（我們）", bp.x - 62, bp.y + 34, "#ffc53d", true);
          } else {
            mapLabel(ctx, b.name, bp.x, bp.y, b.color);
          }
          sceneHit(b.name, bp.x, bp.y);
        }
        mapLabel(ctx, "銀河系直徑約 10 萬光年", cx, cy + baseR * 0.86, "#9db4d6");
      } else if (layer === 6) {
        // Milky Way (center, us) + Andromeda / Triangulum spirals + Magellanic Clouds.
        drawSpiralGalaxy(ctx, cx, cy, baseR * 0.22, 300, 0.55);
        mapLabel(ctx, "銀河系（我們）", cx - baseR * 0.3, cy + baseR * 0.2, "#ffc53d", true);
        sceneHit("銀河系（我們）", cx, cy, 52);
        for (const b of L.bodies) {
          const bp = bodyPos(b);
          if (b.name === "仙女座星系" || b.name === "三角座星系") {
            drawSpiralGalaxy(ctx, bp.x, bp.y, baseR * (b.name === "仙女座星系" ? 0.26 : 0.16), b.name === "仙女座星系" ? 313 : 326, 0.5, "rgba(255,210,235,0.8)");
          } else {
            drawCluster(ctx, bp.x, bp.y, baseR * 0.13, b.color, b.name === "大麥哲倫雲" ? 339 : 352, 130);
          }
          mapLabel(ctx, b.name === "仙女座星系" ? "仙女座星系 約250萬光年" : b.name, bp.x, bp.y - baseR * 0.2, "#dbe6ff", b.name === "仙女座星系");
          sceneHit(b.name, bp.x, bp.y, 48);
        }
        const andro = L.bodies.find((b) => b.name === "仙女座星系");
        if (andro) {
          const ap = bodyPos(andro);
          ctx.save();
          ctx.setLineDash([3, 6]);
          ctx.strokeStyle = "rgba(255,197,61,0.45)";
          ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(ap.x, ap.y); ctx.stroke();
          ctx.restore();
        }
        mapLabel(ctx, "本星系群・約 80 個星系", cx, cy + baseR * 0.95, "#9db4d6");
      } else if (layer === 7) {
        ctx.save();
        ctx.setLineDash([5, 7]);
        ctx.strokeStyle = "rgba(183,140,255,0.45)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(cx, cy, baseR * 1.06, baseR * 0.86, -0.3, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        drawCluster(ctx, cx, cy, baseR * 0.16, "#ffc53d", 500, 200);
        mapLabel(ctx, "本星系群（我們）", cx, cy - baseR * 0.2, "#ffc53d", true);
        sceneHit("本星系群（我們）", cx, cy, 48);
        for (const b of L.bodies) {
          const bp = bodyPos(b);
          drawCluster(ctx, bp.x, bp.y, baseR * (b.name === "巨引源" ? 0.2 : 0.26), b.color, 500 + Math.round(b.frac * 100), 190);
          if (b.name === "巨引源") {
            ctx.strokeStyle = "#ff6b6b";
            ctx.lineWidth = 2;
            ctx.beginPath(); ctx.arc(bp.x, bp.y, 12, 0, Math.PI * 2); ctx.stroke();
          }
          mapLabel(ctx, b.name, bp.x, bp.y - baseR * 0.24, "#dbe6ff", b.name === "室女座星系團");
          sceneHit(b.name, bp.x, bp.y, 48);
        }
        mapLabel(ctx, "拉尼亞凱亞超星系團・約 5 億光年", cx, cy + baseR * 0.95, "#c9a8ff", true);
      } else {
        // Observable universe: cosmic web inside the particle horizon.
        const R = baseR * 1.0;
        const grad = ctx.createRadialGradient(cx, cy, R * 0.1, cx, cy, R);
        grad.addColorStop(0, "rgba(20,34,66,0.95)");
        grad.addColorStop(0.85, "rgba(46,26,66,0.9)");
        grad.addColorStop(1, "rgba(120,60,40,0.9)");
        ctx.fillStyle = grad;
        ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill();
        const rnd = seededRand(930);
        ctx.strokeStyle = "rgba(150,190,255,0.3)";
        ctx.lineWidth = 1.5;
        for (let i = 0; i < 30; i++) {
          const a1 = rnd() * Math.PI * 2;
          const r1 = Math.sqrt(rnd()) * R * 0.9;
          const a2 = a1 + (rnd() - 0.5) * 0.9;
          const r2 = Math.min(R * 0.95, Math.max(0, r1 + (rnd() - 0.5) * R * 0.4));
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a1) * r1, cy + Math.sin(a1) * r1);
          ctx.lineTo(cx + Math.cos(a2) * r2, cy + Math.sin(a2) * r2);
          ctx.stroke();
        }
        for (let i = 0; i < 700; i++) {
          const ang = rnd() * Math.PI * 2;
          const rad = Math.sqrt(rnd()) * R * 0.96;
          ctx.fillStyle = rnd() < 0.15 ? "rgba(255,217,160,0.95)" : "rgba(210,228,255,0.8)";
          ctx.fillRect(cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad, 2.2, 2.2);
        }
        ctx.save();
        ctx.setLineDash([8, 6]);
        ctx.strokeStyle = "#ff9a3d";
        ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
        mapLabel(ctx, "粒子視界・宇宙微波背景（邊界外未知）", cx, cy - R + 34, "#ff9a3d", true);
        for (const b of L.bodies) {
          const bp = bodyPos(b);
          if (b.name === "拉尼亞凱亞") {
            drawCluster(ctx, bp.x, bp.y, baseR * 0.14, b.color, 777, 140);
            mapLabel(ctx, "拉尼亞凱亞", bp.x + baseR * 0.18, bp.y - baseR * 0.18, "#ffd28f");
            sceneHit(b.name, bp.x, bp.y, 46);
          } else {
            sceneHit(b.name, bp.x, bp.y, 46);
          }
        }
        ctx.fillStyle = "#ffc53d";
        ctx.fillRect(cx - 4, cy - 4, 8, 8);
        ctx.strokeStyle = "#ffc53d";
        ctx.lineWidth = 2;
        ctx.strokeRect(cx - 11, cy - 11, 22, 22);
        hits.push({ id: "center", x: cx, y: cy, r: 42 });
        mapLabel(ctx, "可觀測宇宙直徑約 930 億光年", cx, cy + R + 20, "#9db4d6");
      }
    }
    // Earth marker on layers where Earth is not already a body/center, so
    // the rocket's home is always labeled (never confused with the Sun).
    const earthIsDrawn = layer === 0 || layer >= 3 || L.bodies.some((b) => b.name === "地球");
    if (!earthIsDrawn) {
      const e = px(anchorUnit(layer, "earth"));
      pixelCircle(ctx, e.x, e.y, 5, "#4da3ff");
      ctx.fillStyle = "#bcd8ff";
      ctx.font = "11px 'Noto Sans TC', sans-serif";
      ctx.fillText("地球・台北", e.x, e.y + 18);
      hits.push({ id: "earth", x: e.x, y: e.y, r: 36, planetId: "earth" });
    }
    // Moon marker next to Earth on the inner-system layer
    if (layer === 1) {
      const m = px(anchorUnit(layer, "moon"));
      pixelCircle(ctx, m.x, m.y, 4, "#cfd6e4");
      ctx.fillStyle = "#dbe6ff";
      ctx.font = "11px 'Noto Sans TC', sans-serif";
      ctx.fillText("月球", m.x, m.y - 10);
      hits.push({ id: "moon", x: m.x, y: m.y, r: 36, planetId: "moon" });
    }
    // Explored custom bodies (scanned planets, landed asteroids/small
    // planets, passed black holes) on the inner layers, in their
    // revealed style colors. Unexplored ones never appear here.
    if (layer <= 2) {
      explored
        .filter((b) => !catalog.planets.some((pl) => pl.id === b.id) && !catalog.destinations.some((d) => d.id === b.id))
        .slice(0, 10)
        .forEach((b, i) => {
          const ang = 0.8 + i * 0.75;
          const frac = 0.45 + (i % 4) * 0.13;
          const bx = cx + Math.cos(ang) * baseR * frac;
          const by = cy + Math.sin(ang) * baseR * frac;
          if (b.style === "blackhole") {
            ctx.save();
            ctx.translate(bx, by);
            ctx.scale(1, 0.36);
            ctx.beginPath();
            ctx.strokeStyle = "rgba(255,150,60,0.95)";
            ctx.lineWidth = 4;
            ctx.arc(0, 0, 15, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
            ctx.fillStyle = "#000";
            ctx.beginPath();
            ctx.arc(bx, by, 8, 0, Math.PI * 2);
            ctx.fill();
          } else {
            pixelCircle(ctx, bx, by, 7, b.color);
            if (b.style === "gas") {
              ctx.save();
              ctx.translate(bx, by);
              ctx.scale(1, 0.34);
              ctx.beginPath();
              ctx.strokeStyle = "rgba(232,210,154,0.9)";
              ctx.lineWidth = 3;
              ctx.arc(0, 0, 13, 0, Math.PI * 2);
              ctx.stroke();
              ctx.restore();
            }
          }
          ctx.fillStyle = "#bff0c8";
          ctx.font = "10px 'Noto Sans TC', sans-serif";
          ctx.fillText(b.name, bx, by + (i % 2 === 0 ? 20 : -14));
          hits.push({ id: b.id, x: bx, y: by, r: 34, planetId: b.id });
        });
    }
    // ---- deviation record (only while the rocket is selected):
    // past planned legs (blue dashed), actual flown path (green),
    // deviation segments (orange) and clickable event markers. By
    // default none of this is drawn — only the green target route
    // for the current leg (below) keeps the map clean.
    if (showPath) {
      const pathPoints = [...(state.flightPath ?? [])].sort(
        (a, b) => (a.at ?? 0) - (b.at ?? 0),
      );
      const plannedLegs = new Map<string, { from: string; to: string }>();
      for (const pt of pathPoints) {
        if (pt.legFrom !== pt.legTo) plannedLegs.set(`${pt.legFrom}->${pt.legTo}`, { from: pt.legFrom, to: pt.legTo });
      }
      // The current leg is the green target route, not a blue record.
      if (state.leg) plannedLegs.delete(`${state.leg.fromId}->${state.leg.toId}`);
      for (const leg of plannedLegs.values()) {
        const a = px(anchorUnit(layer, leg.from));
        const b = px(anchorUnit(layer, leg.to));
        ctx.strokeStyle = "rgba(160,190,255,0.5)";
        ctx.lineWidth = 2;
        ctx.setLineDash([7, 7]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const actualPts = pathPoints.map((pt) => ({
        pt,
        xy: px(legPointUnit(layer, pt.legFrom, pt.legTo, pt.frac, pt.lateral)),
      }));
      // Append the rocket's current position so the actual path ends there.
      const rocketNow = px(rocketUnit(state, layer, traveledKm));
      for (let i = 1; i < actualPts.length; i++) {
        const prev = actualPts[i - 1]!;
        const cur = actualPts[i]!;
        ctx.strokeStyle = cur.pt.segment === "deviation" ? "#ff8a3c" : "rgba(95,201,78,0.85)";
        ctx.lineWidth = cur.pt.segment === "deviation" ? 4 : 2.5;
        ctx.beginPath();
        ctx.moveTo(prev.xy.x, prev.xy.y);
        ctx.lineTo(cur.xy.x, cur.xy.y);
        ctx.stroke();
      }
      if (actualPts.length > 0 && state.leg) {
        const last = actualPts[actualPts.length - 1]!;
        ctx.strokeStyle = Math.abs(state.shipLateral ?? 0) > 0.05 ? "#ff8a3c" : "rgba(95,201,78,0.85)";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(last.xy.x, last.xy.y);
        ctx.lineTo(rocketNow.x, rocketNow.y);
        ctx.stroke();
      }
      const markerIcon: Record<string, string> = {
        depart: "🚀", waypoint: "•", deviation: "🕹", treasure: "🎁", event: "⚠",
        arrival: "🏁", rescue: "🆘", hero: "🦸", blackhole: "🕳", exploration: "🪨",
      };
      for (const { pt, xy } of actualPts) {
        const active = mapInfoKey === `path:${pt.id}`;
        ctx.fillStyle = active ? "#f2c94c" : pt.segment === "deviation" ? "#ff8a3c" : "#bff0c8";
        ctx.beginPath();
        ctx.arc(xy.x, xy.y, active ? 7 : 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#000";
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.font = "11px 'Noto Sans TC', sans-serif";
        ctx.fillText(markerIcon[pt.kind] ?? "•", xy.x, xy.y - 10);
        hits.push({ id: `path:${pt.id}`, x: xy.x, y: xy.y, r: 30 });
      }
    }
    // Treasure points ahead on the current leg (deviate to collect).
    for (const treasure of state.treasures ?? []) {
      if (treasure.status !== "available" || !state.leg) continue;
      if (treasure.legFrom !== state.leg.fromId || treasure.legTo !== state.leg.toId) continue;
      const tp = px(legPointUnit(layer, treasure.legFrom, treasure.legTo, treasure.frac, treasure.lateral));
      ctx.save();
      ctx.translate(tp.x, tp.y);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = "#f2c94c";
      ctx.fillRect(-8, -8, 16, 16);
      ctx.strokeStyle = "#000";
      ctx.lineWidth = 2;
      ctx.strokeRect(-8, -8, 16, 16);
      ctx.restore();
      ctx.font = "bold 11px 'Noto Sans TC', sans-serif";
      ctx.fillStyle = "#ffe9a8";
      ctx.fillText(`${treasure.icon}寶物`, tp.x, tp.y - 16);
      hits.push({ id: `treasure:${treasure.id}`, x: tp.x, y: tp.y, r: 32 });
    }
    // Pending encounter beside the rocket: black hole with accretion
    // disk + distortion, or an unexplored planet silhouette.
    if (state.pendingEvent?.kind === "blackhole" || state.pendingEvent?.kind === "planet") {
      const rp0 = px(rocketUnit(state, layer, traveledKm));
      const bx = rp0.x + 92;
      const by = rp0.y - 64;
      if (state.pendingEvent.kind === "blackhole") {
        ctx.save();
        ctx.translate(bx, by);
        ctx.scale(1, 0.34);
        for (let i = 0; i < 4; i++) {
          ctx.beginPath();
          ctx.strokeStyle = `rgba(255,${160 - i * 22},60,${0.95 - i * 0.18})`;
          ctx.lineWidth = 6 - i;
          ctx.arc(0, 0, 30 + i * 11, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
        ctx.fillStyle = "#000";
        ctx.beginPath();
        ctx.arc(bx, by, 24, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.strokeStyle = "rgba(255,220,170,0.95)";
        ctx.lineWidth = 2.5;
        ctx.arc(bx, by, 25, 0, Math.PI * 2);
        ctx.stroke();
        for (let i = 0; i < 2; i++) {
          ctx.beginPath();
          ctx.strokeStyle = `rgba(180,210,255,${0.55 - i * 0.2})`;
          ctx.lineWidth = 2;
          ctx.arc(bx, by, 58 + i * 18, Math.PI * 0.2, Math.PI * 0.9);
          ctx.stroke();
        }
        ctx.fillStyle = "#ffb03c";
        ctx.font = "bold 12px 'Noto Sans TC', sans-serif";
        ctx.fillText(`🕳 ${state.pendingEvent.bodyName ?? "黑洞"}・引力警告`, bx, by + 52);
      } else {
        ctx.save();
        ctx.setLineDash([5, 5]);
        ctx.strokeStyle = "rgba(207,224,255,0.9)";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(bx, by, 26, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = "rgba(30,40,66,0.92)";
        ctx.beginPath();
        ctx.arc(bx, by, 24, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#cfe0ff";
        ctx.font = "bold 22px 'Noto Sans TC', sans-serif";
        ctx.fillText("?", bx, by + 8);
        ctx.font = "bold 11px 'Noto Sans TC', sans-serif";
        ctx.fillStyle = "#93a4c8";
        ctx.fillText(`${state.pendingEvent.bodyName ?? "未登錄行星"}・尚未探險`, bx, by + 44);
      }
      hits.push({ id: "pending", x: bx, y: by, r: 44 });
    }
    // Green target route for the current leg — the one line always
    // shown by default: faint green for the whole leg, solid bright
    // green for the part already flown, arrowhead at the target.
    if (state.leg) {
      const a = px(anchorUnit(layer, state.leg.fromId));
      const b = px(anchorUnit(layer, state.leg.toId));
      const frac = Math.min(1, Math.max(0, traveledKm / state.leg.distanceKm));
      ctx.strokeStyle = "rgba(95,201,78,0.45)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.strokeStyle = "#5fc94e";
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(a.x + (b.x - a.x) * frac, a.y + (b.y - a.y) * frac);
      ctx.stroke();
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      ctx.fillStyle = "#5fc94e";
      ctx.beginPath();
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x - Math.cos(ang - 0.42) * 13, b.y - Math.sin(ang - 0.42) * 13);
      ctx.lineTo(b.x - Math.cos(ang + 0.42) * 13, b.y - Math.sin(ang + 0.42) * 13);
      ctx.closePath();
      ctx.fill();
      // destination marker + label (silhouette until explored); at
      // galaxy scales the leg collapses to the rocket point, so the
      // marker/label would only collide with the rocket labels.
      const dest = destOf(state.leg.toId);
      if (layer < 6) {
      const destExplored = isExplored(state.leg.toId, dest?.name);
      if (destExplored) {
        pixelCircle(ctx, b.x, b.y, 6, dest?.color ?? "#ffd23c");
      } else {
        ctx.fillStyle = "rgba(30,40,66,0.92)";
        ctx.beginPath();
        ctx.arc(b.x, b.y, 9, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#cfe0ff";
        ctx.font = "bold 12px 'Noto Sans TC', sans-serif";
        ctx.fillText("?", b.x, b.y + 4);
      }
      ctx.fillStyle = "#ffe9a8";
      ctx.font = "bold 11px 'Noto Sans TC', sans-serif";
      ctx.fillText(`${dest?.name ?? ""}${destExplored ? "" : "・尚未探險"}`, b.x, b.y - 16);
      }
      hits.push({ id: state.leg.toId, x: b.x, y: b.y, r: 36 });
    }
    // selected destination ring
    if (selected && selected !== "rocket") {
      const s = px(anchorUnit(layer, selected));
      ctx.strokeStyle = "#f2c94c";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 20, 0, Math.PI * 2);
      ctx.stroke();
      const dest = destOf(selected);
      if (dest) {
        ctx.fillStyle = "#f2c94c";
        ctx.font = "bold 11px 'Noto Sans TC', sans-serif";
        ctx.fillText(dest.name, s.x, s.y - 26);
      }
    }
    // base landmarks
    for (const base of state.bases) {
      const bp = base.locationId ? px(anchorUnit(layer, base.locationId)) : px(rocketUnit(state, layer, traveledKm));
      const bx2 = bp.x + 30, by2 = bp.y + 26;
      ctx.fillStyle = "#f2c94c";
      ctx.fillRect(bx2 - 6, by2 - 2, 12, 9);
      ctx.beginPath();
      ctx.moveTo(bx2 - 8, by2 - 2); ctx.lineTo(bx2, by2 - 10); ctx.lineTo(bx2 + 8, by2 - 2);
      ctx.closePath(); ctx.fillStyle = "#ff8a3c"; ctx.fill();
      ctx.fillStyle = "#ffe9a8";
      ctx.font = "bold 10px 'Noto Sans TC', sans-serif";
      ctx.fillText("🏠 基地", bx2, by2 + 18);
      hits.push({ id: `base:${base.id}`, x: bx2, y: by2, r: 34 });
    }
    // rescue / supply-pod landmarks racing toward the rocket (ETA label)
    for (const m of state.supplyMissions) {
      if (m.status !== "enroute") continue;
      const fromU = m.source === "earth"
        ? anchorUnit(layer, "earth")
        : (() => { const b = state.bases[0]; return b?.locationId ? anchorUnit(layer, b.locationId) : anchorUnit(layer, "earth"); })();
      const toU = rocketUnit(state, layer, traveledKm);
      const total = Math.max(1, m.etaAt - m.calledAt);
      const f = Math.min(1, Math.max(0, (Date.now() - m.calledAt) / total));
      const mp = px({ ux: fromU.ux + (toU.ux - fromU.ux) * f, uy: fromU.uy + (toU.uy - fromU.uy) * f });
      drawRocket(ctx, mp.x + 18, mp.y - 18, 1.9, true);
      const remainMin = Math.max(0, Math.ceil((m.etaAt - Date.now()) / 60000));
      ctx.font = "bold 10px 'Noto Sans TC', sans-serif";
      const label = `${m.source === "earth" ? "🚀 地球救援" : "📦 基地物資艙"} ETA ${remainMin} 分`;
      const w = ctx.measureText(label).width + 10;
      ctx.fillStyle = "rgba(60,40,0,0.88)";
      ctx.fillRect(mp.x + 18 - w / 2, mp.y - 52, w, 16);
      ctx.fillStyle = "#ffe9a8";
      ctx.fillText(label, mp.x + 18, mp.y - 41);
      hits.push({ id: `rescue:${m.id}`, x: mp.x + 18, y: mp.y - 18, r: 38 });
    }
    // rocket: at its anchor (Earth orbit when home), offset a touch so it
    // doesn't cover the planet marker when docked.
    const ru = rocketUnit(state, layer, traveledKm);
    const rp = px(ru);
    const docked = !state.leg;
    const rx = rp.x + (docked ? -26 : 0);
    const ry = rp.y + (docked ? -22 : 0);
    if (docked) {
      ctx.strokeStyle = "rgba(95,201,78,0.55)";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(rp.x, rp.y);
      ctx.lineTo(rx, ry);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (selected === "rocket") {
      ctx.strokeStyle = "#f2c94c";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(rx, ry, 30, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = "rgba(242,201,76,0.45)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(rx, ry, 38, 0, Math.PI * 2);
      ctx.stroke();
    }
    // Heading prediction (rocket selected, traveling): a short dashed
    // arrow ahead of the rocket only — where it is heading next,
    // easing back toward the green route as lateral deviation decays
    // (mirrors the server's shipLateral decay). Capped in pixels so
    // it never draws the whole remaining leg.
    if (showPath && state.leg) {
      const fracNow = Math.min(1, Math.max(0, traveledKm / state.leg.distanceKm));
      const ahead = px(legPointUnit(
        layer, state.leg.fromId, state.leg.toId,
        Math.min(1, fracNow + 0.14), (state.shipLateral ?? 0) * 0.45,
      ));
      const dx = ahead.x - rx;
      const dy = ahead.y - ry;
      const len = Math.hypot(dx, dy) || 1;
      const cap = Math.min(len, 88);
      const tx = rx + (dx / len) * cap;
      const ty = ry + (dy / len) * cap;
      ctx.save();
      ctx.strokeStyle = "#f2c94c";
      ctx.lineWidth = 3.5;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.moveTo(rx, ry);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.setLineDash([]);
      const ang = Math.atan2(ty - ry, tx - rx);
      ctx.fillStyle = "#f2c94c";
      ctx.beginPath();
      ctx.moveTo(tx + Math.cos(ang) * 6, ty + Math.sin(ang) * 6);
      ctx.lineTo(tx - Math.cos(ang - 0.45) * 14, ty - Math.sin(ang - 0.45) * 14);
      ctx.lineTo(tx - Math.cos(ang + 0.45) * 14, ty - Math.sin(ang + 0.45) * 14);
      ctx.closePath();
      ctx.fill();
      const predLabel = `預測方向 → ${destOf(state.leg.toId)?.name ?? ""}`;
      ctx.font = "bold 11px 'Noto Sans TC', sans-serif";
      const pw = ctx.measureText(predLabel).width + 10;
      const lx = Math.min(Math.max(tx, pw / 2 + 4), size.w - pw / 2 - 4);
      const ly = Math.min(Math.max(ty - 18, 14), size.h - 8);
      ctx.fillStyle = "rgba(60,45,0,0.88)";
      ctx.fillRect(lx - pw / 2, ly - 12, pw, 17);
      ctx.fillStyle = "#ffe9a8";
      ctx.fillText(predLabel, lx, ly);
      ctx.restore();
    }
    if (layer >= 3) {
      // At galaxy scales the whole leg collapses to a point: ring the
      // rocket and name where "we" are in this layer.
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = "rgba(242,201,76,0.9)";
      ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(rx, ry, 34, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
      const where = ["", "", "", "太陽系在這", "太陽附近", "太陽系・獵戶臂", "銀河系內", "本星系群內", "我們的位置"][layer] ?? "";
      if (where) mapLabel(ctx, `◎ ${where}`, rx, ry + 48, "#ffe9a8", true);
    }
    drawRocket(ctx, rx, ry, 2.8, state.phase === "traveling");
    const rocketLabel =
      state.phase === "prelaunch"
        ? "🚀 火箭・台北待命"
        : state.leg
          ? layer >= 3
            ? `🚀 ${(destOf(state.leg.fromId)?.name ?? "").split("（")[0]} → ${(destOf(state.leg.toId)?.name ?? "").split("（")[0]}`
            : "🚀 火箭"
          : state.currentId === "earth"
            ? "🚀 火箭・地球軌道"
            : `🚀 火箭・停靠${destOf(state.currentId)?.name ?? ""}`;
    ctx.font = "bold 11px 'Noto Sans TC', sans-serif";
    const labelW = ctx.measureText(rocketLabel).width + 12;
    ctx.fillStyle = selected === "rocket" ? "rgba(120,90,10,0.9)" : "rgba(5,20,10,0.85)";
    ctx.fillRect(rx - labelW / 2, ry - 46, labelW, 18);
    ctx.fillStyle = "#bff0c8";
    ctx.fillText(rocketLabel, rx, ry - 33);
    hits.push({ id: "rocket", x: rx, y: ry, r: 46 });
    // Gold ring on the icon whose info bubble is open (rocket and
    // destination already draw their own selection rings).
    if (mapInfoKey && mapInfoKey !== "rocket" && mapInfoKey !== selected) {
      const active = hits.find((h) => h.id === mapInfoKey);
      if (active) {
        ctx.save();
        ctx.strokeStyle = "#f2c94c";
        ctx.lineWidth = 2.5;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.arc(active.x, active.y, 24, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
    hitTargets.current = hits;
  }, [size, view, layer, state, traveledKm, selected, catalog, mapInfoKey, showPath]);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) dragInfo.current.moved = 0;
    if (pointers.current.size === 2) {
      // A pinch is never a tap: keep moved large so lifting a finger
      // after zooming does not select whatever is underneath.
      dragInfo.current.moved = 999;
      const [a, b] = [...pointers.current.values()];
      if (a && b) dragInfo.current.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    }
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dragInfo.current.moved += Math.abs(dx) + Math.abs(dy);
    if (dragInfo.current.moved > 12 && follow) setFollow(false);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      if (a && b) {
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dragInfo.current.pinchDist > 0) {
          const ratio = dist / dragInfo.current.pinchDist;
          setView((v) => ({ ...v, scale: Math.min(4, Math.max(0.45, v.scale * ratio)) }));
        }
        dragInfo.current.pinchDist = dist;
      }
    } else if (pointers.current.size === 1) {
      setView((v) => ({ ...v, ox: v.ox + dx, oy: v.oy + dy }));
    }
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) dragInfo.current.pinchDist = 0;
    if (dragInfo.current.moved < 8) {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (rect) {
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        // Nearest icon within its (generous) touch radius, scored by
        // distance relative to radius so a treasure beside the rocket
        // stays tappable; the rocket gets a small priority bonus.
        const score = (t: { id: string; x: number; y: number; r: number }) =>
          Math.hypot(x - t.x, y - t.y) / t.r - (t.id === "rocket" ? 0.15 : 0);
        const hit = [...hitTargets.current]
          .filter((t) => Math.hypot(x - t.x, y - t.y) <= t.r)
          .sort((a, b) => score(a) - score(b))[0];
        if (!hit) {
          // Blank space: close the bubble and return to the default
          // green-route-only view.
          closeMapInfo();
        } else if (mapInfoKey === hit.id) {
          // Tapping the same icon again closes its info. Closing the
          // rocket/destination also clears the selection (hiding the
          // deviation lines); closing a path marker keeps the rocket
          // selected so the record lines stay for further review.
          setMapInfoKey(null);
          if (hit.id === "rocket" || catalog.destinations.some((d) => d.id === hit.id)) {
            onClearSelection();
          }
        } else {
          // A different icon replaces the previous bubble (single
          // info at a time). Explored planets show info first; the
          // bubble's button zooms into the surface.
          mapInfoAnchor.current = { x: hit.x, y: hit.y };
          setMapInfoKey(hit.id);
          if (hit.id === "rocket") onSelectRocket();
          else if (hit.id.startsWith("path:")) {
            if (selected !== "rocket") onSelectRocket();
          } else if (catalog.destinations.some((d) => d.id === hit.id)) onSelectDest(hit.id);
          else onClearSelection();
        }
      }
    }
  };
  // Assigned each render; invoked from the native non-passive wheel
  // listener above so page zoom/scroll never triggers over the map.
  mapWheelRef.current = (deltaY: number) => {
    const factor = deltaY < 0 ? 1.12 : 0.89;
    const next = view.scale * factor;
    if (next > 2.6 && layer > 0) {
      setLayer(layer - 1);
      setView({ scale: 1.1, ox: 0, oy: 0 });
    } else if (next < 0.55 && layer < LAYERS.length - 1) {
      setLayer(layer + 1);
      setView({ scale: 1.6, ox: 0, oy: 0 });
    } else {
      setView((v) => ({ ...v, scale: Math.min(4, Math.max(0.45, next)) }));
    }
  };

  const L = LAYERS[layer] ?? LAYERS[0]!;

  // Info bubble content, derived fresh each render from the tapped
  // icon's key so rocket progress/ETA stay live while it is open.
  const buildMapInfo = (key: string): { title: string; lines: string[]; zoomPlanetId?: string } | null => {
    if (key === "rocket") {
      const lines: string[] = [];
      if (state.leg) {
        const from = destOf(state.leg.fromId);
        const to = destOf(state.leg.toId);
        const frac = Math.min(1, Math.max(0, traveledKm / state.leg.distanceKm));
        const a = anchorUnit(layer, state.leg.fromId);
        const b = anchorUnit(layer, state.leg.toId);
        // Canvas north is up (-y): 8-point compass of the heading.
        const dirs = ["東", "東南", "南", "西南", "西", "西北", "北", "東北"];
        const heading = dirs[Math.round(Math.atan2(b.uy - a.uy, b.ux - a.ux) / (Math.PI / 4) + 8) % 8];
        const lateral = state.shipLateral ?? 0;
        lines.push(`🧭 正往${heading}方前進，目標 ${to?.name ?? ""}（金色虛線箭頭＝接下來一小段預測方向）`);
        lines.push(`${from?.name ?? ""} → ${to?.name ?? ""}・進度 ${(frac * 100).toFixed(1)}%・剩餘 ${fmtKm(Math.max(0, state.leg.distanceKm - traveledKm))}`);
        const engine = catalog.engines.find((e) => e.id === state.engineId);
        if (state.pendingEvent) {
          lines.push("⏸ 事件處理中，航行暫停，抵達時間順延。");
        } else if (engine) {
          const effSpeed = engine.speedKmS * heroFactors(state, catalog).speedFactor;
          const remainGameSec = Math.max(0, state.leg.distanceKm - traveledKm) / effSpeed;
          const etaMs = Date.now() + (remainGameSec / Math.max(1, state.speed)) * 1000;
          lines.push(`🕐 預計抵達（台北時間）${fmtDateTime(etaMs)}・剩餘航程 ${fmtDuration(remainGameSec)}（遊戲時間）`);
        }
        lines.push(
          Math.abs(lateral) <= 0.05
            ? "🟢 在綠色目標航線上，未偏航。"
            : `🟠 偏航在航線${lateral < 0 ? "左" : "右"}側，預測方向正逐漸回正靠回航線。`,
        );
        lines.push(`偏航紀錄線已顯示（橘線＝偏航段，點標記看原因）；已偏航 ${state.deviationCount ?? 0} 次。再點火箭或空白關閉。`);
      } else {
        lines.push(
          state.phase === "prelaunch"
            ? "在台北發射場待命，尚未升空。"
            : `停靠${destOf(state.currentId)?.name ?? ""}，目前沒有航行中的目標航線。`,
        );
        lines.push(`船體 ${Math.round(state.hull)}%・船員 ${state.crew.length} 人・已偏航 ${state.deviationCount ?? 0} 次（偏航紀錄線已顯示）。`);
      }
      return { title: `🚀 ${state.shipName}（火箭）`, lines };
    }
    if (key.startsWith("treasure:")) {
      const t = (state.treasures ?? []).find((x) => `treasure:${x.id}` === key);
      if (!t) return null;
      return {
        title: `🎁 寶物點・${t.icon}${t.name}`,
        lines: [
          `在綠色航線${t.lateral < 0 ? "左" : "右"}側、航程約 ${Math.round(t.frac * 100)}% 處。`,
          readOnly
            ? "觀看模式只能看，不能偏航取得。"
            : `到座艙用搖桿往${t.lateral < 0 ? "左" : "右"}偏航靠近，經過時自動取得（耗少量燃料，偏航會記在火箭的紀錄線上）。`,
        ],
      };
    }
    if (key.startsWith("path:")) {
      const pt = (state.flightPath ?? []).find((x) => `path:${x.id}` === key);
      if (!pt) return null;
      return {
        title: pt.label,
        lines: [
          `${pt.segment === "deviation" ? "🟠 偏航段" : pt.segment === "planned" ? "原定航線" : "實際路徑"}${pt.at ? `・${fmtDateTime(pt.at)}` : ""}`,
          pt.detail,
        ],
      };
    }
    if (key.startsWith("base:")) {
      const base = state.bases.find((x) => `base:${x.id}` === key);
      if (!base) return null;
      return {
        title: `🏠 基地・${base.name}`,
        lines: [
          `位置：${base.locationId ? destOf(base.locationId)?.name ?? base.sourceName : base.sourceName}・等級 ${base.level}`,
          `建立於 ${fmtDateTime(base.establishedAt)}・距地球 ${fmtKm(base.distFromEarthKm)}`,
          "物資不足時可呼叫基地物資艙，與地球救援船競速抵達。",
        ],
      };
    }
    if (key.startsWith("rescue:")) {
      const m = state.supplyMissions.find((x) => `rescue:${x.id}` === key);
      if (!m) return null;
      const remainMin = Math.max(0, Math.ceil((m.etaAt - Date.now()) / 60000));
      return {
        title: `${m.source === "earth" ? "🚀 地球救援船" : "📦 基地物資艙"}・${m.sourceName}`,
        lines: [
          `正趕往火箭，預計 ${fmtDateTime(m.etaAt)} 抵達（約 ${remainMin} 分鐘）${m.extra ? "・額外補給" : ""}。`,
          m.economyIndex !== null ? `出發時世界經濟指數 ${m.economyIndex}（越高救援越快）。` : "基地就近支援，通常比地球救援快。",
        ],
      };
    }
    if (key === "pending") {
      const ev = state.pendingEvent;
      if (!ev) return null;
      const name = ev.bodyName ?? ev.title;
      return {
        title: ev.kind === "blackhole" ? `🕳 ${name}・引力警告` : ev.kind === "planet" ? `❓ ${name}・尚未探險` : `⚠ ${ev.title}`,
        lines: [
          ev.kind === "planet"
            ? "地圖只顯示剪影與位置，風格、地表與資源未解鎖；降落探險或掃描後才揭曉。"
            : ev.desc.length > 140 ? `${ev.desc.slice(0, 140)}…` : ev.desc,
          readOnly ? "觀看模式只能看，事件由操控者處理。" : "在主畫面事件面板選擇處理方式，逾時會自動繞過。",
        ],
      };
    }
    if (key.startsWith("scene:")) {
      const name = key.slice("scene:".length);
      const lines = SCENE_INFO[name];
      if (!lines) return null;
      return {
        title: `🌌 ${name}`,
        lines: [...lines, `第 ${layer + 1}/9 層・${L.name}（${L.scale}，對數尺度、非等比例）。再點一次關閉。`],
      };
    }
    if (key === "center") {
      return {
        title: `◎ ${L.center}`,
        lines: [
          `第 ${layer + 1}/9 層・${L.name}，尺度 ${L.scale}（對數尺度、非等比例，比例尺 ${L.ruler}）。`,
          L.desc,
          "拖曳平移、雙指或滾輪縮放可換層看更大／更小範圍；下方層級按鈕可直接跳到銀河系／本星系群／可觀測宇宙。",
        ],
      };
    }
    // Destination / catalog planet / explored custom body.
    const dest = catalog.destinations.find((d) => d.id === key);
    const planet = catalog.planets.find((pl) => pl.id === key);
    const body = explored.find((b) => b.id === key);
    const name = dest?.name ?? planet?.name ?? body?.name;
    if (!name) return null;
    const exploredHere = isExplored(key, name);
    const status = state.leg?.toId === key
      ? "🎯 目前目標"
      : !state.leg && state.currentId === key
        ? "🚀 火箭停靠中"
        : exploredHere ? "已探險" : "尚未探險";
    const lines: string[] = [];
    if (exploredHere) {
      if (body) {
        lines.push(`${body.desc}${body.resource ? ` 富含${body.resource}。` : ""}`);
        lines.push(`${body.diameterKm > 0 ? `直徑 ${body.diameterKm.toLocaleString()} km・` : ""}${body.type}・${body.ring}・${body.source}${body.exploredAt ? `・${fmtDateTime(body.exploredAt)}` : ""}`);
        if (body.note) lines.push(`紀錄：${body.note}`);
      } else if (dest) {
        lines.push(`${dest.desc}${dest.mineName ? ` 可採：${dest.mineName}。` : ""}`);
        lines.push(`${dest.diameterKm > 0 ? `直徑 ${dest.diameterKm.toLocaleString()} km・` : ""}${dest.bodyType}・${dest.ring}`);
      } else if (planet) {
        lines.push(planet.features);
        lines.push(`直徑 ${planet.diameterKm.toLocaleString()} km・${planet.type}・${planet.ring}`);
      }
    } else {
      lines.push("尚未探險：地圖只顯示剪影與「？」，風格、地表、直徑與資源未解鎖；抵達、降落探險或掃描發現後加入已探險清單。");
      if (dest) lines.push(readOnly ? "觀看模式不能設定航向。" : "仍可設為航向目標（下方資訊面板可出發）。");
    }
    if (dest) {
      lines.push(
        state.leg?.toId === key
          ? `距火箭剩餘 ${fmtKm(Math.max(0, state.leg.distanceKm - traveledKm))}（綠色航線終點）。`
          : `距地球 ${fmtKm(dest.distFromEarthKm)}。`,
      );
    }
    return {
      title: `${body?.style === "blackhole" ? "🕳" : exploredHere ? "🪐" : "❓"} ${name}・${status}`,
      lines,
      zoomPlanetId: exploredHere && (planet || body) ? key : undefined,
    };
  };
  const mapInfo = mapInfoKey ? buildMapInfo(mapInfoKey) : null;
  const mapInfoPos = mapInfoKey
    ? hitTargets.current.find((h) => h.id === mapInfoKey) ?? mapInfoAnchor.current
    : null;

  // Explored list (integrated into the map): only bodies already
  // arrived at / landed on / scanned / passed appear here with details.
  // Unexplored planets stay silhouettes on the map above.
  const earthPlanet = catalog.planets.find((pl) => pl.id === "earth");
  const styleName = (id: string) => catalog.planetStyles.find((s) => s.id === id)?.name ?? id;
  const planetStrip = (
    <div className="mt-2 min-w-0 max-w-full rounded border-2 border-[var(--border)] bg-[var(--bg)] px-2 py-2" aria-label="已探險清單">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-expanded={exploredOpen}
          aria-controls="explored-list-body"
          aria-label={exploredOpen ? "摺疊已探險清單" : "展開已探險清單"}
          className="flex min-w-0 items-center gap-2 text-left"
          onClick={toggleExplored}
        >
          <span className="pixel-font font-bold">🧭 已探險清單（{explored.length}）</span>
          <span className="shrink-0 rounded border border-[var(--border)] bg-[var(--surface2)] px-1.5 py-0.5 text-[11px] font-bold text-[var(--dim)]">
            {exploredOpen ? "▾ 摺疊" : "▸ 展開"}
          </span>
        </button>
        {exploredOpen && explored.length > 1 && (
          <span className="ml-auto flex shrink-0 gap-1.5">
            <button
              type="button"
              aria-label="向左滑動已探險清單"
              className="block-btn bg-[var(--surface2)] px-2.5 py-0.5 text-sm"
              onClick={() => scrollExplored(-1)}
            >‹</button>
            <button
              type="button"
              aria-label="向右滑動已探險清單"
              className="block-btn bg-[var(--surface2)] px-2.5 py-0.5 text-sm"
              onClick={() => scrollExplored(1)}
            >›</button>
          </span>
        )}
      </div>
      {exploredOpen && (
      <div id="explored-list-body">
      <p className="mt-1 text-[11px] text-[var(--dim)]">
        左右滑動看已探險的星球；未探險的星球在地圖上只顯示剪影與「？」，抵達、降落探險或掃描發現後才加入清單並揭曉風格與地表，未探險目標仍可航向。
      </p>
      {explored.length === 0 ? (
        <p className="mt-1 text-sm text-[var(--dim)]">尚未探險任何天體。地球是任務起點，發射後會出現在清單上。</p>
      ) : (
        <ul
          ref={exploredScrollRef}
          aria-label="已探險星球卡片列，可左右滑動"
          className="explored-scroll mt-2 flex max-w-full snap-x snap-mandatory gap-2 overflow-x-auto overscroll-x-contain pb-2"
          onTouchStart={(e) => e.stopPropagation()}
          onTouchEnd={(e) => e.stopPropagation()}
        >
          {explored.map((b) => {
            const active = planetFocus === b.id;
            const isDest = catalog.destinations.some((d) => d.id === b.id);
            return (
              <li key={b.id} className={`w-[min(78vw,300px)] shrink-0 snap-start rounded border-2 p-2 ${active ? "border-[var(--gold)] bg-[var(--surface2)]" : "border-[var(--border)]"}`}>
                <div className="flex items-start gap-2">
                  <span
                    className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-2 border-black text-base"
                    style={{ background: b.style === "blackhole" ? "#000" : b.color, boxShadow: b.ring.includes("環") || b.ring.includes("吸積") ? "0 0 0 4px rgba(232,210,154,0.4)" : undefined }}
                    aria-hidden
                  >
                    {b.style === "blackhole" ? "🕳" : b.kind === "asteroid" ? "☄️" : "🪐"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold">
                      {b.name}
                      <span className="ml-2 text-xs font-normal text-[var(--gold)]">{styleName(b.style)}・{b.type}</span>
                    </p>
                    <p className="text-xs text-[var(--dim)]">
                      {b.diameterKm > 0 ? `直徑 ${b.diameterKm.toLocaleString()} km・` : ""}{b.ring}
                      {b.resource ? `・富含${b.resource}` : ""}・{b.source}
                      {b.exploredAt ? `・${fmtDateTime(b.exploredAt)}` : ""}
                    </p>
                    <p className="mt-0.5 line-clamp-3 text-xs">{b.desc}</p>
                    {b.note && <p className="mt-0.5 line-clamp-2 text-[11px] text-[var(--dim)]">紀錄：{b.note}</p>}
                    <div className="mt-1.5 flex flex-wrap gap-2">
                      <button
                        type="button"
                        aria-label={`查看${b.name}細節`}
                        aria-pressed={active}
                        className={`block-btn px-2.5 py-1 text-xs ${active ? "bg-[var(--gold)] text-black" : "bg-[var(--surface2)]"}`}
                        onClick={() => setPlanetFocus(active ? null : b.id)}
                      >
                        🔍 查看細節／放大地表
                      </button>
                      {isDest && (
                        <button
                          type="button"
                          aria-label={`選取${b.name}為航向目標`}
                          className="block-btn bg-[var(--surface2)] px-2.5 py-1 text-xs"
                          onClick={() => onSelectDest(b.id)}
                        >
                          ◎ 選為航向目標
                        </button>
                      )}
                      {isDest && !readOnly && props.onDepart && (
                        <button
                          type="button"
                          aria-label={`航向${b.name}`}
                          disabled={state.phase !== "arrived" || state.currentId === b.id}
                          className="block-btn bg-[var(--accent)] px-2.5 py-1 text-xs text-[var(--on-accent)]"
                          onClick={() => props.onDepart?.(b.id)}
                        >
                          航向{b.name}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {explored.some((b) => b.diameterKm > 0) && (
        <div className="mt-2 border-t border-[var(--border)] pt-2" aria-label="已探險天體直徑比例對照">
          <p className="text-[11px] text-[var(--dim)]">已探險天體直徑線性比例（只呈現探險過的；小天體有最小顯示尺寸）：</p>
          <div
            className="explored-scroll mt-1 flex max-w-full items-end gap-x-3 overflow-x-auto overscroll-x-contain pb-1"
            aria-label="已探險天體直徑比例，可左右滑動"
            onTouchStart={(e) => e.stopPropagation()}
            onTouchEnd={(e) => e.stopPropagation()}
          >
            {explored.filter((b) => b.diameterKm > 0).map((b) => {
              const px = Math.max(5, Math.min(88, (b.diameterKm / 139820) * 88));
              return (
                <button
                  key={b.id}
                  type="button"
                  aria-label={`比例對照放大${b.name}，直徑 ${b.diameterKm.toLocaleString()} 公里`}
                  className="flex shrink-0 flex-col items-center gap-1"
                  onClick={() => setPlanetFocus(b.id)}
                >
                  <span className="block rounded-full border-2 border-black" style={{ width: px, height: px, background: b.color }} aria-hidden />
                  <span className="text-[11px] text-[var(--dim)]">{b.name}</span>
                  <span className="pixel-font text-[10px] text-[var(--dim)]">{b.diameterKm.toLocaleString()} km</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="mt-2 border-t border-[var(--border)] pt-2 text-[11px] text-[var(--dim)]" aria-label="飛行路徑圖例">
        <span className="font-bold text-[var(--accent)]">— 綠色目標航線（預設只顯示這條）</span>
        {showPath ? (
          <>
            <span className="ml-2 text-[var(--orange)]">— 偏航紀錄段</span>
            <span className="ml-2 text-[#a0beff]">- - 過去原定航線</span>
            <span className="ml-2 text-[var(--gold)]">- - 預測方向（火箭前方一小段）</span>
            <span className="ml-2">點紀錄標記看偏航原因；再點火箭或空白回到只看綠線。</span>
          </>
        ) : (
          <span className="ml-2">點火箭顯示偏航紀錄線與預測方向；點其他 icon 看資訊，再點一次關閉。</span>
        )}
        <span className="ml-2">🎁 寶物點（座艙搖桿偏航取得）</span>
        {(state.deviationCount ?? 0) > 0 && <span className="ml-2">已偏航 {state.deviationCount} 次</span>}
        {(state.treasureCollectedCount ?? 0) > 0 && <span className="ml-2">已取得寶物 {state.treasureCollectedCount} 件</span>}
      </div>
      </div>
      )}
    </div>
  );

  if (focusPlanet) {
    const ratio = earthPlanet ? focusPlanet.diameterKm / earthPlanet.diameterKm : 1;
    const detailLabel =
      planetZoom < 1.6 ? "全貌：條紋／光環／大陸輪廓"
        : planetZoom < 3 ? "放大：雲層、隕石坑、極冠浮現"
          : planetZoom < 5 ? "再放大：方塊地表紋理變細"
            : "極近：地表細節（地球可見城市燈火）";
    return (
      <div>
        <div className="relative overflow-hidden rounded border-[3px] border-black bg-[#05081a]">
          <canvas
            ref={planetCanvasRef}
            width={720}
            height={460}
            style={{ aspectRatio: "720 / 460" }}
            className="pixelated block h-auto w-full cursor-grab touch-none select-none overscroll-none active:cursor-grabbing"
            role="img"
            aria-label={`${focusPlanet.name}放大畫面，${focusPlanet.features}，目前放大 ${planetZoom.toFixed(1)} 倍，可拖曳平移、雙指或滾輪縮放`}
            onPointerDown={(e) => {
              (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
              planetPointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
              if (planetPointers.current.size === 2) {
                const [a, b] = [...planetPointers.current.values()];
                if (a && b) planetPinchDist.current = Math.hypot(a.x - b.x, a.y - b.y);
              }
            }}
            onPointerMove={(e) => {
              const prev = planetPointers.current.get(e.pointerId);
              if (!prev) return;
              const dx = e.clientX - prev.x;
              const dy = e.clientY - prev.y;
              planetPointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
              if (planetPointers.current.size === 2) {
                // Pinch zoom stays inside this canvas (touch-action:none
                // plus the gesture/wheel interception above keep the
                // page itself from zooming and turning black).
                const [a, b] = [...planetPointers.current.values()];
                if (a && b) {
                  const dist = Math.hypot(a.x - b.x, a.y - b.y);
                  if (planetPinchDist.current > 0) {
                    const ratio = dist / planetPinchDist.current;
                    setPlanetZoom((z) => Math.min(8, Math.max(1, z * ratio)));
                  }
                  planetPinchDist.current = dist;
                }
              } else if (planetPointers.current.size === 1) {
                const rect = (e.target as HTMLCanvasElement).getBoundingClientRect();
                const scaleX = 720 / rect.width, scaleY = 460 / rect.height;
                setPlanetPan((pan) => clampPlanetPan(
                  { x: pan.x + dx * scaleX, y: pan.y + dy * scaleY },
                  planetZoom,
                ));
              }
            }}
            onPointerUp={(e) => {
              planetPointers.current.delete(e.pointerId);
              if (planetPointers.current.size < 2) planetPinchDist.current = 0;
            }}
            onPointerCancel={(e) => {
              planetPointers.current.delete(e.pointerId);
              planetPinchDist.current = 0;
            }}
            onDoubleClick={(e) => {
              e.preventDefault();
              setPlanetZoom((z) => (z > 1.05 ? 1 : 2.5));
              setPlanetPan({ x: 0, y: 0 });
            }}
          />
          <div className="pointer-events-none absolute left-2 top-2 rounded bg-black/60 px-2 py-1 text-xs">
            <span className="pixel-font font-bold text-[var(--gold)]">
              {focusExplored?.style === "blackhole" ? "🕳" : "🪐"} {focusPlanet.name}{focusPlanet.diameterKm > 0 ? `・直徑 ${focusPlanet.diameterKm.toLocaleString()} km` : ""}
            </span>
            <span className="ml-2 text-[var(--dim)]">
              地球的 {ratio >= 1 ? `${ratio.toFixed(1)} 倍` : `${ratio.toFixed(2)} 倍`}・{focusPlanet.type}・{focusPlanet.ring}
            </span>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="block-btn bg-[var(--orange)] px-3 py-1.5 text-sm text-black"
            onClick={() => setPlanetFocus(null)}
          >
            ← 回宇宙地圖
          </button>
          <span className="text-sm text-[var(--dim)]">{focusPlanet.features}</span>
          {focusExplored && (
            <span className="text-xs text-[var(--dim)]">
              {styleName(focusExplored.style)}・{focusExplored.source}
              {focusExplored.exploredAt ? `・${fmtDateTime(focusExplored.exploredAt)}` : ""}
              {focusExplored.note ? `・紀錄：${focusExplored.note}` : ""}
            </span>
          )}
          {focusExplored && catalog.destinations.some((d) => d.id === focusExplored.id) && !readOnly && props.onDepart && (
            <button
              type="button"
              aria-label={`航向${focusExplored.name}`}
              disabled={state.phase !== "arrived" || state.currentId === focusExplored.id}
              className="block-btn bg-[var(--accent)] px-3 py-1.5 text-sm text-[var(--on-accent)]"
              onClick={() => props.onDepart?.(focusExplored.id)}
            >
              航向{focusExplored.name}
            </button>
          )}
        </div>
        <div className="mt-1 flex items-center gap-2">
          <button
            type="button" aria-label="縮小星球"
            className="block-btn bg-[var(--surface2)] px-3 py-1 text-lg"
            onClick={() => setPlanetZoom((z) => Math.max(1, z / 1.4))}
          >−</button>
          <input
            type="range" min={1} max={8} step={0.1} value={planetZoom}
            aria-label="星球放大倍率"
            className="min-w-0 flex-1 accent-[var(--gold)]"
            onChange={(e) => setPlanetZoom(Number(e.target.value))}
          />
          <button
            type="button" aria-label="放大星球看細節"
            className="block-btn bg-[var(--gold)] px-3 py-1 text-lg text-black"
            onClick={() => setPlanetZoom((z) => Math.min(8, z * 1.4))}
          >＋</button>
          <span className="pixel-font text-sm font-bold">{planetZoom.toFixed(1)}x</span>
          <button
            type="button"
            className="block-btn bg-[var(--surface2)] px-2.5 py-1 text-sm"
            onClick={() => { setPlanetZoom(1); setPlanetPan({ x: 0, y: 0 }); }}
          >回到全貌</button>
        </div>
        <p className="mt-1 text-xs text-[var(--dim)]">
          {detailLabel}・拖曳平移、雙指 pinch 或滾輪在畫面內縮放、雙擊切換倍率，不會放大整個網頁。地表為程序生成方塊材質，非真實照片。
        </p>
        {planetStrip}
      </div>
    );
  }

  return (
    <div>
      <div ref={wrapRef} className="relative overflow-hidden rounded border-[3px] border-black">
        <canvas
          ref={canvasRef}
          style={{ width: size.w, height: size.h, touchAction: "none" }}
          className="pixelated block cursor-grab touch-none select-none overscroll-none active:cursor-grabbing"
          aria-label={`宇宙地圖：${L.name}，預設只顯示綠色目標航線，點火箭顯示偏航紀錄與預測方向，點其他圖示看資訊，再點一次關閉，可拖曳平移、滾輪或雙指縮放`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={(e) => {
            pointers.current.delete(e.pointerId);
            dragInfo.current.pinchDist = 0;
          }}
        />
        <div className="pointer-events-none absolute left-2 top-2 max-w-[calc(100%-16px)] rounded bg-black/60 px-2 py-1 text-xs">
          <span className="pixel-font font-bold text-[var(--gold)]">第 {layer + 1}/9 層・{L.name}</span>
          <span className="ml-2 text-[var(--dim)]">
            尺度 {L.scale}・對數尺度非等比例・<span className="font-bold text-[var(--accent)]">綠線＝目標航線</span>
            {showPath ? "・偏航紀錄＋預測方向顯示中" : "・點火箭看偏航／預測，點 icon 看資訊"}
          </span>
        </div>
        {follow && (
          <div className="pointer-events-none absolute bottom-2 right-2 rounded bg-black/60 px-2 py-1 text-xs font-bold text-[var(--accent)]">
            ◎ 跟隨火箭中
          </div>
        )}
        {mapInfo && mapInfoPos && (() => {
          const bubbleW = Math.min(280, size.w - 16);
          const left = Math.min(Math.max(mapInfoPos.x - bubbleW / 2, 8), Math.max(8, size.w - bubbleW - 8));
          const above = mapInfoPos.y > size.h * 0.45;
          return (
            <div
              role="status"
              aria-label={`${mapInfo.title}資訊`}
              className="absolute z-10 rounded border-2 border-[var(--gold)] bg-[rgba(10,16,34,0.97)] p-2.5 shadow-[0_4px_0_rgba(0,0,0,0.55)]"
              style={{
                width: bubbleW,
                left,
                top: above ? mapInfoPos.y - 36 : mapInfoPos.y + 36,
                transform: above ? "translateY(-100%)" : undefined,
                maxHeight: size.h - 16,
                overflowY: "auto",
              }}
              onPointerDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              onTouchEnd={(e) => e.stopPropagation()}
            >
              <div className="flex items-start gap-2">
                <p className="min-w-0 flex-1 text-sm font-bold text-[var(--gold)]">{mapInfo.title}</p>
                <button
                  type="button"
                  aria-label="關閉地圖資訊"
                  className="block-btn shrink-0 bg-[var(--bg)] px-2 py-0.5 text-xs"
                  onClick={closeMapInfo}
                >
                  ✕ 關閉
                </button>
              </div>
              {mapInfo.lines.map((line, i) => (
                <p key={i} className="mt-1 text-xs leading-relaxed text-[var(--text)]">{line}</p>
              ))}
              {mapInfo.zoomPlanetId && (
                <button
                  type="button"
                  aria-label={`放大查看${mapInfo.title}地表`}
                  className="block-btn mt-2 bg-[var(--gold)] px-2.5 py-1 text-xs text-black"
                  onClick={() => {
                    setPlanetFocus(mapInfo.zoomPlanetId!);
                    setMapInfoKey(null);
                  }}
                >
                  🔍 放大看地表
                </button>
              )}
            </div>
          );
        })()}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="block-btn bg-[var(--orange)] px-3 py-1.5 text-sm text-black" onClick={locateRocket}>
          ◎ 定位火箭
        </button>
        <button
          type="button"
          aria-pressed={follow}
          className={`block-btn px-3 py-1.5 text-sm ${follow ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface2)]"}`}
          onClick={() => {
            if (!follow) locateRocket();
            setFollow((f) => !f);
          }}
        >
          跟隨火箭：{follow ? "開" : "關"}
        </button>
        {layer < 5 ? (
          <button
            type="button"
            aria-label="拉遠地圖看銀河系星系層級"
            className="block-btn bg-[#3b2a6b] px-3 py-1.5 text-sm text-[#e8dcff]"
            onClick={() => { setLayer(5); setView({ scale: 1, ox: 0, oy: 0 }); }}
          >
            🌌 拉遠看銀河系
          </button>
        ) : (
          <button
            type="button"
            aria-label="回到火箭所在的太陽系層級"
            className="block-btn bg-[#3b2a6b] px-3 py-1.5 text-sm text-[#e8dcff]"
            onClick={locateRocket}
          >
            ◎ 回到火箭層級
          </button>
        )}
        <button
          type="button"
          aria-pressed={showPath}
          aria-label={showPath ? "關閉偏航紀錄與預測方向，回到只看綠色航線" : "顯示偏航紀錄與預測方向"}
          className={`block-btn px-3 py-1.5 text-sm ${showPath ? "bg-[var(--gold)] text-black" : "bg-[var(--surface2)]"}`}
          onClick={() => {
            if (showPath) closeMapInfo();
            else {
              setMapInfoKey("rocket");
              onSelectRocket();
            }
          }}
        >
          {showPath ? "🚀 關閉偏航紀錄" : "🚀 偏航紀錄／預測方向"}
        </button>
        <span className="self-center text-xs text-[var(--dim)]">預設只看綠色目標航線；點火箭看偏航紀錄與前方預測，點星球／寶物／黑洞等 icon 看資訊，再點一次關閉</span>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          aria-label="拉遠地圖看更大範圍（往星系層級）"
          className="block-btn bg-[var(--surface2)] px-3 py-1 text-lg"
          onClick={() => {
            if (layer < LAYERS.length - 1) setLayer(layer + 1);
            setView({ scale: 1, ox: 0, oy: 0 });
          }}
        >
          −
        </button>
        <input
          type="range"
          min={0}
          max={LAYERS.length - 1}
          step={1}
          value={layer}
          aria-label="宇宙縮放層級（地球月球到可觀測宇宙）"
          className="min-w-0 flex-1 accent-[var(--accent)]"
          onChange={(e) => {
            setLayer(Number(e.target.value));
            setView({ scale: 1, ox: 0, oy: 0 });
          }}
        />
        <button
          type="button"
          aria-label="拉近地圖看更小範圍（往太陽系層級）"
          className="block-btn bg-[var(--surface2)] px-3 py-1 text-lg"
          onClick={() => {
            if (layer > 0) setLayer(layer - 1);
            setView({ scale: 1, ox: 0, oy: 0 });
          }}
        >
          ＋
        </button>
      </div>
      <div className="explored-scroll mt-2 flex gap-1.5 overflow-x-auto pb-1" role="group" aria-label="地圖尺度層級（左右滑動選層）">
        {LAYERS.map((l, i) => (
          <button
            key={l.name}
            type="button"
            aria-label={`切換到第${i + 1}層${l.name}（${l.scale}）`}
            aria-pressed={i === layer}
            className={`block-btn shrink-0 whitespace-nowrap px-2.5 py-1.5 text-xs ${i === layer ? "bg-[var(--gold)] font-bold text-black" : i >= 5 ? "bg-[#3b2a6b] text-[#e8dcff]" : "bg-[var(--surface2)]"}`}
            onClick={() => {
              setLayer(i);
              setView({ scale: 1, ox: 0, oy: 0 });
            }}
          >
            {i + 1}・{l.short}
          </button>
        ))}
      </div>
      <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
        <span className="font-bold text-[var(--gold)]">第 {layer + 1}/9 層・{L.name}</span>
        （{L.scale}・對數尺度、非等比例・比例尺 {L.ruler}）：{L.desc}
      </p>
      {planetStrip}
    </div>
  );
}

// --------------------------------------------------------------------- app

// Launch overlay lifetime. Progress and completion are derived from the
// wall-clock start timestamp (never from accumulated timer ticks), so if
// iOS WebView throttles/freezes timers mid-animation, the first tick after
// it resumes jumps straight to the correct progress — or finishes.
const LAUNCH_ANIM_MS = 4200;

const DEFAULT_NAMES = ["阿哲", "小芸", "大熊", "米亞", "老陳", "小葵", "阿凱", "星野"];
const DEFAULT_ITEMS: Record<string, number> = {
  food: 8, water: 8, oxygen: 10, fuel: 6, medicine: 4, parts: 6, solar: 3,
  seeds: 2, drill: 1, armorplate: 3, laserparts: 2, missiles: 3, comms: 1, books: 2,
};

export function App() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ["mission"],
    queryFn: () => api.getState({}),
    refetchInterval: 15000,
    // A transient web/network failure should recover by itself instead of
    // stranding the player on an error; the mission lives server-side.
    retry: 3,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
    refetchOnWindowFocus: true,
  });
  // Read-only friend/spectator view (e.g. a Pinggy link shared so a friend
  // can watch progress): opened with #spectator=1, or toggled in the status
  // bar. It renders progress only — no control buttons at all — so watching
  // can never change or reset the mission.
  const [spectatorLocked] = useState(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    return params.get("spectator") === "1" || params.get("view") === "spectator";
  });
  const [spectator, setSpectator] = useState(spectatorLocked);
  const setSpectatorMode = (on: boolean) => {
    setSpectator(on);
    const params = new URLSearchParams(window.location.hash.slice(1));
    if (on) params.set("spectator", "1");
    else params.delete("spectator");
    const hash = params.toString();
    window.history.replaceState(null, "", hash ? `#${hash}` : window.location.pathname + window.location.search);
  };
  const [nowMs, setNowMs] = useState(Date.now());
  useEffect(() => {
    const iv = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(iv);
  }, []);

  // Control is fully open for now (no key gate); the server keeps the auth
  // structure so locking can return later without a migration.
  const [notice, setNotice] = useState("");
  // null = auto: frame the rocket's current leg/home (Earth orbit at start),
  // never default to a Sun-centered view that hides where the rocket is.
  const [layerChoice, setLayerChoice] = useState<number | null>(null);
  const [selected, setSelected] = useState<string | null>(null); // "rocket" | dest id
  // Three screens: swipe left from main -> lounge (crew living quarters),
  // swipe right -> cockpit (weapons). Tabs, edge buttons, edge swipes and
  // arrow keys all switch; map dragging never triggers a screen change
  // because swipes must start at the screen edge.
  const [screen, setScreen] = useState<"lounge" | "main" | "cockpit">("main");
  const [screenFrom, setScreenFrom] = useState(24);
  const goScreen = (next: "lounge" | "main" | "cockpit") => {
    const order = { lounge: 0, main: 1, cockpit: 2 } as const;
    setScreenFrom(order[next] > order[screen] ? 24 : -24);
    setScreen(next);
  };
  const goSwipe = (dir: "left" | "right") => {
    // User's gesture mapping: push right -> cockpit, swipe left -> lounge;
    // the reverse swipe returns to the main screen.
    if (screen === "main") goScreen(dir === "right" ? "cockpit" : "lounge");
    else if (screen === "cockpit" && dir === "left") goScreen("main");
    else if (screen === "lounge" && dir === "right") goScreen("main");
  };
  const swipeRef = useRef<{ x: number; y: number; edge: boolean } | null>(null);
  const swipeHandlers = {
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      swipeRef.current = {
        x: t.clientX, y: t.clientY,
        edge: t.clientX <= 44 || t.clientX >= window.innerWidth - 44,
      };
    },
    onTouchEnd: (e: React.TouchEvent) => {
      const start = swipeRef.current;
      swipeRef.current = null;
      const t = e.changedTouches[0];
      if (!start || !t || !start.edge) return;
      const dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        goSwipe(dx > 0 ? "right" : "left");
      }
    },
  };
  // 0 = no overlay; otherwise the wall-clock ms when the launch animation
  // started. Only set by a successful launch in this session, so reopening
  // an already-launched mission never replays it.
  const [launchAnim, setLaunchAnim] = useState(0);
  const [launchNow, setLaunchNow] = useState(0);
  const [confirmReset, setConfirmReset] = useState(false);
  const [planetFocus, setPlanetFocus] = useState<string | null>(null);
  const [selectedCrewName, setSelectedCrewName] = useState<string | null>(null);
  // Floating small Earth-photo card for the star-crew list below: first
  // tap pops the small photo, tapping it opens the full file above.
  const [crewFloatName, setCrewFloatName] = useState<string | null>(null);
  // Tap anywhere else (not the float, not a crew row) closes the float;
  // tapping another crew row swaps it via tapCrew below.
  useEffect(() => {
    if (!crewFloatName) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-crew-float], [data-crew-tap]")) return;
      setCrewFloatName(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCrewFloatName(null);
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [crewFloatName]);

  // Auto-finish the launch animation at its deadline. Three independent
  // paths, all comparing Date.now() against the start timestamp: a render
  // tick, a deadline timeout, and visibility/focus regain (the case where
  // iOS froze timers while the app was backgrounded or the screen locked).
  useEffect(() => {
    if (launchAnim <= 0) return;
    const deadline = launchAnim + LAUNCH_ANIM_MS;
    const check = () => {
      const now = Date.now();
      if (now >= deadline) setLaunchAnim(0);
      else setLaunchNow(now);
    };
    check();
    const iv = setInterval(check, 50);
    const to = setTimeout(check, Math.max(0, deadline - Date.now()) + 60);
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    // If timers were frozen, the user's next tap/keypress also re-checks
    // the deadline against the wall clock and dismisses a finished overlay.
    window.addEventListener("pointerdown", check, true);
    window.addEventListener("keydown", check, true);
    return () => {
      clearInterval(iv);
      clearTimeout(to);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
      window.removeEventListener("pointerdown", check, true);
      window.removeEventListener("keydown", check, true);
    };
  }, [launchAnim]);

  // prelaunch setup (local until launch)
  const [crewCount, setCrewCount] = useState(4);
  const [names, setNames] = useState<string[]>(DEFAULT_NAMES);
  const [engineId, setEngineId] = useState("ion");
  const [items, setItems] = useState<Record<string, number>>(DEFAULT_ITEMS);
  const [setupSpeed, setSetupSpeed] = useState(60);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["mission"] });
  const onError = (e: unknown) => setNotice(friendlyError(e));

  const simpleMut = useMutation({
    mutationFn: async (fn: () => Promise<{ message?: string; ok?: boolean }>) => await fn(),
    onSuccess: (r) => {
      if (r.message) setNotice(r.message);
      invalidate();
    },
    onError,
    onSettled: invalidate,
  });
  const run = (fn: () => Promise<{ message?: string; ok?: boolean }>) => simpleMut.mutate(fn);

  const data = query.data;
  const state = data?.state;
  const catalog = data?.catalog;

  const engine = catalog?.engines.find((e) => e.id === state?.engineId);
  const heroFx = state && catalog ? heroFactors(state, catalog) : null;
  const effectiveSpeedKmS = engine ? engine.speedKmS * (heroFx?.speedFactor ?? 1) : 0;
  const traveledKm = useMemo(() => {
    if (!state?.leg || !engine) return 0;
    const elapsedReal = Math.max(0, (nowMs - query.dataUpdatedAt) / 1000);
    const extra = state.pendingEvent ? 0 : effectiveSpeedKmS * elapsedReal * state.speed;
    return Math.min(state.leg.distanceKm, state.leg.traveledKm + extra);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, engine, nowMs, query.dataUpdatedAt, effectiveSpeedKmS]);

  // When a hazard event's response deadline passes, refetch so the server
  // auto-bypasses it and travel resumes — deadline is an absolute
  // timestamp, so this also fires correctly after iOS froze timers.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) return;
      if (target.closest("[data-crosshair]")) return;
      goSwipe(e.key === "ArrowRight" ? "right" : "left");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen]);

  // Attack event: jump straight to the cockpit once per event so the
  // player can aim before the 60-second deadline auto-bypasses it.
  const alienEventId =
    state?.pendingEvent &&
    (state.pendingEvent.kind === "aliens" || state.pendingEvent.kind === "alienCreature")
      ? state.pendingEvent.id
      : null;
  const promptedEventRef = useRef<string | null>(null);
  useEffect(() => {
    if (!alienEventId || spectator) return;
    if (promptedEventRef.current === alienEventId) return;
    promptedEventRef.current = alienEventId;
    setScreen("cockpit");
    setNotice("⚠ 攻擊事件！已切換到座艙：移動十字準星對準敵方移動中的弱點，點擊發射武器。");
  }, [alienEventId, spectator]);

  const eventDeadline = state?.pendingEvent?.deadlineAt;
  useEffect(() => {
    if (!eventDeadline) return;
    const ms = eventDeadline - Date.now();
    const to = setTimeout(() => queryClient.invalidateQueries({ queryKey: ["mission"] }), Math.max(0, ms) + 600);
    return () => clearTimeout(to);
  }, [eventDeadline, queryClient]);

  // Error first: previously the loading branch swallowed query failures
  // (state stays undefined), so a failed load spun forever instead of
  // offering a retry. Cached state still renders below with a banner.
  if (query.error && (!state || !catalog)) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[var(--bg)] px-4 text-center text-[var(--text)]">
        <p className="pixel-font text-lg font-bold">無法讀取任務狀態</p>
        <p className="max-w-md text-sm text-[var(--dim)]">{friendlyError(query.error)}</p>
        <button
          type="button"
          className="block-btn min-h-12 bg-[var(--accent)] px-6 py-2 text-[var(--on-accent)]"
          disabled={query.isFetching}
          onClick={() => query.refetch()}
        >
          {query.isFetching ? "重新連線中…" : "重新載入任務"}
        </button>
      </div>
    );
  }
  if (query.isPending || !state || !catalog) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] text-[var(--text)]">
        <p className="pixel-font">連線到台北任務控制中心…</p>
      </div>
    );
  }

  const destOf = (id: string) => catalog.destinations.find((d) => d.id === id) ?? catalog.destinations[0]!;
  const currentDest = destOf(state.currentId);
  const legDest = state.leg ? destOf(state.leg.toId) : null;
  const legFrac = state.leg ? Math.min(1, traveledKm / state.leg.distanceKm) : 0;
  const remainingGameSec = state.leg && engine ? (state.leg.distanceKm - traveledKm) / effectiveSpeedKmS : 0;
  const etaRealMs = nowMs + (remainingGameSec / state.speed) * 1000;
  const beta = engine ? Math.min(engine.speedKmS / 299792.458, 0.999) : 0;
  const dilation = Math.sqrt(1 - beta * beta);

  const setupWeight =
    crewCount * catalog.crewWeightKg +
    catalog.items.reduce((sum, i) => sum + (items[i.id] ?? 0) * i.weightKg, 0);
  const overweight = setupWeight > catalog.weightLimitKg;
  const stockOf = (resource: string) =>
    catalog.items
      .filter((i) => i.resource === resource)
      .reduce((sum, i) => sum + (items[i.id] ?? 0) * i.amount, 0);
  const enduranceDays = Math.floor(
    Math.min(stockOf("food") / (0.9 * crewCount), stockOf("water") / (2.2 * crewCount), stockOf("oxygen") / (0.84 * crewCount)),
  );

  const phaseLabel =
    state.phase === "prelaunch"
      ? "尚未出發・台北發射場待命"
      : state.phase === "traveling"
        ? `航行中：${destOf(state.leg!.fromId).name} → ${legDest?.name}`
        : state.currentId === "earth"
          ? "已升空・地球軌道待命"
          : `停靠中：${currentDest.name}`;

  const layer = layerChoice ?? bestLayerFor(state);
  const currentDistKm = state.leg
    ? destOf(state.leg.fromId).distFromEarthKm +
      (destOf(state.leg.toId).distFromEarthKm - destOf(state.leg.fromId).distFromEarthKm) * legFrac
    : currentDest.distFromEarthKm;
  const positionLabel =
    state.phase === "prelaunch"
      ? "台北發射場（尚未升空）"
      : state.leg
        ? `${destOf(state.leg.fromId).name} → ${legDest?.name} 航行中（${(legFrac * 100).toFixed(1)}%）`
        : state.currentId === "earth"
          ? "地球軌道（台北上空）"
          : `停靠${currentDest.name}`;
  const selectedDest = selected && selected !== "rocket" ? destOf(selected) : null;
  const exploredIds = new Set((state.exploredBodies ?? []).map((b) => b.id));
  const destExplored = (id: string) => exploredIds.has(id);
  const departTo = (id: string) => run(async () => await api.depart({ destinationId: id }));
  const eventSecondsLeft = state.pendingEvent?.deadlineAt
    ? Math.max(0, Math.ceil((state.pendingEvent.deadlineAt - nowMs) / 1000))
    : null;
  const crewN = Math.max(1, state.crew.length);
  const daysLeft = (k: string) => {
    const meta = RESOURCE_META[k];
    if (!meta?.perDay) return null;
    return (state.resources[k] ?? 0) / meta.perDay(crewN, state.tech);
  };
  const endurance = Math.min(daysLeft("food") ?? 0, daysLeft("water") ?? 0, daysLeft("oxygen") ?? 0);
  const aliveCrewList = state.crew.filter((c) => c.alive !== false);
  const avgHealth = aliveCrewList.length ? aliveCrewList.reduce((a, c) => a + c.health, 0) / aliveCrewList.length : 0;
  const avgMorale = aliveCrewList.length ? aliveCrewList.reduce((a, c) => a + c.morale, 0) / aliveCrewList.length : 0;
  const selectRocket = () => setSelected("rocket");

  // Launch progress from timestamps: even if the CSS animation or timers
  // are frozen by the WebView, position is recomputed from elapsed real
  // time on every render, and past the deadline the overlay is gone.
  // Date.now() at render too: any re-render after the deadline (refetch,
  // interaction) hides a finished overlay even if every timer was frozen.
  const launchElapsed = launchAnim > 0 ? Math.max(launchNow, nowMs, Date.now()) - launchAnim : 0;
  const showLaunch = launchAnim > 0 && launchElapsed < LAUNCH_ANIM_MS;
  const launchFrac = showLaunch ? Math.min(1, Math.max(0, launchElapsed / LAUNCH_ANIM_MS)) : 0;
  const launchEased = launchFrac * launchFrac * (3 - 2 * launchFrac); // smoothstep
  const launchYvh = -10 - launchEased * 84; // on the pad (visible) → off-screen top
  const launchScale = 1 - launchEased * 0.45;
  const launchAltitudeKm = Math.round(launchEased * 400); // ~ISS orbit height

  const alienAlert = !!alienEventId;
  const screenNav = (
    <nav aria-label="三個畫面切換" className="block-panel mt-3 px-2 py-2">
      <div className="flex items-stretch gap-2" role="tablist" aria-label="畫面頁籤">
        <button
          type="button" role="tab" aria-selected={screen === "lounge"}
          aria-label="切換到船艙休息室（向左滑）"
          className={`block-btn min-h-12 flex-1 px-2 py-2 text-sm sm:text-base ${screen === "lounge" ? "bg-[var(--gold)] text-black" : "bg-[var(--surface2)]"}`}
          onClick={() => goScreen("lounge")}
        >
          ← 🛋️ 休息室
          <span className="block whitespace-nowrap text-[11px] font-normal opacity-80"><span className="sm:hidden">船員生活</span><span className="hidden sm:inline">向左滑・船員生活／英雄／植物</span></span>
        </button>
        <button
          type="button" role="tab" aria-selected={screen === "main"}
          aria-label="切換到主畫面（宇宙地圖與任務控制）"
          className={`block-btn min-h-12 flex-1 px-2 py-2 text-sm sm:text-base ${screen === "main" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface2)]"}`}
          onClick={() => goScreen("main")}
        >
          🗺️ 主畫面
          <span className="block whitespace-nowrap text-[11px] font-normal opacity-80"><span className="sm:hidden">地圖・控制</span><span className="hidden sm:inline">宇宙地圖・任務控制</span></span>
        </button>
        <button
          type="button" role="tab" aria-selected={screen === "cockpit"}
          aria-label="切換到太空艙座艙（向右推，武器瞄準）"
          className={`block-btn min-h-12 flex-1 px-2 py-2 text-sm sm:text-base ${screen === "cockpit" ? "bg-[var(--red)] text-white" : "bg-[var(--surface2)]"}`}
          onClick={() => goScreen("cockpit")}
        >
          🎛️ 座艙 →
          <span className="block whitespace-nowrap text-[11px] font-normal opacity-80">
            <span className="sm:hidden">武器瞄準{alienAlert ? "・⚠！" : ""}</span>
            <span className="hidden sm:inline">向右推・武器瞄準{alienAlert ? "・⚠ 攻擊中！" : ""}</span>
          </span>
        </button>
      </div>
      <div className="mt-1.5 flex items-center justify-center gap-2" aria-hidden>
        {(["lounge", "main", "cockpit"] as const).map((id) => (
          <span
            key={id}
            className={`h-2.5 w-2.5 rounded-full border border-black ${screen === id ? "bg-[var(--gold)]" : "bg-[var(--border)]"}`}
          />
        ))}
        <span className="ml-2 whitespace-nowrap text-[11px] text-[var(--dim)]">
          <span className="sm:hidden">邊緣左右滑或點頁籤切換</span>
          <span className="hidden sm:inline">從畫面邊緣左右滑、點頁籤或按方向鍵切換（地圖拖曳不會誤觸）</span>
        </span>
      </div>
    </nav>
  );
  const edgeButtons = (
    <>
      {screen !== "lounge" && (
        <button
          type="button"
          aria-label={screen === "main" ? "向左滑到休息室" : "回主畫面"}
          className="block-btn fixed left-1 top-1/2 z-40 hidden -translate-y-1/2 bg-[var(--surface2)]/90 px-2 py-4 text-lg sm:block"
          onClick={() => goSwipe("left")}
        >
          ‹
        </button>
      )}
      {screen !== "cockpit" && (
        <button
          type="button"
          aria-label={screen === "main" ? "向右推到座艙" : "回主畫面"}
          className="block-btn fixed right-1 top-1/2 z-40 hidden -translate-y-1/2 bg-[var(--surface2)]/90 px-2 py-4 text-lg sm:block"
          onClick={() => goSwipe("right")}
        >
          ›
        </button>
      )}
    </>
  );

  // Star-crew list tap: first tap pops the floating small Earth photo,
  // tapping the same crew again closes it (or closes the full file if
  // that is open), tapping another crew swaps the float to them.
  const tapCrew = (name: string) => {
    if (crewFloatName === name) {
      setCrewFloatName(null);
      return;
    }
    if (!crewFloatName && selectedCrewName === name) {
      setSelectedCrewName(null);
      return;
    }
    setSelectedCrewName(null);
    setCrewFloatName(name);
  };
  const openCrewProfile = (name: string) => {
    setCrewFloatName(null);
    setSelectedCrewName(name);
    // The full file renders under the crew list; bring it into view.
    window.setTimeout(() => {
      document.getElementById("crew-profile-card")?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
  };
  const crewFloat = crewFloatName ? state.crew.find((c) => c.name === crewFloatName) : undefined;
  const crewFloatEl = crewFloat ? (
    <CrewPhotoFloat
      key={crewFloat.name}
      crew={crewFloat}
      onOpenProfile={() => openCrewProfile(crewFloat.name)}
      onClose={() => setCrewFloatName(null)}
    />
  ) : null;

  // Read-only progress view for friends (e.g. shared through a Pinggy
  // link): same server state, auto-refreshing, but no controls whatsoever.
  if (spectator) {
    const heroName = (id: string) => catalog.heroes.find((h) => h.id === id)?.name ?? id;
    const planted = state.greenhouse.plots.filter(Boolean).length;
    return (
      <div className="min-h-screen bg-[var(--bg)] pb-safe text-[var(--text)]" {...swipeHandlers}>
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        {edgeButtons}
        {crewFloatEl}
        <main className="mx-auto max-w-3xl px-3 pb-10 pt-3 sm:px-4">
          <div className="block-panel flex flex-col gap-2 px-2.5 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4 sm:gap-y-2 sm:px-3">
            <div className="flex items-center gap-2 sm:contents">
              <span className="pixel-font shrink-0 whitespace-nowrap rounded bg-[var(--gold)] px-2 py-1 text-[11px] font-bold text-black sm:px-3 sm:text-sm">
                <span className="sm:hidden">👁 朋友觀看（唯讀）</span>
                <span className="hidden sm:inline">👁 朋友觀看模式（唯讀）</span>
              </span>
              <span className="ml-auto whitespace-nowrap text-[11px] text-[var(--dim)] sm:ml-0 sm:text-sm">
                台北 <span className="pixel-font">{fmtClock(new Date(nowMs), "Asia/Taipei")}</span>
                <span className="sm:hidden">・每15秒更新</span>
                <span className="hidden sm:inline">・每 15 秒自動更新</span>
              </span>
            </div>
            <div className="flex items-center gap-2 sm:contents">
              <button
                type="button"
                aria-label="立即更新進度"
                className="block-btn min-h-10 flex-1 shrink-0 whitespace-nowrap bg-[var(--surface2)] px-3 py-1.5 text-sm sm:ml-auto sm:min-h-9 sm:flex-none"
                onClick={() => query.refetch()}
              >
                <span className="sm:hidden">立即更新</span>
                <span className="hidden sm:inline">立即更新進度</span>
              </button>
              {!spectatorLocked && (
                <button
                  type="button"
                  aria-label="回到操控模式"
                  className="block-btn min-h-10 flex-1 shrink-0 whitespace-nowrap bg-[var(--bg)] px-3 py-1.5 text-sm sm:min-h-9 sm:flex-none"
                  onClick={() => setSpectatorMode(false)}
                >
                  <span className="sm:hidden">回到操控</span>
                  <span className="hidden sm:inline">回到操控模式</span>
                </button>
              )}
            </div>
          </div>
          {query.error && (
            <div role="alert" className="block-panel mt-3 px-3 py-2 text-sm">
              {friendlyError(query.error)}
            </div>
          )}
          {screenNav}
          {screen === "lounge" && (
            <div key="lounge" className="screen-enter" style={{ "--screen-from": `${screenFrom}px` } as React.CSSProperties}>
              <LoungeScene
                state={state} catalog={catalog} nowMs={nowMs}
                fetchedAt={query.dataUpdatedAt} crewOs={data?.crewOs ?? []} readOnly
              />
              <section aria-label="船員 OS 近期對話" className="block-panel mt-3 p-3">
                <CrewOsPanel entries={data?.crewOs ?? []} state={state} catalog={catalog} />
              </section>
              {data && (
                <FuelPanel state={state} catalog={catalog} fuelInfo={data.fuelInfo} nowMs={nowMs} fetchedAt={query.dataUpdatedAt} readOnly />
              )}
            </div>
          )}
          {screen === "cockpit" && (
            <div key="cockpit" className="screen-enter" style={{ "--screen-from": `${screenFrom}px` } as React.CSSProperties}>
              <CockpitScreen
                state={state} catalog={catalog} nowMs={nowMs} readOnly
                onNotice={setNotice} onGoMain={() => goScreen("main")}
                traveledKm={traveledKm} etaRealMs={etaRealMs}
                remainingGameSec={remainingGameSec}
                effectiveSpeedKmS={effectiveSpeedKmS}
                fuelInfo={data?.fuelInfo} crewOs={data?.crewOs ?? []}
              />
            </div>
          )}
          {screen === "main" && (
          <div key="main" className="screen-enter" style={{ "--screen-from": `${screenFrom}px` } as React.CSSProperties}>
          <h1 className="pixel-font mt-4 text-xl font-bold sm:text-2xl">🚀 {phaseLabel}</h1>
          {state.launchedAt && (
            <p className="mt-1 text-sm text-[var(--dim)]">
              地球時間已過 {fmtDuration(state.earthGameSec)}・船員時間 {fmtDuration(state.crewGameSec)}・時間倍率 {state.speed}x
            </p>
          )}
          {state.lastSummary && <p className="mt-1 text-sm text-[var(--dim)]">{state.lastSummary}</p>}
          {state.leg && engine ? (
            <section aria-label="航行進度" className="block-panel mt-3 p-3">
              <div className="flex flex-wrap justify-between gap-2 text-sm">
                <span>
                  {destOf(state.leg.fromId).name} → <strong>{legDest?.name}</strong>・已飛 {fmtKm(traveledKm)} / {fmtKm(state.leg.distanceKm)}
                </span>
                <span>{engine.name}・剩餘航程 {fmtDuration(remainingGameSec)}（遊戲時間）</span>
              </div>
              <div className="mt-2 h-5 overflow-hidden rounded border-[3px] border-black bg-[var(--bg)]" role="progressbar" aria-valuenow={Math.round(legFrac * 100)} aria-valuemin={0} aria-valuemax={100} aria-label="航行進度">
                <div className="h-full bg-[var(--accent)] transition-all" style={{ width: `${legFrac * 100}%` }} />
              </div>
              <p className="mt-1 text-xs text-[var(--dim)]">
                進度 {(legFrac * 100).toFixed(1)}%・預計抵達（台北時間）：{fmtDateTime(etaRealMs)}
              </p>
            </section>
          ) : (
            <section aria-label="目前位置" className="block-panel mt-3 p-3 text-sm">
              目前位置：<strong>{positionLabel}</strong>
            </section>
          )}
          <section aria-label="宇宙地圖與飛行路徑（唯讀）" className="block-panel mt-3 p-2 sm:p-3">
            <UniverseMap
              state={state} catalog={catalog} layer={layer} setLayer={setLayerChoice}
              traveledKm={traveledKm} selected={selected}
              onSelectRocket={selectRocket} onSelectDest={(id) => setSelected(id)}
              onClearSelection={() => setSelected(null)}
              planetFocus={planetFocus} setPlanetFocus={setPlanetFocus} readOnly
            />
            <p className="mt-1 text-xs text-[var(--dim)]">觀看模式地圖預設只看綠色目標航線，可點火箭看偏航紀錄與預測方向、點 icon 看資訊（再點關閉），但不能操作搖桿或航向。</p>
          </section>
          {data && <FuelSummary state={state} catalog={catalog} fuelInfo={data.fuelInfo} />}
          <section aria-label="船員與船體" className="block-panel mt-3 p-3">
            <h2 className="pixel-font font-bold">🛸 船員與船體</h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              船體完整度 {Math.round(state.hull)}%・平均健康 {Math.round(avgHealth)}%・平均心情 {Math.round(avgMorale)}%・溫室種植中 {planted} 格
            </p>
            <ul className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
              {state.crew.map((c) => (
                <li key={c.starId ?? c.name}>
                  <button
                    type="button"
                    data-crew-tap
                    aria-label={`查看${c.name}地球小照片`}
                    aria-expanded={crewFloatName === c.name || selectedCrewName === c.name}
                    className="flex w-full items-start gap-2 rounded border-2 border-[var(--border)] bg-[var(--surface2)] p-2 text-left"
                    onClick={() => tapCrew(c.name)}
                  >
                    <CrewAvatar crew={c} size={44} dead={c.alive === false} />
                    <span className="min-w-0">
                      <span className="block font-bold">
                        {crewNickname(c)}
                        {c.starName && c.starName !== crewNickname(c) && (
                          <span className="ml-1.5 font-normal text-[var(--dim)]">· {c.starName}</span>
                        )}{" "}
                        <span className="text-[var(--gold)]">{c.role}</span>
                        {c.alive === false ? " 🕯" : ""}
                      </span>
                      <span className="block text-xs text-[var(--dim)]">
                        {c.age ?? "—"} 歲・{(c.personality ?? []).join("、")}
                      </span>
                      <span className="mt-0.5 block">
                        <CrewSkillChips crew={c} catalog={catalog} compact />
                      </span>
                      <span className="block text-xs text-[var(--dim)]">
                        {c.alive === false ? `已過世（${c.deathCause ?? "紀念"}）・點看紀念小照片` : `健康 ${Math.round(c.health)}%・心情 ${Math.round(c.morale)}%・點一下跳出地球小照片`}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
              {state.pets.map((pet) => (
                <li key={pet.name}>{pet.icon} {pet.name}（{pet.species}・船上寵物）</li>
              ))}
              {state.temporaryCrew.map((h) => (
                <li key={`${h.heroId}-${h.joinedAt}`}>🦸 {heroName(h.heroId)}（臨時船員，來自{h.sourceName}）</li>
              ))}
            </ul>
            {selectedCrewName && (() => {
              const crew = state.crew.find((c) => c.name === selectedCrewName);
              return crew ? (
                <div className="mt-2" id="crew-profile-card">
                  <CrewProfileCard crew={crew} catalog={catalog} activity="在船上值勤" onClose={() => setSelectedCrewName(null)} />
                </div>
              ) : null;
            })()}
            <TeamSkillSummary state={state} catalog={catalog} />
          </section>
          <section aria-label="物資存量" className="block-panel mt-3 p-3">
            <h2 className="pixel-font font-bold">📦 物資存量</h2>
            <ul className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
              {Object.keys(RESOURCE_LABELS).map((k) => (
                <li key={k}>
                  {RESOURCE_LABELS[k]} <strong className="pixel-font">{Math.floor(state.resources[k] ?? 0)}</strong> {RESOURCE_META[k]?.unit ?? ""}
                </li>
              ))}
            </ul>
          </section>
          <section aria-label="救援、基地與地球新聞" className="block-panel mt-3 p-3 text-sm">
            <h2 className="pixel-font font-bold">🆘 救援・基地・地球新聞</h2>
            <p className="mt-1 text-[var(--dim)]">
              目前飛船「{state.shipName}」第 {state.shipGeneration} 代・基地 {state.bases.length} 座
              {state.bases.length > 0 && `（${state.bases.map((b) => b.name).join("、")}）`}
              {state.worldEconomy && `・世界經濟指數 ${state.worldEconomy.index}（${state.worldEconomy.date}）`}
            </p>
            {state.supplyMissions.filter((m) => m.status === "enroute").map((m) => (
              <p key={m.id} className="mt-1 font-bold text-[var(--gold)]">
                {m.source === "earth" ? "🚀" : "📦"} {m.sourceName}競速中，預計 {fmtDateTime(m.etaAt)} 抵達
                {m.extra ? "（額外補給）" : ""}
              </p>
            ))}
            {state.earthNews.slice(-2).reverse().map((item) => (
              <p key={item.id} className="mt-1">📰 <strong>{item.title}</strong>（{item.source}）— {item.summary}</p>
            ))}
            {state.earthNews.length === 0 && <p className="mt-1 text-[var(--dim)]">等待地球新聞傳輸中……</p>}
          </section>
          <section aria-label="船員 OS 近期對話" className="block-panel mt-3 p-3">
            <CrewOsPanel entries={data?.crewOs ?? []} state={state} catalog={catalog} />
          </section>
          {data && <MissionLog commits={data.commits} />}
          </div>
          )}
          <p className="mt-3 text-xs text-[var(--dim)]">
            這是唯讀觀看畫面：可左右滑看主畫面、休息室與座艙，但不能開火、種植或操控任務。進度存在伺服器端同一條任務線，重新整理也會接續最新狀態。
          </p>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--bg)] pb-safe text-[var(--text)]" {...swipeHandlers}>
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      {edgeButtons}
      {crewFloatEl}
      {showLaunch && (
        <div className="fixed inset-0 z-50 flex flex-col items-center overflow-hidden bg-[#05081a]" role="status" aria-label="火箭發射動畫">
          <p className="pixel-font mt-10 px-4 text-center text-2xl font-bold text-[var(--gold)]">台北發射場・升空！</p>
          <p className="pixel-font mt-2 text-sm text-[var(--dim)]">
            高度 {launchAltitudeKm} km・{Math.round(launchFrac * 100)}%
          </p>
          <div
            className="mt-auto flex flex-col items-center will-change-transform"
            style={{ transform: `translateY(${launchYvh}vh) scale(${launchScale})` }}
          >
            <div className="launch-shake text-[110px] leading-none">🚀</div>
            <div className="launch-flame -mt-6 text-6xl leading-none">🔥</div>
          </div>
          <div className="absolute inset-x-0 bottom-safe-offset-6 flex flex-col items-center gap-3 px-6">
            <div
              className="h-3 w-full max-w-xs overflow-hidden rounded border-2 border-black bg-[var(--surface2)]"
              role="progressbar"
              aria-valuenow={Math.round(launchFrac * 100)}
              aria-valuemax={100}
              aria-label="升空進度"
            >
              <div className="h-full bg-[var(--orange)]" style={{ width: `${launchFrac * 100}%` }} />
            </div>
            <button
              type="button"
              className="block-btn min-h-12 bg-[var(--accent)] px-8 py-3 text-base text-[var(--on-accent)]"
              onClick={() => setLaunchAnim(0)}
            >
              跳過動畫
            </button>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-6xl px-3 pb-10 pt-3 sm:px-4">
        {/* status bar: two tidy rows on phones (status+Taipei time, then
            speed+friend-view), one row with full labels on desktop */}
        <div className="block-panel flex flex-col gap-2 px-2.5 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4 sm:gap-y-2 sm:px-3">
          <div className="flex items-center gap-2 sm:contents">
            <span className="pixel-font shrink-0 whitespace-nowrap rounded bg-[var(--accent)] px-2 py-1 text-xs font-bold text-[var(--on-accent)] sm:text-sm">
              🎮 全開放控制
            </span>
            <span className="ml-auto whitespace-nowrap text-xs sm:ml-0 sm:text-sm">
              台北 <span className="pixel-font font-bold">{fmtClock(new Date(nowMs), "Asia/Taipei")}</span>
            </span>
            <span className="hidden whitespace-nowrap text-sm text-[var(--dim)] sm:inline">
              UTC <span className="pixel-font">{fmtClock(new Date(nowMs), "UTC")}</span>
            </span>
          </div>
          <div className="flex items-center gap-2 sm:contents">
            <label className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs sm:text-sm">
              時間倍率
              <select
                aria-label="時間倍率"
                value={state.phase === "prelaunch" ? setupSpeed : state.speed}
                className="min-h-10 w-28 rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-1.5 py-1 text-sm disabled:opacity-40 sm:min-h-9 sm:w-auto sm:px-2"
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (state.phase === "prelaunch") setSetupSpeed(v);
                  else run(async () => await api.setSpeed({ speed: v }));
                }}
              >
                {catalog.speeds.map((s) => (
                  <option key={s} value={s}>
                    {s}x{s === 1 ? "（真實時間）" : ""}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              aria-label="朋友觀看模式（唯讀）"
              className="block-btn ml-auto min-h-10 shrink-0 whitespace-nowrap bg-[var(--gold)] px-3 py-1.5 text-sm text-black sm:min-h-9"
              onClick={() => setSpectatorMode(true)}
            >
              <span className="sm:hidden">👁 朋友觀看</span>
              <span className="hidden sm:inline">👁 朋友觀看模式（唯讀）</span>
            </button>
          </div>
        </div>

        {query.error && (
          <div role="alert" className="block-panel mt-3 px-3 py-2 text-sm">
            {friendlyError(query.error)}
            <button type="button" className="block-btn ml-3 bg-[var(--accent)] px-3 py-1 text-sm text-[var(--on-accent)]" onClick={() => query.refetch()}>
              重新連線
            </button>
          </div>
        )}
        {notice && (
          <div role="status" className="block-panel mt-3 border-[var(--accent)] px-3 py-2 text-sm">
            {notice}
            <button type="button" aria-label="關閉通知" className="float-right px-2 font-bold" onClick={() => setNotice("")}>
              ✕
            </button>
          </div>
        )}

        {/* mission headline */}
        <div className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="pixel-font text-xl font-bold sm:text-2xl">
            🚀 {phaseLabel}
            {state.phase === "traveling" && <span className="blink ml-2 text-[var(--accent)]">●</span>}
          </h1>
          {state.launchedAt && (
            <span className="text-sm text-[var(--dim)]">
              地球時間已過 {fmtDuration(state.earthGameSec)}・船員時間 {fmtDuration(state.crewGameSec)}
              {beta > 0.01 && `（${beta.toFixed(2)}c，時間膨脹係數 ${dilation.toFixed(3)}）`}
            </span>
          )}
        </div>
        {state.lastSummary && <p className="mt-1 text-sm text-[var(--dim)]">{state.lastSummary}</p>}

        {screenNav}

        {screen === "main" && (
        <div key="main" className="screen-enter" style={{ "--screen-from": `${screenFrom}px` } as React.CSSProperties}>
        {/* map: universe layers + proportional planets + in-map zoom */}
        <section id="universe-map" aria-label="宇宙地圖與星球放大" className="block-panel mt-3 scroll-mt-3 p-2 sm:p-3">
          <UniverseMap
            state={state}
            catalog={catalog}
            layer={layer}
            setLayer={setLayerChoice}
            traveledKm={traveledKm}
            selected={selected}
            onSelectRocket={selectRocket}
            onSelectDest={(id) => setSelected(id)}
            onClearSelection={() => setSelected(null)}
            planetFocus={planetFocus}
            setPlanetFocus={setPlanetFocus}
            onDepart={departTo}
          />
          {selected === "rocket" && (
            <div className="mt-3 rounded border-[3px] border-[var(--gold)] bg-[var(--surface2)] p-3" role="status" aria-label="火箭狀態面板">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="pixel-font text-base font-bold text-[var(--gold)]">🚀 火箭狀態（已選取）</h2>
                <button type="button" className="block-btn ml-auto bg-[var(--bg)] px-2.5 py-1 text-xs" onClick={() => setSelected(null)}>
                  關閉選取
                </button>
              </div>
              <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3">
                <div><dt className="text-xs text-[var(--dim)]">目前位置</dt><dd className="font-bold">{positionLabel}</dd></div>
                <div><dt className="text-xs text-[var(--dim)]">目的地</dt><dd className="font-bold">{legDest ? legDest.name : "無（待命）"}</dd></div>
                <div>
                  <dt className="text-xs text-[var(--dim)]">{state.leg ? "距離目的地" : "距離地球"}</dt>
                  <dd className="font-bold">{state.leg ? fmtKm(Math.max(0, state.leg.distanceKm - traveledKm)) : fmtKm(currentDistKm)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--dim)]">速度</dt>
                  <dd className="font-bold">
                    {state.leg && engine
                      ? effectiveSpeedKmS >= 1000
                        ? `${(effectiveSpeedKmS / 299792.458).toFixed(2)} 倍光速`
                        : `${Math.round(effectiveSpeedKmS)} km/s${heroFx && heroFx.speedFactor > 1 ? "（鋼鐵人加速）" : ""}`
                      : `待命（${engine?.name ?? ""}）`}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--dim)]">預計抵達（台北時間）</dt>
                  <dd className="font-bold">{state.leg ? fmtDateTime(etaRealMs) : "—"}</dd>
                </div>
                <div><dt className="text-xs text-[var(--dim)]">船體／船員</dt><dd className="font-bold">{Math.round(state.hull)}%・{state.crew.length} 人</dd></div>
              </dl>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="block-btn bg-[var(--gold)] px-3 py-1.5 text-sm text-black"
                  onClick={() => goScreen("lounge")}
                >
                  ← 進休息室（船員生活・英雄・植物）
                </button>
                <button
                  type="button"
                  className="block-btn bg-[var(--red)] px-3 py-1.5 text-sm text-white"
                  onClick={() => goScreen("cockpit")}
                >
                  進座艙（武器瞄準）→
                </button>
              </div>
            </div>
          )}
          {selectedDest && (
            <div className="mt-3 rounded border-[3px] border-[var(--gold)] bg-[var(--surface2)] p-3" role="status" aria-label={`${selectedDest.name}資訊面板`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex h-5 w-5 items-center justify-center rounded-full border-2 border-black text-xs" style={{ background: destExplored(selectedDest.id) ? selectedDest.color : "#1e2842" }} aria-hidden>
                  {destExplored(selectedDest.id) ? "" : "?"}
                </span>
                <h2 className="pixel-font text-base font-bold text-[var(--gold)]">
                  {selectedDest.name}（已選取{destExplored(selectedDest.id) ? "・已探險" : "・尚未探險"}）
                </h2>
                <button type="button" className="block-btn ml-auto bg-[var(--bg)] px-2.5 py-1 text-xs" onClick={() => setSelected(null)}>
                  關閉選取
                </button>
              </div>
              <p className="mt-1 text-sm text-[var(--dim)]">
                {destExplored(selectedDest.id) ? (
                  <>
                    {selectedDest.desc}
                    {selectedDest.mineName && ` 可採：${selectedDest.mineName}。`}
                    {selectedDest.diameterKm > 0 ? ` 直徑 ${selectedDest.diameterKm.toLocaleString()} km・${selectedDest.bodyType}・${selectedDest.ring}。` : ` ${selectedDest.bodyType}・${selectedDest.ring}。`}
                  </>
                ) : (
                  "尚未探險：地圖只顯示剪影與位置，風格、地表、直徑與資源細節未解鎖。仍可設為航向目標，抵達後自動加入已探險清單。"
                )}
              </p>
              <p className="pixel-font mt-1 text-sm">
                距目前位置 {fmtKm(Math.max(Math.abs(selectedDest.distFromEarthKm - currentDistKm), 0))}
                {engine && `・航行約 ${fmtDuration(Math.max(Math.abs(selectedDest.distFromEarthKm - currentDistKm), 100000) / effectiveSpeedKmS)}（${engine.name}${heroFx && heroFx.speedFactor > 1 ? "＋鋼鐵人加速" : ""}）`}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  aria-label={`設定航向前往${selectedDest.name}`}
                  disabled={state.phase !== "arrived" || state.currentId === selectedDest.id}
                  className="block-btn bg-[var(--accent)] px-4 py-1.5 text-sm text-[var(--on-accent)]"
                  onClick={() => run(async () => await api.depart({ destinationId: selectedDest.id }))}
                >
                  航向{selectedDest.name}
                </button>
                {destExplored(selectedDest.id) && ["earth", "moon", "mars", "jupiter", "saturn"].includes(selectedDest.id) && (
                  <button
                    type="button"
                    aria-label={`在地圖內放大查看${selectedDest.name}細節`}
                    className="block-btn bg-[var(--gold)] px-3 py-1.5 text-sm text-black"
                    onClick={() => {
                      setPlanetFocus(selectedDest.id);
                      requestAnimationFrame(() =>
                        document.getElementById("universe-map")?.scrollIntoView({ behavior: "smooth", block: "start" }),
                      );
                    }}
                  >
                    🔍 在地圖內放大星球
                  </button>
                )}
                <span className="text-xs text-[var(--dim)]">
                  {state.currentId === selectedDest.id && state.phase === "arrived"
                    ? "火箭目前就在這裡。"
                    : state.phase === "traveling"
                      ? "航行中不能改航向，抵達後可再出發。"
                      : state.phase === "prelaunch"
                        ? "尚未發射，先完成出發準備。"
                        : "按下後火箭將出發前往。"}
                </span>
              </div>
            </div>
          )}
          {state.leg && engine && (
            <div className="mt-3">
              <div className="flex flex-wrap justify-between gap-2 text-sm">
                <span>
                  {destOf(state.leg.fromId).name} → <strong>{legDest?.name}</strong>・已飛 {fmtKm(traveledKm)} / {fmtKm(state.leg.distanceKm)}
                </span>
                <span>
                  {engine.name} {engine.speedKmS >= 1000 ? `${(engine.speedKmS / 299792.458).toFixed(2)}c` : `${engine.speedKmS} km/s`}
                  ・剩餘航程 {fmtDuration(remainingGameSec)}（遊戲時間）
                </span>
              </div>
              <div className="mt-1 h-5 overflow-hidden rounded border-[3px] border-black bg-[var(--bg)]" role="progressbar" aria-valuenow={Math.round(legFrac * 100)} aria-valuemin={0} aria-valuemax={100} aria-label="航行進度">
                <div className="h-full bg-[var(--accent)] transition-all" style={{ width: `${legFrac * 100}%` }} />
              </div>
              <p className="mt-1 text-xs text-[var(--dim)]">
                預計抵達（台北時間，依目前 {state.speed}x 倍率）：{fmtDateTime(etaRealMs)}・進度 {(legFrac * 100).toFixed(1)}%
              </p>
            </div>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              className="block-btn bg-[var(--gold)] px-3 py-1.5 text-sm text-black"
              onClick={() => goScreen("lounge")}
            >
              ← 休息室（船員・物資・植物）
            </button>
            <button
              type="button"
              className="block-btn bg-[var(--red)] px-3 py-1.5 text-sm text-white"
              onClick={() => goScreen("cockpit")}
            >
              座艙武器 →
            </button>
            <span className="self-center text-xs text-[var(--dim)]">船體完整度 {Math.round(state.hull)}%</span>
            <span className="h-4 w-32 self-center overflow-hidden rounded border-2 border-black bg-[var(--bg)]">
              <span className="block h-full" style={{ width: `${state.hull}%`, background: state.hull > 50 ? "var(--accent)" : state.hull > 25 ? "var(--gold)" : "var(--red)" }} />
            </span>
          </div>
        </section>

        {/* pending event */}
        {state.pendingEvent && (
          <section aria-label="航行事件" className="block-panel mt-3 border-[var(--red)] p-3">
            <h2 className="pixel-font text-lg font-bold text-[var(--red)]">
              {state.pendingEvent.kind === "blackhole" ? "🕳" : "⚠"} {state.pendingEvent.title}
              {state.pendingEvent.bodyName ? `・${state.pendingEvent.bodyName}` : ""}
            </h2>
            <p className="mt-1 text-sm">{state.pendingEvent.desc}</p>
            {state.pendingEvent.kind === "blackhole" && (
              <p className="mt-1 text-sm font-bold text-[var(--orange)]">
                黑洞就在航線旁邊（地圖上可見吸積盤與引力扭曲）：繞行最安全、加速逃離燒燃料、靠近觀測有機會借引力彈弓加速並採集奇異物質，但靠太近會傷船體。逾時自動繞過，不卡航行。
              </p>
            )}
            <p className="mt-1 text-sm font-bold text-[var(--gold)]" role="timer" aria-label="事件回應倒數">
              {eventSecondsLeft !== null
                ? eventSecondsLeft > 0
                  ? `⏱ 請在 ${eventSecondsLeft} 秒內回應；逾時未回應將自動繞過，航行繼續。`
                  : "⏱ 已逾時，正在自動繞過…"
                : "⏱ 逾時未回應將自動繞過，航行繼續。"}
            </p>
            <p className="mt-1 text-xs text-[var(--dim)]">事件處理前航行暫停，物資仍在消耗。</p>
            {(state.pendingEvent.kind === "aliens" || state.pendingEvent.kind === "alienCreature") && (
              <div className="mt-3 rounded border-2 border-[var(--red)] bg-[var(--surface2)] p-3">
                <p className="text-sm">
                  🎯 攻擊事件：到<strong>座艙</strong>用十字準星瞄準敵方移動中的弱點發射武器
                  （雷射耗電力連發、飛彈高傷但數量有限，依研發與剩餘彈藥選擇）。
                </p>
                <button
                  type="button"
                  className="block-btn mt-2 min-h-12 bg-[var(--red)] px-6 py-2.5 text-base text-white"
                  onClick={() => goScreen("cockpit")}
                >
                  🎛️ 前往座艙瞄準發射 →
                </button>
              </div>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" disabled={false} className="block-btn bg-[var(--surface2)] px-4 py-2" onClick={() => run(async () => await api.resolveEvent({ choice: "detour" }))}>
                {state.pendingEvent.kind === "blackhole" ? "繞行避開黑洞（燃料 -30）" : "繞行（燃料 -30）"}
              </button>
              {state.pendingEvent.kind !== "blackhole" && (
                <button type="button" disabled={false} className="block-btn bg-[var(--red)] px-4 py-2 text-white" onClick={() => run(async () => await api.resolveEvent({ choice: "fight" }))}>
                  迎戰（雷射／氣功波／飛彈）
                </button>
              )}
              <button type="button" disabled={false} className="block-btn bg-[var(--orange)] px-4 py-2 text-black" onClick={() => run(async () => await api.resolveEvent({ choice: "flee" }))}>
                {state.pendingEvent.kind === "blackhole" ? "加速逃離黑洞（燃料 -50）" : "全速逃離（燃料 -50）"}
              </button>
              {state.pendingEvent.kind === "blackhole" && (
                <button type="button" className="block-btn bg-[var(--gold)] px-4 py-2 text-black" onClick={() => run(async () => await api.resolveEvent({ choice: "approach" }))}>
                  🕳 靠近觀測（燃料 -15・引力彈弓機會／傷船體風險）
                </button>
              )}
              {(state.pendingEvent.kind === "aliens" || state.pendingEvent.kind === "alienCreature") && (
                <button type="button" className="block-btn bg-[var(--gold)] px-4 py-2 text-black" onClick={() => run(async () => await api.resolveEvent({ choice: "pay" }))}>
                  付物資引開（食物 30・水 30）
                </button>
              )}
              {state.pendingEvent.kind === "planet" && (
                <button type="button" disabled={false} className="block-btn bg-[var(--accent)] px-4 py-2 text-[var(--on-accent)]" onClick={() => run(async () => await api.resolveEvent({ choice: "dock" }))}>
                  停靠探險（揭曉風格並加入已探險清單）
                </button>
              )}
            </div>
          </section>
        )}

        {state.missionEnded && (
          <section aria-label="任務結束" className="block-panel mt-3 border-[var(--red)] p-4 text-center">
            <p className="text-5xl" aria-hidden>🕯</p>
            <h2 className="pixel-font mt-2 text-xl font-bold">任務結束：{state.endReason ?? "全體船員過世"}</h2>
            <p className="mx-auto mt-1 max-w-xl text-sm text-[var(--dim)]">
              「{state.shipName}」靜靜漂流在宇宙中，成為一座紀念碑。船員的黑白紀念照片與任務紀錄都還在下方。
              要重新開始一條新任務線，請用下方「重置任務」並二次確認——不會自動重置。
            </p>
          </section>
        )}

        </div>
        )}

        {screen === "lounge" && (
        <div key="lounge" className="screen-enter" style={{ "--screen-from": `${screenFrom}px` } as React.CSSProperties}>
        <LoungeScene
          state={state} catalog={catalog} nowMs={nowMs}
          fetchedAt={query.dataUpdatedAt} crewOs={data?.crewOs ?? []} readOnly={false}
        />
        {state.phase === "prelaunch" && (
          <section aria-label="休息室尚未啟用" className="block-panel mt-3 p-3 text-sm text-[var(--dim)]">
            尚未發射：休息室已布置好，船員上船後會在這裡煮飯、運動、交流，溫室牆也會開始種植物。
            請回主畫面完成出發準備。
            <button type="button" className="block-btn ml-3 bg-[var(--accent)] px-3 py-1.5 text-sm text-[var(--on-accent)]" onClick={() => goScreen("main")}>
              回主畫面準備發射
            </button>
          </section>
        )}
        {/* cabin status + supplies, inside the lounge screen */}
        {state.phase !== "prelaunch" && (
          <section id="cabin-panel" aria-label="船艙：船員狀態與物資" className="block-panel mt-3 scroll-mt-3 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="pixel-font text-lg font-bold">🛸 船艙：船員狀態與物資</h2>
              <span className="text-xs text-[var(--dim)]">隨任務時間即時更新</span>
              <button type="button" className="block-btn ml-auto bg-[var(--surface2)] px-2.5 py-1 text-xs" onClick={() => goScreen("main")}>
                回主畫面
              </button>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
              <div className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2 py-1.5">
                <p className="text-xs text-[var(--dim)]">船員平均健康</p>
                <p className="pixel-font text-lg font-bold">{Math.round(avgHealth)}%</p>
              </div>
              <div className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2 py-1.5">
                <p className="text-xs text-[var(--dim)]">船員平均心情</p>
                <p className="pixel-font text-lg font-bold">{Math.round(avgMorale)}%</p>
              </div>
              <div className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2 py-1.5">
                <p className="text-xs text-[var(--dim)]">食物／水／氧氣續航</p>
                <p className="pixel-font text-lg font-bold">約 {Math.floor(endurance)} 天</p>
              </div>
              <div className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2 py-1.5">
                <p className="text-xs text-[var(--dim)]">船體完整度</p>
                <p className="pixel-font text-lg font-bold">{Math.round(state.hull)}%</p>
              </div>
            </div>

            <h3 className="pixel-font mt-3 font-bold">
              ⭐ 船員（存活 {aliveCrewList.length} 人{state.crew.length > aliveCrewList.length ? `・已過世 ${state.crew.length - aliveCrewList.length} 人` : ""}）・飛船「{state.shipName}」第 {state.shipGeneration} 代
            </h3>
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              船員以原暱稱為主名（與任務日誌一致），旁邊放明星原名，圖示是好萊塢＋台灣／中國／韓國／日本／K-pop 明星風格自繪方塊卡通；點下方船員先跳出浮動的地球小照片（全臉），再點小照片開完整檔案（年紀、個性、口頭禪與專業技能），點其他地方或再點一次關閉。
            </p>
            <TeamSkillSummary state={state} catalog={catalog} />
            {state.pets.length > 0 && (
              <p className="mt-1 text-sm">
                船上寵物：{state.pets.map((pet) => `${pet.icon} ${pet.name}（${pet.species}，來自${pet.sourceName}，提升船員心情）`).join("・")}
              </p>
            )}
            <div className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {state.crew.map((c, i) => {
                const dead = c.alive === false;
                const activity = ACTIVITIES[(Math.floor(nowMs / 3600000) + i * 3) % ACTIVITIES.length];
                const status = dead ? "已過世・永遠懷念" : c.health < 50 ? "⚠ 健康警戒" : c.morale < 40 ? "心情低落，需要休息" : c.health < 75 ? "略有疲勞" : "狀態良好";
                return (
                  <button
                    type="button"
                    key={`${c.starId ?? c.name}-${i}`}
                    data-crew-tap
                    aria-label={`查看${c.name}地球小照片`}
                    aria-expanded={crewFloatName === c.name || selectedCrewName === c.name}
                    onClick={() => tapCrew(c.name)}
                    className={`rounded border-2 bg-[var(--surface2)] p-2 text-left ${dead ? "border-[var(--dim)] opacity-80" : "border-[var(--border)]"}`}
                  >
                    <span className="flex items-start gap-2">
                      <CrewAvatar crew={c} size={48} dead={dead} />
                      <span className="min-w-0">
                        <span className="block font-bold leading-snug">
                          {crewNickname(c)}
                          {c.starName && c.starName !== crewNickname(c) && (
                            <span className="ml-1.5 text-sm font-normal text-[var(--dim)]">· {c.starName}</span>
                          )}{" "}
                          <span className="text-sm text-[var(--gold)]">{c.role}</span>
                          {dead && <span className="ml-1 rounded border border-[var(--dim)] px-1.5 py-0.5 text-[11px] text-[var(--dim)]">🕯 黑白紀念照片</span>}
                        </span>
                        <span className="block text-xs text-[var(--dim)]">
                          {c.age ?? "—"} 歲・{(c.personality ?? []).join("、")}
                        </span>
                        <span className="mt-1 block"><CrewSkillChips crew={c} catalog={catalog} compact /></span>
                      </span>
                    </span>
                    <span className="mt-1 block text-xs text-[var(--dim)]">
                      {dead
                        ? `${c.deathCause ?? "已過世"}${c.diedAt ? `・${fmtDateTime(c.diedAt)}` : ""}・${status}`
                        : `正在${activity}・${status}・點一下跳出地球小照片`}
                    </span>
                    <p className="mt-1 flex justify-between text-xs"><span>健康</span><span className="pixel-font font-bold">{Math.round(c.health)}%</span></p>
                    <div className="h-3 overflow-hidden rounded border-2 border-black bg-[var(--bg)]" role="progressbar" aria-valuenow={Math.round(c.health)} aria-valuemax={100} aria-label={`${c.name}健康`}>
                      <div className="h-full" style={{ width: `${c.health}%`, background: c.health > 50 ? "var(--accent)" : "var(--red)" }} />
                    </div>
                    <p className="mt-1 flex justify-between text-xs"><span>心情</span><span className="pixel-font font-bold">{Math.round(c.morale)}%</span></p>
                    <span className="block h-3 overflow-hidden rounded border-2 border-black bg-[var(--bg)]" role="progressbar" aria-valuenow={Math.round(c.morale)} aria-valuemax={100} aria-label={`${c.name}心情`}>
                      <span className="block h-full bg-[var(--gold)]" style={{ width: `${c.morale}%` }} />
                    </span>
                  </button>
                );
              })}
            </div>
            {selectedCrewName && (() => {
              const crew = state.crew.find((c) => c.name === selectedCrewName);
              if (!crew) return null;
              const idx = state.crew.indexOf(crew);
              return (
                <div className="mt-2" id="crew-profile-card">
                  <CrewProfileCard
                    crew={crew}
                    catalog={catalog}
                    activity={crew.alive === false ? "已過世・永遠懷念" : ACTIVITIES[(Math.floor(nowMs / 3600000) + idx * 3) % ACTIVITIES.length]}
                    onClose={() => setSelectedCrewName(null)}
                  />
                </div>
              );
            })()}

            <CrewOsPanel entries={data?.crewOs ?? []} state={state} catalog={catalog} />

            <h3 className="pixel-font mt-3 font-bold">
              🦸 臨時船員・復仇者英雄（{state.temporaryCrew.length}/{catalog.maxTemporaryCrew}）
            </h3>
            {state.temporaryCrew.length === 0 ? (
              <p className="mt-1 text-sm text-[var(--dim)]">
                目前沒有英雄在船上。在小行星／小星球探險遭遇時有機會遇到鋼鐵人、美國隊長、雷神索爾等英雄，
                付物資邀請上船，能力真的生效（加速航行、植物快長、提升船員精神體力等），停留一段時間後自動離開。
              </p>
            ) : (
              <>
                <div className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {state.temporaryCrew.map((h) => {
                    const hero = catalog.heroes.find((x) => x.id === h.heroId);
                    if (!hero) return null;
                    const remainingCrewSec = Math.max(
                      0,
                      h.expiresAtCrewSec - state.crewGameSec -
                        ((nowMs - query.dataUpdatedAt) / 1000) * state.speed * dilation,
                    );
                    const remainingDays = remainingCrewSec / 86400;
                    const remainingRealSec = state.speed > 0 ? remainingCrewSec / (state.speed * dilation) : 0;
                    return (
                      <div key={h.heroId} className="flex gap-3 rounded border-2 border-[var(--gold)] bg-[var(--surface2)] p-2">
                        <HeroIcon hero={hero} size={52} />
                        <div className="min-w-0">
                          <p className="font-bold">
                            {hero.name} <span className="text-sm text-[var(--gold)]">{hero.title}・臨時船員</span>
                          </p>
                          <p className="text-xs text-[var(--accent)]">能力生效中：{hero.ability}</p>
                          <p className="text-xs text-[var(--dim)]">
                            來自{h.sourceName}・{fmtDateTime(h.joinedAt)} 加入
                          </p>
                          <p className="pixel-font text-xs font-bold">
                            剩餘停留 {remainingDays.toFixed(1)} 遊戲日（真實約 {fmtDuration(remainingRealSec)}，{fmtDateTime(nowMs + remainingRealSec * 1000)} 離開）
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <p className="mt-2 text-sm">
                  目前生效加成：
                  {[
                    heroFx && heroFx.speedFactor > 1 ? `航速 +${Math.round((heroFx.speedFactor - 1) * 100)}%` : null,
                    heroFx && heroFx.plantFactor > 1 ? `植物成長 ×${heroFx.plantFactor.toFixed(1)}` : null,
                    heroFx && heroFx.moraleBonus > 0 ? `船員心情目標 +${heroFx.moraleBonus}` : null,
                    heroFx && heroFx.explorationBonus > 0 ? `探險物資 +${Math.round(heroFx.explorationBonus * 100)}%` : null,
                    heroFx && heroFx.answerDiscount > 0 ? "看答案半價" : null,
                    heroFx && heroFx.researchDiscount > 0 ? "研發成本 -25%" : null,
                    state.temporaryCrew.some((h) => h.heroId === "hulk") ? "採礦產量 ×2" : null,
                    state.temporaryCrew.some((h) => h.heroId === "thor") ? "事件傷害 -50%・電力補充・維修優惠" : null,
                    state.temporaryCrew.some((h) => h.heroId === "captain") ? "健康恢復加速" : null,
                  ].filter(Boolean).join("・") || "—"}
                </p>
              </>
            )}

            <h3 className="pixel-font mt-3 font-bold">物資存量（全部）</h3>
            <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              {Object.entries(RESOURCE_LABELS).map(([k, label]) => {
                const v = state.resources[k] ?? 0;
                const meta = RESOURCE_META[k] ?? { unit: "單位", ref: 100 };
                const days = daysLeft(k);
                const pct = days !== null ? Math.min(100, (days / 30) * 100) : Math.min(100, (v / meta.ref) * 100);
                const status = v <= 0 ? "已用完" : (days !== null && days < 7) || pct < 15 ? "不足" : (days !== null && days < 20) || pct < 40 ? "偏低" : "充足";
                const barColor = status === "充足" ? "var(--accent)" : status === "偏低" ? "var(--gold)" : "var(--red)";
                return (
                  <div key={k} className={`rounded border-2 px-2 py-1.5 ${status === "不足" || status === "已用完" ? "border-[var(--red)]" : "border-[var(--border)]"}`}>
                    <p className="flex justify-between text-xs text-[var(--dim)]">
                      <span>{label}</span>
                      <span style={{ color: barColor }} className="font-bold">{status}</span>
                    </p>
                    <p className="pixel-font text-lg font-bold">
                      {Math.floor(v)} <span className="text-xs font-normal text-[var(--dim)]">{meta.unit}</span>
                    </p>
                    <div className="h-2.5 overflow-hidden rounded border-2 border-black bg-[var(--bg)]" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemax={100} aria-label={`${label}剩餘比例`}>
                      <div className="h-full" style={{ width: `${pct}%`, background: barColor }} />
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--dim)]">
                      {days !== null ? `約可用 ${Math.floor(days)} 天` : `存量 ${Math.round(pct)}%`}
                    </p>
                  </div>
                );
              })}
            </div>

            <h3 className="pixel-font mt-3 font-bold">採集元素（引擎與研發原料）</h3>
            <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              {Object.entries(ELEMENT_LABELS).map(([k, label]) => {
                const v = state.elements[k] ?? 0;
                return (
                  <div key={k} className="rounded border-2 border-[var(--border)] px-2 py-1.5">
                    <p className="flex justify-between text-xs text-[var(--dim)]">
                      <span>{label}</span>
                      <span>{v > 0 ? "有存量" : "尚無"}</span>
                    </p>
                    <p className="pixel-font text-lg font-bold">{Math.floor(v)} <span className="text-xs font-normal text-[var(--dim)]">單位</span></p>
                  </div>
                );
              })}
            </div>
            <p className="mt-2 text-xs text-[var(--dim)]">
              目前引擎：{engine?.name}（吃{engine?.fuelLabel}・{engine && engine.speedKmS >= 1000 ? `${(engine.speedKmS / 299792.458).toFixed(2)} 倍光速` : `${engine?.speedKmS} km/s`}）
              {beta > 0.01 && `・船員時間流速為地球的 ${dilation.toFixed(3)} 倍`}
              ・物資條以 30 天用量（消耗品）或參考存量為滿格。
            </p>
          </section>
        )}
        {state.phase !== "prelaunch" && data && (
          <FuelPanel state={state} catalog={catalog} fuelInfo={data.fuelInfo} nowMs={nowMs} fetchedAt={query.dataUpdatedAt} />
        )}

        </div>
        )}

        {screen === "cockpit" && (
        <div key="cockpit" className="screen-enter" style={{ "--screen-from": `${screenFrom}px` } as React.CSSProperties}>
          <CockpitScreen
            state={state} catalog={catalog} nowMs={nowMs} readOnly={false}
            onNotice={setNotice} onGoMain={() => goScreen("main")}
            traveledKm={traveledKm} etaRealMs={etaRealMs}
            remainingGameSec={remainingGameSec}
            effectiveSpeedKmS={effectiveSpeedKmS}
            fuelInfo={data?.fuelInfo} crewOs={data?.crewOs ?? []}
          />
        </div>
        )}

        {screen === "main" && (
        <div key="main2" className="screen-enter" style={{ "--screen-from": `${screenFrom}px` } as React.CSSProperties}>
        {state.phase !== "prelaunch" && data && (
          <FuelSummary state={state} catalog={catalog} fuelInfo={data.fuelInfo} />
        )}
        {state.phase !== "prelaunch" && (
          <SurvivalPanel state={state} catalog={catalog} nowMs={nowMs} />
        )}

        {state.phase === "prelaunch" ? (
          <section aria-label="出發準備" className="block-panel mt-3 p-3 sm:p-4">
            <h2 className="pixel-font text-lg font-bold">⭐ 出發準備：台北 → 月球 → 火星 → 黃帶區</h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              選船員、引擎與物資，總重上限 {catalog.weightLimitKg.toLocaleString()} kg（含船員每人 {catalog.crewWeightKg} kg）。
              每位船員會對應一位好萊塢／亞洲明星風格檔案（自繪方塊卡通圖示、年紀、個性與專業技能）；你輸入的暱稱是主名（與任務日誌一致），明星原名放旁邊。
            </p>

            <h3 className="pixel-font mt-4 font-bold">船員人數（2–8 人）</h3>
            <div className="mt-1 flex items-center gap-3">
              <button type="button" aria-label="減少船員" disabled={crewCount <= 2} className="block-btn bg-[var(--surface2)] px-3 py-1 text-lg" onClick={() => setCrewCount((c) => Math.max(2, c - 1))}>
                −
              </button>
              <span className="pixel-font text-xl font-bold" aria-label="目前船員人數">{crewCount} 人</span>
              <button type="button" aria-label="增加船員" disabled={crewCount >= 8} className="block-btn bg-[var(--surface2)] px-3 py-1 text-lg" onClick={() => setCrewCount((c) => Math.min(8, c + 1))}>
                ＋
              </button>
            </div>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {Array.from({ length: crewCount }, (_, i) => {
                const role = catalog.roles[i] ?? "科學家";
                const usedBefore = Array.from({ length: i }, (_, j) => {
                  const r = catalog.roles[j] ?? "科學家";
                  return catalog.starCrewPool.filter((x) => x.preferredRole === r)[
                    Array.from({ length: j }, (_, k) => catalog.roles[k]).filter((x) => x === r).length
                  ]?.id;
                });
                const profile = catalog.starCrewPool.find(
                  (x) => x.preferredRole === role && !usedBefore.includes(x.id),
                ) ?? catalog.starCrewPool.find((x) => !usedBefore.includes(x.id));
                const mainSkill = profile?.skills[0]
                  ? catalog.crewSkills.find((x) => x.id === profile.skills[0]?.id)
                  : undefined;
                return (
                  <div key={i} className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2 py-2 text-sm">
                    <div className="flex items-center gap-2">
                      {profile && <CrewAvatar profile={profile} size={44} />}
                      <span className="min-w-0">
                        <span className="block font-bold leading-snug">
                          {(names[i] ?? "").trim() || DEFAULT_NAMES[i] || `船員${i + 1}`}
                          {profile?.starName && (
                            <span className="ml-1.5 font-normal text-[var(--dim)]">· {profile.starName}</span>
                          )}{" "}
                          <span className="text-[var(--gold)]">{role}</span>
                        </span>
                        <span className="block text-xs text-[var(--dim)]">
                          {profile?.age} 歲・{profile?.personality.join("、")}
                        </span>
                        <span className="block text-xs text-[var(--accent)]">
                          {mainSkill?.icon} {mainSkill?.name}（主技能）
                        </span>
                      </span>
                    </div>
                    <label className="mt-2 flex items-center gap-2">
                      <span className="shrink-0 text-xs font-bold text-[var(--gold)]">暱稱</span>
                      <input
                        aria-label={`${role}暱稱（主名）`}
                        disabled={false}
                        maxLength={20}
                        value={names[i] ?? ""}
                        onChange={(e) => setNames((ns) => ns.map((n, j) => (j === i ? e.target.value : n)))}
                        className="min-w-0 flex-1 rounded bg-[var(--bg)] px-2 py-1"
                      />
                    </label>
                  </div>
                );
              })}
            </div>

            <h3 className="pixel-font mt-4 font-bold">引擎（決定航行時間）</h3>
            <div className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {catalog.engines.filter((e) => e.initial).map((e) => (
                <button
                  key={e.id}
                  type="button"
                  disabled={false}
                  aria-pressed={engineId === e.id}
                  onClick={() => setEngineId(e.id)}
                  className={`block-btn p-3 text-left ${engineId === e.id ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface2)]"}`}
                >
                  <span className="block font-bold">{e.name}</span>
                  <span className="pixel-font block text-sm">{e.speedKmS} km/s・吃{e.fuelLabel}・巡航 {e.cruisePerDay}/日</span>
                  <span className="block text-xs opacity-80">
                    到月球約 {fmtDuration(384400 / e.speedKmS)}・到火星約 {fmtDuration(225_000_000 / e.speedKmS)}
                  </span>
                  <span className="mt-1 block text-xs opacity-80">{e.desc}</span>
                </button>
              ))}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <h3 className="pixel-font font-bold">物資（AI 生成清單，自由搭配）</h3>
              <button
                type="button"
                disabled={simpleMut.isPending}
                className="block-btn bg-[var(--gold)] px-3 py-1.5 text-sm text-black"
                onClick={() =>
                  run(async () => {
                    const r = await api.suggestLoadout({ crewCount, engineId });
                    setItems(r.items);
                    return { message: r.note };
                  })
                }
              >
                🤖 AI 建議配裝
              </button>
            </div>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {catalog.items.map((item) => (
                <div key={item.id} className="flex items-center gap-2 rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold">
                      {item.name}
                      <span className="ml-1 text-xs font-normal text-[var(--dim)]">
                        {item.weightKg} kg/{item.unit}
                      </span>
                    </p>
                    <p className="text-xs text-[var(--dim)]">{item.desc}</p>
                  </div>
                  <button
                    type="button"
                    aria-label={`減少${item.name}`}
                    disabled={(items[item.id] ?? 0) <= 0}
                    className="block-btn bg-[var(--bg)] px-2.5 py-0.5"
                    onClick={() => setItems((it) => ({ ...it, [item.id]: Math.max(0, (it[item.id] ?? 0) - 1) }))}
                  >
                    −
                  </button>
                  <span className="pixel-font w-8 text-center font-bold" aria-label={`${item.name}數量`}>
                    {items[item.id] ?? 0}
                  </span>
                  <button
                    type="button"
                    aria-label={`增加${item.name}`}
                    disabled={(items[item.id] ?? 0) >= item.maxQty}
                    className="block-btn bg-[var(--bg)] px-2.5 py-0.5"
                    onClick={() => setItems((it) => ({ ...it, [item.id]: Math.min(item.maxQty, (it[item.id] ?? 0) + 1) }))}
                  >
                    ＋
                  </button>
                </div>
              ))}
            </div>

            <div className="mt-4">
              <div className="flex flex-wrap justify-between text-sm">
                <span>
                  總重 <strong className={overweight ? "text-[var(--red)]" : ""}>{setupWeight.toLocaleString()} kg</strong> / {catalog.weightLimitKg.toLocaleString()} kg
                  {overweight && <span className="ml-2 font-bold text-[var(--red)]">超重，不能發射！</span>}
                </span>
                <span>預估續航（食物／水／氧氣）：約 {enduranceDays} 天</span>
              </div>
              <div className="mt-1 h-5 overflow-hidden rounded border-[3px] border-black bg-[var(--bg)]" role="progressbar" aria-valuenow={setupWeight} aria-valuemax={catalog.weightLimitKg} aria-label="總重量">
                <div
                  className="h-full transition-all"
                  style={{
                    width: `${Math.min(100, (setupWeight / catalog.weightLimitKg) * 100)}%`,
                    background: overweight ? "var(--red)" : "var(--gold)",
                  }}
                />
              </div>
            </div>

            <button
              type="button"
              disabled={overweight || simpleMut.isPending}
              className="block-btn mt-4 w-full bg-[var(--orange)] px-6 py-3 text-lg text-black sm:w-auto"
              onClick={() =>
                run(async () => {
                  const r = await api.launch({
                    crew: Array.from({ length: crewCount }, (_, i) => ({
                      name: (names[i] ?? "").trim() || DEFAULT_NAMES[i] || `船員${i + 1}`,
                      role: catalog.roles[i] ?? "船員",
                    })),
                    engineId,
                    items,
                    speed: setupSpeed,
                  });
                  // Play the liftoff overlay once, here in the session that
                  // launched. Reduced-motion users go straight to mission
                  // control; reopening later never replays it.
                  setLayerChoice(0); // liftoff view: Earth & Moon, rocket in Earth orbit
                  setSelected("rocket");
                  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
                    setLaunchNow(Date.now());
                    setLaunchAnim(Date.now());
                  }
                  return r;
                })
              }
            >
              🚀 從台北發射！
            </button>
          </section>
        ) : (
          <>
            {/* destinations & actions */}
            <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
              <section aria-label="航線與目的地" className="block-panel p-3">
                <h2 className="pixel-font text-lg font-bold">🗺 航線（月球 → 火星 → 黃帶區 → 更遠）</h2>
                <div className="mt-2 space-y-1.5">
                  {catalog.destinations.map((d) => {
                    const isCurrent = state.phase === "arrived" && state.currentId === d.id;
                    const isTarget = state.leg?.toId === d.id;
                    const dist = Math.max(Math.abs(d.distFromEarthKm - currentDest.distFromEarthKm), 100000);
                    const travelSec = engine ? dist / effectiveSpeedKmS : 0;
                    return (
                      <div key={d.id} className={`flex items-center gap-2 rounded border-2 px-2 py-1.5 ${selected === d.id ? "border-[var(--gold)] bg-[var(--surface2)]" : isCurrent || isTarget ? "border-[var(--accent)] bg-[var(--surface2)]" : "border-[var(--border)]"}`}>
                        <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 border-black text-xs" style={{ background: destExplored(d.id) ? d.color : "#1e2842" }} aria-hidden>
                          {destExplored(d.id) ? "" : "?"}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-bold">
                            <button
                              type="button"
                              aria-label={`選取目的地${d.name}`}
                              aria-pressed={selected === d.id}
                              className="text-left font-bold underline-offset-2 hover:underline"
                              onClick={() => setSelected(d.id)}
                            >
                              {d.name}
                            </button>
                            <span className={`ml-2 text-xs ${destExplored(d.id) ? "text-[var(--accent)]" : "text-[var(--dim)]"}`}>
                              {destExplored(d.id) ? "✓ 已探險" : "？ 尚未探險"}
                            </span>
                            {isCurrent && <span className="ml-2 text-[var(--accent)]">● 目前位置</span>}
                            {isTarget && <span className="ml-2 text-[var(--gold)]">● 航向中</span>}
                            {selected === d.id && <span className="ml-2 text-[var(--gold)]">◎ 已選取</span>}
                          </p>
                          <p className="text-xs text-[var(--dim)]">
                            {destExplored(d.id) ? (
                              <>
                                {d.desc}
                                {d.mineName && ` 可採：${d.mineName}。`}
                                {d.diameterKm > 0 ? ` 直徑 ${d.diameterKm.toLocaleString()} km・${d.ring}。` : ` ${d.bodyType}。`}
                              </>
                            ) : (
                              "尚未探險：細節未解鎖（地圖剪影），仍可航向；抵達後加入已探險清單。"
                            )}
                          </p>
                        </div>
                        {!isCurrent && !isTarget && (
                          <div className="shrink-0 text-right">
                            <p className="pixel-font text-xs text-[var(--dim)]">
                              {fmtKm(dist)}・約 {fmtDuration(travelSec)}
                            </p>
                            <button
                              type="button"
                              disabled={state.phase === "traveling"}
                              aria-label={`航向${d.name}`}
                              className="block-btn mt-0.5 bg-[var(--accent)] px-3 py-1 text-sm text-[var(--on-accent)]"
                              onClick={() => run(async () => await api.depart({ destinationId: d.id }))}
                            >
                              航向
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
                <p className="mt-2 text-xs text-[var(--dim)]">航行時間 = 距離 ÷ 目前引擎速度；換更快的引擎（核融合／反物質／曲速）可大幅縮短。</p>
              </section>

              <div className="space-y-3">
                <section aria-label="任務行動" className="block-panel p-3">
                  <h2 className="pixel-font text-lg font-bold">⛏ 任務行動</h2>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={state.phase !== "arrived" || state.currentId === "earth"}
                      className="block-btn bg-[var(--gold)] px-4 py-2 text-black"
                      onClick={() => run(async () => await api.mine({}))}
                    >
                      在{currentDest.name}採礦{currentDest.mineName ? `（${currentDest.mineName}）` : ""}
                    </button>
                    <button
                      type="button"
                      disabled={state.hull >= 100}
                      className="block-btn bg-[var(--surface2)] px-4 py-2"
                      onClick={() => run(async () => await api.repair({}))}
                    >
                      🔧 維修船體（零件 -{Math.max(3, Math.round((state.temporaryCrew.some((h) => h.heroId === "thor") ? 5 : 10) * (1 - crewSkillEffects(state, catalog).repairBonus)))}，維修技能{state.temporaryCrew.some((h) => h.heroId === "thor") ? "＋雷神協助" : ""}）
                    </button>
                  </div>
                  <p className="mt-2 text-xs text-[var(--dim)]">
                    🔭「AI 掃描新行星」已與下方「AI 掃描與附近探測・探險任務」整合為同一項：按一次掃描同時發現新行星（隨機風格：海洋／冰封／沙漠／七彩礦物／熔岩／森林／氣態巨行星／水晶／毒霧等，直接加入上方地圖的「已探險清單」，點清單可放大看地表）＋列出附近可探險天體，耗電力 {crewSkillEffects(state, catalog).scanPowerCost}（通訊技能折抵）、冷卻 15 分鐘。
                    目前已探險 {state.exploredBodies.length} 個天體。
                  </p>
                </section>

                <section aria-label="研發" className="block-panel p-3">
                  <h2 className="pixel-font text-lg font-bold">🔬 船員研發（防禦・武器・引擎）</h2>
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {catalog.techs.map((t) => {
                      const owned = state.tech.includes(t.id);
                      const discount = heroFx?.researchDiscount ?? 0;
                      const effCost = Object.fromEntries(
                        Object.entries(t.cost).map(([k, v]) => [k, Math.max(1, Math.ceil(v * (1 - discount)))]),
                      );
                      const costText = Object.entries(effCost)
                        .map(([k, v]) => `${ELEMENT_LABELS[k] ?? RESOURCE_LABELS[k] ?? k} ${v}`)
                        .join("＋") + (discount > 0 ? `（黑豹與研究技能 -${Math.round(discount * 100)}%）` : "");
                      const affordable = Object.entries(effCost).every(
                        ([k, v]) => (state.resources[k] ?? 0) + (state.elements[k] ?? 0) >= v,
                      );
                      return (
                        <div key={t.id} className={`rounded border-2 p-2 ${owned ? "border-[var(--accent)] bg-[var(--surface2)]" : "border-[var(--border)]"}`}>
                          <p className="text-sm font-bold">
                            {t.name} {owned && <span className="text-[var(--accent)]">✓ 已完成</span>}
                          </p>
                          <p className="text-xs text-[var(--dim)]">{t.desc}</p>
                          {!owned && (
                            <>
                              <p className="mt-1 text-xs">需要：{costText}</p>
                              <button
                                type="button"
                                disabled={!affordable}
                                aria-label={`研發${t.name}`}
                                className="block-btn mt-1 bg-[var(--accent)] px-3 py-1 text-sm text-[var(--on-accent)]"
                                onClick={() => run(async () => await api.research({ techId: t.id }))}
                              >
                                研發
                              </button>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <p className="mt-2 text-xs text-[var(--dim)]">
                    元素路線：月球氦-3 → 核融合引擎；黃帶區稀有金屬 → 裝甲與武器；歐特雲反物質 → 0.7c 反物質引擎（含時間膨脹）；奇異物質 → 曲速（科幻）。
                  </p>
                </section>
              </div>
            </div>

            {data && <ExplorationPanel state={state} catalog={catalog} nowMs={nowMs} fuelInfo={data.fuelInfo} />}
          </>
        )}

        {/* commit log: scrollable, week/month folding */}
        <MissionLog commits={data.commits} />

        {/* reset */}
        {state.phase !== "prelaunch" && (
          <section aria-label="重置任務" className="mt-3 rounded border-2 border-dashed border-[var(--red)] p-3">
            {!confirmReset ? (
              <button type="button" className="block-btn bg-[var(--surface2)] px-4 py-2 text-[var(--red)]" onClick={() => setConfirmReset(true)}>
                重置任務（回到未出發）
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <p className="w-full text-sm font-bold text-[var(--red)]">確定要重置嗎？目前這條任務線的進度將被清除，回到台北發射前。</p>
                <button
                  type="button"
                  className="block-btn bg-[var(--red)] px-4 py-2 text-white"
                  onClick={() => {
                    setConfirmReset(false);
                    run(async () => await api.resetMission({ confirm: true }));
                  }}
                >
                  確定重置
                </button>
                <button type="button" className="block-btn bg-[var(--surface2)] px-4 py-2" onClick={() => setConfirmReset(false)}>
                  取消
                </button>
              </div>
            )}
          </section>
        )}

        </div>
        )}

        <p className="mt-4 text-center text-xs text-[var(--dim)]">
          單一任務線存在伺服器端：重開、換裝置都是同一進度，離線期間依真實時間與倍率繼續推進。目前全開放控制，開啟即可操控；向左滑進休息室看船員生活、英雄與植物，向右推進座艙用十字準星瞄準武器。地圖預設只顯示綠色目標航線，點火箭才顯示偏航紀錄線（偏航橘線／過去原定藍虛線／事件標記）與火箭前方一小段金色預測方向，點其他 icon（星球／寶物／黑洞／基地／救援）跳出單一資訊泡泡、再點關閉，已探險清單與未探險剪影不變；座艙搖桿可偏航取得寶物，武器光束顏色依選擇的武器與研發進度自動換色、蓄力發射；黑洞從旁經過可繞行、加速逃離或靠近觀測，逾時自動繞過；探險數迴答對跳成功提示領獎、可付物資看答案；物資危機可按 SOS 求救，地球救援船（速度依世界經濟）與基地物資艙競速抵達。
        </p>
      </main>
    </div>
  );
}
