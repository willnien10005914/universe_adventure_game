// v10 fuel system UI: engine-specific fuel kinds, nearby-scan fuel
// budgeting ("還能探險幾次"), production sources (crew/ship waste ->
// methane, solar panels -> power, exploration feedstock -> refining) and
// the ship resource overview. All numbers come from the server state +
// fuelInfo; refining/scan actions are validated server-side.

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { friendlyError } from "./errorText";
import { crewSkillEffects } from "./crewProfiles";

type Data = ApiResponse<typeof api, "getState">;
type State = Data["state"];
type Catalog = Data["catalog"];
type FuelInfo = Data["fuelInfo"];

const ENGINE_TIERS = ["chem", "sail", "ion", "nuclear", "fusion", "antimatter", "warp"];
const ENGINE_TECH: Record<string, string> = {
  fusion: "fusionEngine", antimatter: "antimatterEngine", warp: "warpEngine",
};
// Which kinds the current engine can burn (mirrors server ENGINE_FUEL).
const ENGINE_KINDS: Record<string, string[]> = {
  chem: ["methane", "kerosene", "lox"],
  sail: ["power"],
  ion: ["xenon", "power"],
  nuclear: ["hydrogen", "power"],
  fusion: ["he3", "power"],
  antimatter: ["antimatter", "power"],
  warp: ["exotic", "power"],
};
const KIND_NAMES: Record<string, string> = {
  kerosene: "汽油／煤油", methane: "甲烷／瓦斯", lox: "液氧", xenon: "氙／氬推進劑",
  hydrogen: "液氫", he3: "氦-3", antimatter: "反物質", exotic: "奇異物質",
  power: "電力", waste: "有機廢棄物", crude: "原油類原料", ice: "水冰",
  water: "飲用水", oxygen: "氧氣", food: "食物", parts: "零件", seeds: "種子",
  rareMetal: "稀有金屬", iron: "鐵礦",
};
const kindName = (k: string) => KIND_NAMES[k] ?? k;
const stockOf = (state: State, catalog: Catalog, k: string) => {
  const kind = catalog.fuelKinds.find((x) => x.id === k);
  if (kind?.store === "elements" || k === "rareMetal" || k === "iron") return state.elements[k] ?? 0;
  return state.resources[k] ?? 0;
};
const fmt = (v: number) => (Math.round(v * 10) / 10).toLocaleString();

export function FuelSummary(props: { state: State; catalog: Catalog; fuelInfo: FuelInfo }) {
  const { state, catalog, fuelInfo } = props;
  if (state.phase === "prelaunch") return null;
  const engine = catalog.engines.find((e) => e.id === state.engineId);
  return (
    <section
      aria-label="燃料與資源摘要"
      className={`block-panel mt-3 p-3 ${fuelInfo.criticalFuel ? "border-[var(--red)]" : fuelInfo.lowFuel ? "border-[var(--gold)]" : ""}`}
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="pixel-font font-bold">⛽ 燃料與資源</h2>
        <span className="text-sm text-[var(--dim)]">
          {state.shipName}・{engine?.name}（吃{engine?.fuelLabel}）
        </span>
        {fuelInfo.criticalFuel ? (
          <span className="rounded border-2 border-[var(--red)] px-2 py-0.5 text-xs font-bold text-[var(--red)]" role="alert">
            ⚠ 燃料危急：歸零後靠慣性滑行（航速 1/4），快補給
          </span>
        ) : fuelInfo.lowFuel ? (
          <span className="rounded border-2 border-[var(--gold)] px-2 py-0.5 text-xs font-bold text-[var(--gold)]" role="alert">
            ⚠ 低燃料警告
          </span>
        ) : null}
      </div>
      <div className="mt-2 grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
        <div className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2 py-1.5">
          <p className="text-xs text-[var(--dim)]">可用引擎燃料</p>
          <p className="pixel-font text-lg font-bold">{Math.floor(fuelInfo.availableUnits)} 單位</p>
          <p className="text-[11px] text-[var(--dim)]">巡航每天耗 {fuelInfo.cruisePerDay}・約 {fuelInfo.cruiseDays} 天</p>
        </div>
        <div className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2 py-1.5">
          <p className="text-xs text-[var(--dim)]">還能探險降落</p>
          <p className="pixel-font text-lg font-bold">約 {fuelInfo.explorationTrips} 次</p>
          <p className="text-[11px] text-[var(--dim)]">以每次約 {fuelInfo.typicalLandingFuel} 單位估（依距離 6–34）</p>
        </div>
        <div className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2 py-1.5">
          <p className="text-xs text-[var(--dim)]">☀️ 太陽能充電</p>
          <p className="pixel-font text-lg font-bold">+{fuelInfo.solarPowerPerDay}/日</p>
          <p className="text-[11px] text-[var(--dim)]">
            {state.fuelSystem.solarPanels} 組板・日照強度 {Math.round(fuelInfo.solarFactor * 100)}%（離太陽越遠越弱）
          </p>
        </div>
        <div className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2 py-1.5">
          <p className="text-xs text-[var(--dim)]">♻️ 廢棄物產出</p>
          <p className="pixel-font text-lg font-bold">+{fuelInfo.wastePerDay}/日</p>
          <p className="text-[11px] text-[var(--dim)]">船員＋飛船有機廢棄物，可分解產甲烷</p>
        </div>
      </div>
      <p className="mt-1.5 text-xs text-[var(--dim)]">
        食物 {Math.floor(state.resources.food ?? 0)}・飲用水 {Math.floor(state.resources.water ?? 0)}・氧氣 {Math.floor(state.resources.oxygen ?? 0)}・
        電力 {Math.floor(state.resources.power ?? 0)}/{fuelInfo.powerCap}・船體 {Math.round(state.hull)}%。
        燃料分種類庫存、精煉操作與引擎升級需求在休息室船艙面板。
      </p>
    </section>
  );
}

