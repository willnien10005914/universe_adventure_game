// Lounge screen (swipe left from the main screen): the crew's living
// quarters as a scene — kitchen, exercise corner, chat sofa, hero berths,
// pets, and the greenhouse wall whose layout changes with what is planted
// (lettuce hydroponic rack, potato soil pots, tomato trellis, apple tree
// growing tall). Crew activities rotate by time/state; the latest crew OS
// line per member shows as a speech bubble. Planting/harvesting controls
// (GreenhousePanel) and the full cabin status live below the scene in
// App.tsx; this file is the scene itself. Read-only in spectator mode.

import type { ApiResponse } from "./api";
import type { api } from "./api";
import { HeroIcon, heroFactors } from "./gamePanels";

type Data = ApiResponse<typeof api, "getState">;
type State = Data["state"];
type Catalog = Data["catalog"];
type CrewOsEntry = Data["crewOs"][number];

type Zone = {
  id: string; label: string; icon: string; activities: string[];
};
const ZONES: Zone[] = [
  { id: "kitchen", label: "廚房", icon: "🍳", activities: ["煮太空拉麵", "煎馬鈴薯餅", "準備餐點", "烤生菜捲"] },
  { id: "exercise", label: "運動區", icon: "🏋️", activities: ["做體能訓練", "踩太空腳踏車", "拉彈力繩", "做瑜伽"] },
  { id: "chat", label: "交流沙發", icon: "🛋️", activities: ["聊天交流", "下棋放鬆", "看地球新聞", "寫任務日誌"] },
  { id: "greenhouse", label: "溫室牆", icon: "🌿", activities: ["在溫室澆水", "檢查植物", "修剪番茄藤", "聞蘋果花香"] },
];

// Deterministic per-crew activity that rotates every few minutes and
// reacts to state: tired crew rest, hungry crew head to the kitchen.
function crewActivity(
  state: State,
  crew: State["crew"][number],
  index: number,
  nowMs: number,
): { zone: Zone; activity: string } {
  if (crew.health < 50) return { zone: ZONES[2]!, activity: "在沙發休息養傷" };
  if (crew.morale < 40) return { zone: ZONES[2]!, activity: "看窗外發呆放鬆" };
  const slot = Math.floor(nowMs / 180000);
  const zone = ZONES[(slot + index) % ZONES.length]!;
  const activity = zone.activities[(slot + index * 2) % zone.activities.length]!;
  return { zone, activity };
}

function plantStage(
  state: State,
  catalog: Catalog,
  plant: NonNullable<State["greenhouse"]["plots"][number]>,
  nowMs: number,
  fetchedAt: number,
): { crop: Catalog["crops"][number]; stage: number; mature: boolean; progress: number } {
  const crop = catalog.crops.find((c) => c.id === plant.cropId) ?? catalog.crops[0]!;
  const engine = catalog.engines.find((e) => e.id === state.engineId);
  const beta = engine ? Math.min(engine.speedKmS / 299792.458, 0.999) : 0;
  const dilation = Math.sqrt(1 - beta * beta);
  const rate =
    state.speed * dilation *
    (state.tech.includes("greenhouse") ? 1.5 : 1) *
    heroFactors(state).plantFactor;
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

// Each crop changes how the cabin interior looks, not just its icon.
function PlotScene(props: {
  state: State; catalog: Catalog; index: number; nowMs: number; fetchedAt: number;
  magic: boolean;
}) {
  const { state, catalog, index, nowMs, fetchedAt, magic } = props;
  const plant = state.greenhouse.plots[index] ?? null;
  if (!plant) {
    return (
      <div className="flex min-h-28 flex-col items-center justify-end rounded border-2 border-dashed border-[var(--border)] bg-[#0d1528] px-1 pb-1.5 text-center">
        <span className="text-2xl opacity-40" aria-hidden>🕳️</span>
        <span className="text-[11px] text-[var(--dim)]">第 {index + 1} 格・空位</span>
      </div>
    );
  }
  const { crop, stage, mature, progress } = plantStage(state, catalog, plant, nowMs, fetchedAt);
  const icon = crop.stageIcons[stage];
  const iconSize = 22 + stage * 9 + (crop.id === "appleTree" ? stage * 5 : 0);
  const fixture =
    crop.id === "lettuce" ? (
      // hydroponic rack: stacked blue trays with water lines
      <div aria-hidden className="w-full px-1">
        {[0, 1].map((row) => (
          <div key={row} className="mb-0.5 flex justify-center gap-1 rounded bg-[#1d4d7a] px-1 py-0.5">
            {[0, 1, 2].map((n) => (
              <span key={n} style={{ fontSize: Math.max(12, iconSize - 12), lineHeight: 1 }}>{icon}</span>
            ))}
          </div>
        ))}
        <div className="text-center text-[10px] text-[#8fd8e8]">💧水耕架</div>
      </div>
    ) : crop.id === "potato" ? (
      // soil pot
      <div aria-hidden className="text-center">
        <div style={{ fontSize: iconSize, lineHeight: 1 }}>{icon}</div>
        <div className="mx-auto h-3 w-14 rounded-b-lg bg-[#7a4a21]" />
        <div className="text-[10px] text-[#c9a86a]">🪴土盆</div>
      </div>
    ) : crop.id === "tomato" ? (
      // trellis with climbing vine
      <div aria-hidden className="relative text-center">
        <div className="mx-auto flex w-14 justify-between text-[#5fc94e]">
          <span className="block h-16 w-1 bg-[#8a6a3a]" />
          <span className="block h-16 w-1 bg-[#8a6a3a]" />
        </div>
        <div className="absolute inset-x-0 top-1" style={{ fontSize: iconSize, lineHeight: 1 }}>{icon}</div>
        <div className="text-[10px] text-[#7ee8a2]">🎋藤架</div>
      </div>
    ) : (
      // apple tree: grows tall and takes over its corner
      <div aria-hidden className="relative text-center">
        <div
          className="flex items-end justify-center"
          style={{ height: 34 + stage * 14, fontSize: iconSize + 8, lineHeight: 1, transition: "height 0.6s ease" }}
        >
          {icon}
        </div>
        {mature && <span className="absolute right-1 top-0 text-lg">🍎🍎</span>}
        <div className="text-[10px] text-[#7ee8a2]">🌳果樹角</div>
      </div>
    );
  return (
    <div
      className={`relative flex min-h-28 flex-col items-center justify-end rounded border-2 px-1 pb-1.5 text-center ${
        mature ? "border-[var(--accent)] bg-[#12240f]" : "border-[var(--border)] bg-[#0d1a12]"
      }`}
      aria-label={`第 ${index + 1} 格${crop.name}，成長 ${Math.round(progress * 100)}%${mature ? "，成熟可收成" : ""}`}
    >
      {magic && (
        <span className="sparkle pointer-events-none absolute inset-x-0 top-0 text-center text-sm" aria-hidden>
          ✨✨✨
        </span>
      )}
      {fixture}
      <span className="mt-0.5 text-[11px] font-bold">
        {crop.name}
        <span className={mature ? "text-[var(--accent)]" : "text-[var(--gold)]"}>
          {mature ? "・成熟！" : `・${Math.round(progress * 100)}%`}
        </span>
      </span>
    </div>
  );
}

export function LoungeScene(props: {
  state: State;
  catalog: Catalog;
  nowMs: number;
  fetchedAt: number;
  crewOs: CrewOsEntry[];
  readOnly: boolean;
}) {
  const { state, catalog, nowMs, fetchedAt, crewOs, readOnly } = props;
  const alive = state.crew.filter((c) => c.alive !== false);
  const dead = state.crew.filter((c) => c.alive === false);
  const magicHero = state.temporaryCrew.some(
    (h) => h.heroId === "witch" || h.heroId === "strange",
  );
  const plantedCount = state.greenhouse.plots.filter(Boolean).length;
  const cropMix = [...new Set(
    state.greenhouse.plots.filter(Boolean).map(
      (p) => catalog.crops.find((c) => c.id === p!.cropId)?.name ?? p!.cropId,
    ),
  )];
  // Latest OS line per crew member, shown as a speech bubble in the scene.
  const latestOs = new Map<string, CrewOsEntry>();
  for (const entry of crewOs) {
    if (!latestOs.has(entry.crewName)) latestOs.set(entry.crewName, entry);
  }
  const byZone = new Map<string, { crew: State["crew"][number]; activity: string; index: number }[]>();
  alive.forEach((crew, index) => {
    const { zone, activity } = crewActivity(state, crew, index, nowMs);
    const list = byZone.get(zone.id) ?? [];
    list.push({ crew, activity, index });
    byZone.set(zone.id, list);
  });

  return (
    <section aria-label="船艙休息室場景" className="block-panel mt-3 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="pixel-font text-lg font-bold">🛋️ 船艙休息室・「{state.shipName}」生活區</h2>
        <span className="text-sm text-[var(--dim)]">
          {readOnly ? "朋友觀看模式（唯讀）：只能看，不能操作" : "大家煮飯、運動、交流的地方；往下滑可種植與收成"}
        </span>
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        溫室種了 {plantedCount} 格{cropMix.length > 0 ? `（${cropMix.join("、")}）` : "（還沒種東西）"}
        {magicHero ? "・✨ 英雄魔法正在催生植物，溫室牆閃閃發光" : ""}
        {state.temporaryCrew.length > 0
          ? `・目前 ${state.temporaryCrew.length} 位英雄在船上`
          : "・目前沒有英雄在船上"}
        {state.pets.length > 0 ? `・寵物 ${state.pets.map((p) => `${p.icon}${p.name}`).join("、")}` : ""}
        。種不同植物，休息室的佈置會不一樣：生菜是水耕架、馬鈴薯是土盆、番茄爬藤架、蘋果樹會長高佔滿角落。
      </p>

      {/* room: window strip, then activity zones */}
      <div className="mt-2 overflow-hidden rounded border-[3px] border-black bg-[#0a1024]">
        <div className="flex items-center justify-between bg-[#05081a] px-3 py-1.5 text-xs" aria-hidden>
          <span>🪟 舷窗外：{state.leg ? "星流緩緩後退" : "靜靜的星空"}</span>
          <span className="pixel-font text-[var(--gold)]">
            {state.phase === "prelaunch" ? "尚未發射" : state.leg ? "航行中" : "停靠中"}
          </span>
          <span>✨ ⭐ ✨</span>
        </div>
        <div className="grid grid-cols-1 gap-2 p-2 sm:grid-cols-2 lg:grid-cols-4">
          {ZONES.map((zone) => (
            <div key={zone.id} className="rounded border-2 border-[var(--border)] bg-[var(--surface)] p-2" aria-label={`${zone.label}區`}>
              <p className="pixel-font text-sm font-bold">
                <span aria-hidden>{zone.icon}</span> {zone.label}
              </p>
              <div className="mt-1.5 space-y-2">
                {(byZone.get(zone.id) ?? []).map(({ crew, activity }) => {
                  const os = latestOs.get(crew.name);
                  return (
                    <div key={crew.name} className="rounded bg-[var(--surface2)] px-2 py-1.5">
                      <p className="flex items-center gap-1.5 text-sm font-bold">
                        <span className="bob inline-block text-xl" aria-hidden>🧑‍🚀</span>
                        {crew.name}
                        <span className="text-xs font-normal text-[var(--gold)]">{crew.role}</span>
                      </p>
                      <p className="text-xs text-[var(--dim)]">
                        正在{activity}
                        {zone.id === "kitchen" && <span className="steam ml-1" aria-hidden>♨️</span>}
                        {zone.id === "exercise" && <span aria-hidden> 💪</span>}
                        {zone.id === "chat" && <span aria-hidden> 💬</span>}
                      </p>
                      {os && (
                        <p className="mt-1 rounded-lg rounded-bl-none border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs" aria-label={`${crew.name}的船員 OS`}>
                          💭 {os.text.length > 60 ? `${os.text.slice(0, 60)}…` : os.text}
                        </p>
                      )}
                    </div>
                  );
                })}
                {(byZone.get(zone.id) ?? []).length === 0 && (
                  <p className="text-xs text-[var(--dim)]">現在沒人在這裡。</p>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* heroes + pets berth */}
        <div className="mx-2 mb-2 rounded border-2 border-[var(--gold)] bg-[var(--surface)] p-2" aria-label="英雄與寵物區">
          <p className="pixel-font text-sm font-bold">🦸 英雄休息區</p>
          {state.temporaryCrew.length === 0 && state.pets.length === 0 ? (
            <p className="mt-1 text-sm text-[var(--dim)]">
              目前沒有英雄或寵物在船上。在小行星／小星球探險時可能遇到復仇者英雄，邀請上船後會住在這裡幫忙。
            </p>
          ) : (
            <div className="mt-1.5 flex flex-wrap gap-2">
              {state.temporaryCrew.map((h) => {
                const hero = catalog.heroes.find((x) => x.id === h.heroId);
                if (!hero) return null;
                const remainingDays = Math.max(0, (h.expiresAtCrewSec - state.crewGameSec) / 86400);
                return (
                  <div key={h.heroId} className="flex items-center gap-2 rounded bg-[var(--surface2)] px-2 py-1.5">
                    <HeroIcon hero={hero} size={40} />
                    <div>
                      <p className="text-sm font-bold">
                        {hero.name} <span className="text-xs text-[var(--gold)]">{hero.title}</span>
                      </p>
                      <p className="text-xs text-[var(--accent)]">{hero.ability}</p>
                      <p className="pixel-font text-[11px] text-[var(--dim)]">
                        剩餘停留約 {remainingDays.toFixed(1)} 遊戲日・來自{h.sourceName}
                      </p>
                    </div>
                  </div>
                );
              })}
              {state.pets.map((pet) => (
                <div key={pet.name} className="flex items-center gap-2 rounded bg-[var(--surface2)] px-2 py-1.5">
                  <span className="bob inline-block text-3xl" aria-hidden>{pet.icon}</span>
                  <div>
                    <p className="text-sm font-bold">{pet.name}</p>
                    <p className="text-xs text-[var(--dim)]">{pet.species}・船上寵物，提升心情</p>
                  </div>
                </div>
              ))}
            </div>
          )}
          {dead.length > 0 && (
            <p className="mt-2 text-xs text-[var(--dim)]">
              🕯 紀念牆：{dead.map((c) => `${c.name}（${c.role}）`).join("、")}——黑白紀念照片掛在休息室牆上，大家每天都會看見。
            </p>
          )}
        </div>

        {/* greenhouse wall: layout follows what is planted */}
        <div className="mx-2 mb-2 rounded border-2 border-[var(--accent)] bg-[var(--surface)] p-2" aria-label="溫室牆種植佈置">
          <p className="pixel-font text-sm font-bold">
            🌿 溫室牆・種植佈置（{plantedCount}/{state.greenhouse.plots.length} 格）
            {magicHero && <span className="ml-2 text-[var(--gold)]">✨ 魔法催生中</span>}
          </p>
          <div className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {state.greenhouse.plots.map((_, i) => (
              <PlotScene
                key={i}
                state={state}
                catalog={catalog}
                index={i}
                nowMs={nowMs}
                fetchedAt={fetchedAt}
                magic={magicHero}
              />
            ))}
          </div>
          <p className="mt-1 text-xs text-[var(--dim)]">
            {readOnly
              ? "觀看模式只能看植物長大，種植與收成由船長操作。"
              : "往下滑到「船艙溫室」選作物、種植與收成；成熟的格子會亮綠框。"}
          </p>
        </div>
      </div>
    </section>
  );
}