export function FuelPanel(props: {
  state: State; catalog: Catalog; fuelInfo: FuelInfo;
  nowMs: number; fetchedAt: number; readOnly?: boolean;
}) {
  const { state, catalog, fuelInfo, nowMs, fetchedAt } = props;
  const readOnly = props.readOnly ?? false;
  const [notice, setNotice] = useState("");
  const queryClient = useQueryClient();
  const mut = useMutation({
    mutationFn: async (fn: () => Promise<{ message: string }>) => await fn(),
    onSuccess: (r) => setNotice(r.message),
    onError: (e) => setNotice(friendlyError(e)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["mission"] }),
  });
  if (state.phase === "prelaunch") return null;
  const engine = catalog.engines.find((e) => e.id === state.engineId);
  const tierIdx = ENGINE_TIERS.indexOf(state.engineId);
  const nextEngine = catalog.engines.find((e) => e.id === ENGINE_TIERS[tierIdx + 1]);
  const nextTech = nextEngine ? catalog.techs.find((t) => t.id === ENGINE_TECH[nextEngine.id]) : undefined;
  const compatible = ENGINE_KINDS[state.engineId] ?? [];
  const crewN = Math.max(1, state.crew.filter((c) => c.alive !== false).length);
  const recycle = state.tech.includes("recycler") ? 0.5 : 1;
  const resourcesOverview = [
    { label: "食物", stock: state.resources.food ?? 0, perDay: crewN * (state.tech.includes("greenhouse") ? 0.45 : 0.9), unit: "公斤" },
    { label: "飲用水", stock: state.resources.water ?? 0, perDay: crewN * 2.2 * recycle, unit: "公升" },
    { label: "氧氣", stock: state.resources.oxygen ?? 0, perDay: crewN * 0.84 * recycle, unit: "公斤" },
    { label: "電力", stock: state.resources.power ?? 0, perDay: -fuelInfo.solarPowerPerDay, unit: "單位" },
    { label: "引擎燃料", stock: fuelInfo.availableUnits, perDay: fuelInfo.cruisePerDay, unit: "單位" },
    { label: "有機廢棄物", stock: state.resources.waste ?? 0, perDay: -fuelInfo.wastePerDay, unit: "單位" },
  ];
  const refining = state.fuelSystem.refining;
  const crewSecNow = state.crewGameSec + Math.max(0, (nowMs - fetchedAt) / 1000) * state.speed;
  const refineLeftHours = refining ? Math.max(0, (refining.readyAtCrewSec - crewSecNow) / 3600) : 0;
  const refinery = state.tech.includes("fuelRefinery");
  const refiningFx = crewSkillEffects(state, catalog);

  return (
    <section aria-label="飛船燃料與資源總覽" className="block-panel mt-3 p-3">
      <h2 className="pixel-font text-lg font-bold">⛽ 飛船燃料與資源總覽</h2>
      <p className="mt-1 text-sm">
        目前引擎：<strong className="text-[var(--gold)]">{engine?.name}</strong>（{state.shipName}第 {state.shipGeneration} 代）・
        吃<strong>{engine?.fuelLabel}</strong>・巡航每天耗 {fuelInfo.cruisePerDay} 單位・
        可用燃料 <strong>{Math.floor(fuelInfo.availableUnits)} 單位</strong>（約巡航 {fuelInfo.cruiseDays} 天／探險降落 {fuelInfo.explorationTrips} 次）。
        出發加速、偏航撿寶、探險降落、繞行／逃離都扣這種燃料；武器耗電力。
      </p>
      {nextEngine ? (
        <p className="mt-1 text-sm text-[var(--dim)]">
          下一階引擎：<strong className="text-[var(--text)]">{nextEngine.name}</strong>（吃{nextEngine.fuelLabel}）。
          {nextTech
            ? <>升級需研發「{nextTech.name}」（{Object.entries(nextTech.cost).map(([k, v]) => `${kindName(k)} ${v}`).join("＋")}），或等地球救援新船換裝。不相容的舊燃料會保留，可精煉轉換。</>
            : <>初始引擎靠地球新船換裝升級；不相容的舊燃料會保留，可精煉轉換。</>}
        </p>
      ) : (
        <p className="mt-1 text-sm text-[var(--dim)]">已是最高階引擎。</p>
      )}
      {(fuelInfo.lowFuel || fuelInfo.criticalFuel) && (
        <p className="mt-2 rounded border-2 border-[var(--gold)] bg-[var(--bg)] px-3 py-2 text-sm font-bold" role="alert">
          ⚠ {fuelInfo.criticalFuel ? "燃料危急" : "低燃料"}：補給方式 — 等太陽能充電、廢棄物分解產甲烷、在下方精煉原料（水冰／原油／廢棄物）、
          去附近小行星探險採集原料，或呼叫 SOS／基地物資艙。燃料歸零不會卡死：飛船靠慣性以 1/4 航速滑行，邊充電邊回收。
        </p>
      )}
      {notice && (
        <p className="mt-2 rounded border-2 border-[var(--accent)] bg-[var(--surface2)] px-3 py-2 text-sm font-bold" role="status">
          {notice}
        </p>
      )}

      <h3 className="pixel-font mt-3 font-bold">資源產消（每日）</h3>
      <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {resourcesOverview.map((r) => (
          <div key={r.label} className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2 py-1.5">
            <p className="text-xs text-[var(--dim)]">{r.label}</p>
            <p className="pixel-font text-lg font-bold">{fmt(r.stock)} <span className="text-xs font-normal text-[var(--dim)]">{r.unit}</span></p>
            <p className="text-[11px] text-[var(--dim)]">
              {r.perDay > 0
                ? `每天耗 ${fmt(r.perDay)}・約可用 ${Math.floor(r.stock / r.perDay)} 天`
                : `每天產 ${fmt(-r.perDay)}`}
            </p>
          </div>
        ))}
        <div className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2 py-1.5">
          <p className="text-xs text-[var(--dim)]">船體完整度</p>
          <p className="pixel-font text-lg font-bold">{Math.round(state.hull)}%</p>
          <p className="text-[11px] text-[var(--dim)]">零件 {Math.floor(state.resources.parts ?? 0)} 可維修</p>
        </div>
      </div>

      <h3 className="pixel-font mt-3 font-bold">燃料庫存（分種類）</h3>
      <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        {catalog.fuelKinds.map((kind) => {
          const stock = stockOf(state, catalog, kind.id);
          const usable = compatible.includes(kind.id);
          return (
            <div
              key={kind.id}
              className={`rounded border-2 px-2 py-1.5 ${usable ? "border-[var(--accent)]" : "border-[var(--border)] opacity-90"}`}
              title={kind.desc}
            >
              <p className="flex items-center justify-between gap-1 text-xs">
                <span>{kind.icon} {kind.name}</span>
                <span className={usable ? "font-bold text-[var(--accent)]" : "text-[var(--dim)]"}>
                  {usable ? "目前引擎可用" : "囤積／精煉"}
                </span>
              </p>
              <p className="pixel-font text-lg font-bold">{fmt(stock)}</p>
              <p className="text-[11px] text-[var(--dim)]">{kind.desc}</p>
            </div>
          );
        })}
      </div>
      <p className="mt-1 text-xs text-[var(--dim)]">
        累計已燒燃料 {fmt(state.fuelSystem.totalBurned)} 單位・已完成精煉 {state.fuelSystem.totalRefined} 批・
        太陽能板 {state.fuelSystem.solarPanels} 組（日照 {Math.round(fuelInfo.solarFactor * 100)}%，充電 +{fuelInfo.solarPowerPerDay}/日
        {state.tech.includes("solarArray") ? "，高效陣列生效中" : ""}）・廢棄物 +{fuelInfo.wastePerDay}/日（{crewN} 名船員＋飛船運作）。
      </p>

      <h3 className="pixel-font mt-3 font-bold">🧪 燃料精煉（原料轉換）</h3>
      {refining ? (
        <p className="mt-1 rounded border-2 border-[var(--gold)] bg-[var(--bg)] px-3 py-2 text-sm" role="status">
          精煉進行中：{catalog.refineRecipes.find((r) => r.id === refining.recipeId)?.name ?? "精煉"}（{refining.batches} 批），
          約剩 {refineLeftHours.toFixed(1)} 個船員遊戲小時完成，產出{" "}
          {Object.entries(refining.outputs).map(([k, v]) => `${kindName(k)} +${v}`).join("、")} 入庫。離線也會計時。
        </p>
      ) : (
        <p className="mt-1 text-sm text-[var(--dim)]">
          選配方開始精煉（一次一批爐，依船員遊戲時間完成）。
          {refinery ? "燃料精煉廠生效：產量 +40%、時間減半。" : "研發「燃料精煉廠」可讓產量 +40%、時間減半。"}
          {refiningFx.refiningYield > 0 && `船員精煉技能：產量 +${Math.round(refiningFx.refiningYield * 100)}%、時間 -${Math.round(refiningFx.refiningTimeDiscount * 100)}%。`}
          {state.tech.includes("recycler") ? "高效回收系統生效：廢棄物產甲烷提升。" : ""}
        </p>
      )}
      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
        {catalog.refineRecipes.map((recipe) => {
          const quote = (batches: number) => {
            const outputs = Object.entries(recipe.outputs).map(([k, v]) => {
              let per = v;
              if (recipe.id === "wasteToMethane" && k === "methane" && state.tech.includes("recycler")) per = 5;
              return `${kindName(k)} +${fmt(per * batches * (refinery ? 1.4 : 1) * (1 + refiningFx.refiningYield))}`;
            }).join("、");
            const inputs = Object.entries(recipe.inputs)
              .map(([k, v]) => `${kindName(k)} ${v * batches}`).join("＋");
            return { inputs, outputs, hours: ((recipe.hours * batches) / (refinery ? 2 : 1)) * (1 - refiningFx.refiningTimeDiscount) };
          };
          const canAfford = (batches: number) =>
            Object.entries(recipe.inputs).every(([k, v]) => stockOf(state, catalog, k) >= v * batches);
          const q1 = quote(1);
          return (
            <div key={recipe.id} className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] p-2.5">
              <p className="font-bold">{recipe.icon} {recipe.name}</p>
              <p className="mt-0.5 text-xs text-[var(--dim)]">{recipe.desc}</p>
              <p className="mt-1 text-sm">
                每批：{q1.inputs} → <strong className="text-[var(--accent)]">{q1.outputs}</strong>（約 {q1.hours.toFixed(1)} 船員遊戲小時）
              </p>
              {!readOnly && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {[1, 5].map((batches) => (
                    <button
                      key={batches}
                      type="button"
                      disabled={mut.isPending || !!refining || !canAfford(batches)}
                      aria-label={`精煉${recipe.name} ${batches} 批`}
                      className="block-btn bg-[var(--gold)] px-3 py-1.5 text-sm text-black"
                      onClick={() =>
                        mut.mutate(async () => await api.startRefine({ recipeId: recipe.id, batches }))
                      }
                    >
                      精煉 {batches} 批
                    </button>
                  ))}
                  {!canAfford(1) && <span className="self-center text-xs font-bold text-[var(--red)]">原料不足</span>}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {readOnly && <p className="mt-2 text-xs text-[var(--dim)]">朋友觀看模式（唯讀）：可看燃料庫存與精煉進度，不能操作精煉。</p>}
    </section>
  );
}
