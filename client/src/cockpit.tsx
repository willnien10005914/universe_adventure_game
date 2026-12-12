// Cockpit screen (swipe right from the main screen): pilot view with a
// starfield window, instrument dashboard, and the weapon system. During
// an alien attack the crosshair aims at the enemy's moving weak point and
// clicking / pressing fire shoots the selected weapon — laser (researched,
// burns power, fast low damage) or missiles (finite ammo, slow high
// damage) — validated and deducted server-side via fireLaser. With no
// attack in progress the same viewport is a practice range that never
// consumes ammo or power. Read-only (spectator) mode can aim and look,
// but cannot fire or resolve the event.

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { friendlyError } from "./errorText";

type Data = ApiResponse<typeof api, "getState">;
type State = Data["state"];
type Catalog = Data["catalog"];

// Mirror of the server's weak-point motion (actions.ts WEAK_BOUNDS /
// reflect / weakPointAtTime) so the glowing weak point shown here is
// exactly where the server judges the shot.
const WEAK_BOUNDS = { minX: 0.2, maxX: 0.8, minY: 0.25, maxY: 0.75 };
function reflect(v: number, lo: number, hi: number): number {
  const span = hi - lo;
  if (span <= 0) return lo;
  let t = (v - lo) % (2 * span);
  if (t < 0) t += 2 * span;
  return lo + (t <= span ? t : 2 * span - t);
}
function weakPointNow(
  ev: NonNullable<State["pendingEvent"]>,
  nowMs: number,
): { x: number; y: number } {
  const base = ev.weakPoint ?? { x: 0.5, y: 0.5 };
  const vel = ev.weakPointVel ?? { x: 0, y: 0 };
  const dt = Math.max(0, (nowMs - (ev.weakPointAt ?? nowMs)) / 1000);
  return {
    x: reflect(base.x + vel.x * dt, WEAK_BOUNDS.minX, WEAK_BOUNDS.maxX),
    y: reflect(base.y + vel.y * dt, WEAK_BOUNDS.minY, WEAK_BOUNDS.maxY),
  };
}

type ShotFx = {
  x: number; y: number; at: number; weapon: string;
  tier: string; damage: number; practice: boolean;
};

export function CockpitScreen(props: {
  state: State;
  catalog: Catalog;
  nowMs: number;
  readOnly: boolean;
  onNotice: (msg: string) => void;
  onGoMain: () => void;
}) {
  const { state, catalog, nowMs, readOnly } = props;
  const ev =
    state.pendingEvent &&
    (state.pendingEvent.kind === "aliens" || state.pendingEvent.kind === "alienCreature")
      ? state.pendingEvent
      : null;
  const hasLaser = state.tech.includes("laser");
  const hasMissileSys = state.tech.includes("missileSys");
  const hasShield = state.tech.includes("shield");
  const hasArmor = state.tech.includes("armor");
  const missiles = Math.floor(state.resources.missiles ?? 0);
  const power = Math.floor(state.resources.power ?? 0);

  const [weaponId, setWeaponId] = useState<"laser" | "missile">(
    hasLaser ? "laser" : "missile",
  );
  // If the laser gets researched while sitting in the cockpit, offer it.
  const prevLaser = useRef(hasLaser);
  useEffect(() => {
    if (hasLaser && !prevLaser.current) setWeaponId("laser");
    prevLaser.current = hasLaser;
  }, [hasLaser]);

  const [cross, setCross] = useState({ x: 0.5, y: 0.5 });
  const [lastShot, setLastShot] = useState("");
  const [shotFx, setShotFx] = useState<ShotFx | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [practiceScore, setPracticeScore] = useState({ hits: 0, shots: 0 });
  const queryClient = useQueryClient();

  const weapon = catalog.weapons.find((w) => w.id === weaponId) ?? catalog.weapons[0]!;
  const weaponReady =
    weaponId === "laser" ? hasLaser && power >= weapon.ammoCost : missiles >= 1;
  const cooldownLeftMs = Math.max(0, cooldownUntil - nowMs);
  const cooling = cooldownLeftMs > 0;

  const fire = useMutation({
    mutationFn: async (pt: { x: number; y: number }) =>
      await api.fireLaser({ x: pt.x, y: pt.y, weapon: weaponId }),
    onSuccess: (r, pt) => {
      setLastShot(r.message);
      props.onNotice(r.message);
      setCooldownUntil(Date.now() + r.cooldownMs);
      setShotFx({
        x: pt.x, y: pt.y, at: Date.now(), weapon: r.weapon,
        tier: r.tier, damage: r.damage, practice: false,
      });
      queryClient.invalidateQueries({ queryKey: ["mission"] });
    },
    onError: (e) => {
      setLastShot(friendlyError(e));
      props.onNotice(friendlyError(e));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["mission"] }),
  });
  const resolve = useMutation({
    mutationFn: async (choice: "detour" | "flee" | "pay") =>
      await api.resolveEvent({ choice }),
    onSuccess: (r) => {
      setLastShot(r.message);
      props.onNotice(r.message);
      queryClient.invalidateQueries({ queryKey: ["mission"] });
    },
    onError: (e) => props.onNotice(friendlyError(e)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["mission"] }),
  });

  // Practice target: a drone weak point drifting on a Lissajous path.
  const practiceWp = useMemo(
    () => ({
      x: 0.5 + Math.sin(nowMs / 1400) * 0.28,
      y: 0.48 + Math.sin(nowMs / 950 + 1.3) * 0.22,
    }),
    [nowMs],
  );
  const wp = ev ? weakPointNow(ev, nowMs) : practiceWp;
  const enemy = ev?.enemyName ?? "練習無人機";
  const enemyHp = ev?.enemyHp ?? 100;
  const enemyMaxHp = ev?.enemyMaxHp ?? 100;
  const eventSecondsLeft = ev?.deadlineAt
    ? Math.max(0, Math.ceil((ev.deadlineAt - nowMs) / 1000))
    : null;

  const pointFromEvent = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  };

  const shoot = (pt: { x: number; y: number }) => {
    if (readOnly) {
      props.onNotice("朋友觀看模式（唯讀）：可以移動準星觀看，但不能開火或操作武器。");
      return;
    }
    if (!ev) {
      // Practice range: judged locally, never touches ammo/power/server.
      const dist = Math.hypot(pt.x - practiceWp.x, pt.y - practiceWp.y);
      const radius = weapon.radius + (weaponId === "missile" && hasMissileSys ? 0.05 : 0);
      const tier = dist <= 0.05 ? "critical" : dist <= radius ? "weak" : dist <= weapon.bodyRadius ? "graze" : "miss";
      setPracticeScore((s) => ({ hits: s.hits + (tier === "miss" ? 0 : 1), shots: s.shots + 1 }));
      setShotFx({ x: pt.x, y: pt.y, at: Date.now(), weapon: weaponId, tier, damage: 0, practice: true });
      setCooldownUntil(Date.now() + weapon.cooldownMs);
      setLastShot(
        tier === "critical"
          ? "🎯 練習正中弱點核心！（練習瞄準，不耗彈藥／電力）"
          : tier === "weak"
            ? "🎯 練習命中弱點！（練習瞄準，不耗彈藥／電力）"
            : tier === "graze"
              ? "練習擦傷目標邊緣。（練習瞄準，不耗彈藥／電力）"
              : `練習未命中（偏離 ${Math.round(dist * 100)}%）。弱點在移動，預判位置再射。（不耗彈藥）`,
      );
      return;
    }
    if (fire.isPending || cooling) return;
    if (!weaponReady) {
      props.onNotice(
        weaponId === "laser"
          ? hasLaser
            ? `電力不足，雷射發射需要 ${weapon.ammoCost} 單位電力（目前 ${power}）。`
            : "尚未研發雷射武器：請改用飛彈，或回主畫面研發雷射武器。"
          : "飛彈已用完（剩 0 枚）：請改用雷射炮，或選擇逃跑／繞行／付物資引開對方。",
      );
      return;
    }
    fire.mutate(pt);
  };

  const stars = useMemo(
    () =>
      Array.from({ length: 70 }, (_, i) => ({
        left: `${((i * 37.7) % 100).toFixed(1)}%`,
        top: `${((i * 53.3) % 100).toFixed(1)}%`,
        size: i % 9 === 0 ? 3 : 2,
        gold: i % 7 === 0,
      })),
    [],
  );
  const fxFresh = shotFx && nowMs - shotFx.at < 900;

  return (
    <section aria-label="太空艙座艙：武器瞄準" className="block-panel mt-3 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="pixel-font text-lg font-bold">🎛 太空艙座艙・武器系統</h2>
        <span className="text-sm text-[var(--dim)]">
          {ev
            ? `⚠ 攻擊事件進行中：${ev.title}`
            : "目前無攻擊事件：可查看武器與彈藥，或練習瞄準（不耗彈）"}
        </span>
        {eventSecondsLeft !== null && (
          <span className="pixel-font ml-auto font-bold text-[var(--gold)]" role="timer" aria-label="攻擊事件回應倒數">
            ⏱ {eventSecondsLeft} 秒（逾時自動繞過）
          </span>
        )}
      </div>

      {/* weapon selection: availability follows research + remaining ammo */}
      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-label="選擇武器">
        {catalog.weapons.map((w) => {
          const isLaser = w.id === "laser";
          const locked = isLaser && !hasLaser;
          const ammo = isLaser ? power : missiles;
          const empty = !locked && ammo < w.ammoCost;
          const radius = w.radius + (!isLaser && hasMissileSys ? 0.05 : 0);
          const dmgWeak = w.damageWeak + (!isLaser && hasMissileSys ? 15 : 0);
          return (
            <button
              key={w.id}
              type="button"
              aria-pressed={weaponId === w.id}
              aria-label={`選擇武器${w.name}${locked ? "（尚未研發）" : empty ? "（彈藥不足）" : ""}`}
              className={`block-btn p-2.5 text-left ${
                weaponId === w.id ? "bg-[var(--red)] text-white" : "bg-[var(--surface2)]"
              } ${locked || empty ? "opacity-60" : ""}`}
              onClick={() => setWeaponId(w.id as "laser" | "missile")}
            >
              <span className="flex flex-wrap items-baseline gap-x-2 font-bold">
                {isLaser ? "🔫" : "🚀"} {w.name}
                {locked && <span className="text-sm">🔒 尚未研發</span>}
                {!isLaser && hasMissileSys && <span className="text-sm">🎯 飛彈系統已研發</span>}
                <span className="pixel-font ml-auto text-sm">
                  {isLaser ? `電力 ${power}（每發 -${w.ammoCost}）` : `飛彈剩 ${missiles} 枚`}
                </span>
              </span>
              <span className="mt-0.5 block text-xs opacity-90">
                {locked
                  ? "研發「雷射武器」（雷射組件 2＋稀有金屬 1）後解鎖：連發低傷、耗電力不耗彈藥。"
                  : `${w.desc}弱點傷害 ${dmgWeak}、核心 ${w.damageCritical + (!isLaser && hasMissileSys ? 15 : 0)}、擦傷 ${w.damageGraze}、命中半徑 ${Math.round(radius * 100)}%。`}
                {empty && !locked && (isLaser ? "⚠ 電力不足，暫時無法發射。" : "⚠ 飛彈用完了。")}
              </span>
            </button>
          );
        })}
      </div>
      <p className="mt-1 text-xs text-[var(--dim)]">
        防禦：{hasShield ? "🛡 能量防護罩（反擊傷害 -55%）" : "無防護罩"}
        {hasArmor ? "・強化裝甲（反擊再 -40%）" : "・無強化裝甲"}
        {state.temporaryCrew.some((h) => h.heroId === "thor") ? "・雷神在船上（反擊再 -50%）" : ""}
        。研發在主畫面「船員研發」進行。
        <button type="button" className="ml-1 font-bold text-[var(--accent)] underline" onClick={props.onGoMain}>
          回主畫面研發
        </button>
      </p>

      {/* cockpit viewport */}
      <div
        data-crosshair="true"
        role="button"
        tabIndex={0}
        aria-label={
          ev
            ? `座艙瞄準畫面：移動十字準星對準${enemy}移動中的發光弱點，點擊或按 Enter 以${weapon.name}發射`
            : "座艙練習瞄準畫面：移動十字準星對準練習無人機弱點，點擊發射練習（不耗彈藥）"
        }
        className="relative mt-2 aspect-[16/10] w-full cursor-crosshair touch-none overflow-hidden rounded border-[3px] border-black bg-[#05081a]"
        onPointerMove={(e) => setCross(pointFromEvent(e))}
        onPointerDown={(e) => {
          const pt = pointFromEvent(e);
          setCross(pt);
          shoot(pt);
        }}
        onKeyDown={(e) => {
          const step = 0.04;
          if (e.key.startsWith("Arrow")) {
            e.preventDefault();
            e.stopPropagation();
            setCross((c) => ({
              x: Math.min(1, Math.max(0, c.x + (e.key === "ArrowRight" ? step : e.key === "ArrowLeft" ? -step : 0))),
              y: Math.min(1, Math.max(0, c.y + (e.key === "ArrowDown" ? step : e.key === "ArrowUp" ? -step : 0))),
            }));
          } else if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            shoot(cross);
          }
        }}
      >
        {stars.map((star, i) => (
          <span
            key={i}
            aria-hidden
            className="absolute"
            style={{
              left: star.left, top: star.top, width: star.size, height: star.size,
              background: star.gold ? "#ffe9a8" : "#aebfe8",
            }}
          />
        ))}
        {/* cockpit window frame */}
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[9%] bg-[#131c33]" />
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-[13%] bg-[#131c33]" />
        <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-[4%] bg-[#131c33]" />
        <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-[4%] bg-[#131c33]" />
        <div aria-hidden className="pointer-events-none absolute left-1/2 top-0 h-[9%] w-2 -translate-x-1/2 bg-[#0a1024]" />

        {/* enemy / practice drone */}
        <div className="absolute left-1/2 top-[42%] -translate-x-1/2 -translate-y-1/2 text-center" aria-hidden>
          <div className="text-[92px] leading-none sm:text-[128px]">
            {ev ? (ev.kind === "aliens" ? "🛸" : "👾") : "🛰️"}
          </div>
          <div className={`pixel-font mt-1 text-xs font-bold ${ev ? "text-[var(--red)]" : "text-[var(--dim)]"}`}>
            {enemy}
            {ev ? `・血量 ${Math.max(0, Math.round(enemyHp))}/${enemyMaxHp}` : "・練習目標（不耗彈）"}
          </div>
          {ev && (
            <div className="mx-auto mt-1 h-3 w-40 overflow-hidden rounded border-2 border-black bg-[var(--bg)]">
              <div
                className="h-full bg-[var(--red)] transition-all"
                style={{ width: `${Math.max(0, Math.min(100, (enemyHp / enemyMaxHp) * 100))}%` }}
              />
            </div>
          )}
        </div>

        {/* moving weak point */}
        <div
          className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
          style={{ left: `${wp.x * 100}%`, top: `${wp.y * 100}%` }}
          aria-hidden
        >
          <span className="blink block h-7 w-7 rounded-full border-[3px] border-[var(--gold)] bg-[rgba(242,201,76,0.45)]" />
          <span className="mt-0.5 block text-center text-[10px] font-bold text-[var(--gold)]">弱點</span>
        </div>

        {/* last shot tracer / impact */}
        {fxFresh && shotFx && (
          <div
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 text-center"
            style={{ left: `${shotFx.x * 100}%`, top: `${shotFx.y * 100}%` }}
            aria-hidden
          >
            <span className="block text-4xl leading-none">
              {shotFx.tier === "miss" ? "💨" : shotFx.weapon === "missile" ? "💥" : "✨"}
            </span>
            {!shotFx.practice && shotFx.damage > 0 && (
              <span className="pixel-font block text-sm font-bold text-[var(--gold)]">-{shotFx.damage}</span>
            )}
          </div>
        )}

        {/* crosshair */}
        <div
          className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
          style={{ left: `${cross.x * 100}%`, top: `${cross.y * 100}%` }}
          aria-hidden
        >
          <span className={`block h-12 w-12 rounded-full border-2 ${cooling ? "border-[var(--dim)]" : "border-[var(--red)]"}`} />
          <span className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--red)]" />
          <span className="absolute left-1/2 top-[-9px] h-3.5 w-0.5 -translate-x-1/2 bg-[var(--red)]" />
          <span className="absolute bottom-[-9px] left-1/2 h-3.5 w-0.5 -translate-x-1/2 bg-[var(--red)]" />
          <span className="absolute left-[-9px] top-1/2 h-0.5 w-3.5 -translate-y-1/2 bg-[var(--red)]" />
          <span className="absolute right-[-9px] top-1/2 h-0.5 w-3.5 -translate-y-1/2 bg-[var(--red)]" />
        </div>

        {/* dashboard strip */}
        <div className="pointer-events-none absolute inset-x-[5%] bottom-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded bg-black/65 px-2 py-1 text-[11px]">
          <span className="pixel-font font-bold text-[var(--gold)]">
            {weapon.name}
            {weaponId === "laser" ? `・電力 ${power}` : `・飛彈 ${missiles} 枚`}
          </span>
          <span>船體 {Math.round(state.hull)}%</span>
          {ev && <span>剩餘射擊窗口 {ev.shotsLeft ?? 8} 發</span>}
          {!ev && <span>練習命中 {practiceScore.hits}/{practiceScore.shots}</span>}
          <span className="ml-auto text-[var(--dim)]">
            準星 {Math.round(cross.x * 100)}%, {Math.round(cross.y * 100)}%
            {cooling ? `・冷卻 ${(cooldownLeftMs / 1000).toFixed(1)} 秒` : "・點擊發射"}
          </span>
        </div>
      </div>

      {/* cooldown bar + fire button (thumb reach on phones) */}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={readOnly || fire.isPending || cooling || (!!ev && !weaponReady)}
          aria-label={
            readOnly
              ? "觀看模式不能開火"
              : ev
                ? `以${weapon.name}對準星位置發射`
                : "練習發射（不耗彈藥）"
          }
          className="block-btn min-h-12 bg-[var(--red)] px-8 py-2.5 text-base text-white"
          onClick={() => shoot(cross)}
        >
          {readOnly
            ? "👁 觀看模式（不能開火）"
            : cooling
              ? `⏳ 冷卻 ${(cooldownLeftMs / 1000).toFixed(1)} 秒`
              : ev
                ? `🔥 發射${weapon.name}`
                : "🎯 練習發射（不耗彈）"}
        </button>
        <div
          className="h-3 min-w-24 flex-1 overflow-hidden rounded border-2 border-black bg-[var(--bg)]"
          role="progressbar"
          aria-valuenow={cooling ? Math.round((1 - cooldownLeftMs / weapon.cooldownMs) * 100) : 100}
          aria-valuemax={100}
          aria-label="武器冷卻進度"
        >
          <div
            className="h-full bg-[var(--orange)]"
            style={{
              width: `${cooling ? Math.max(0, (1 - cooldownLeftMs / weapon.cooldownMs) * 100) : 100}%`,
            }}
          />
        </div>
        <span className="text-xs text-[var(--dim)]">
          移動滑鼠／手指瞄準，點擊畫面或按發射鈕開火；鍵盤方向鍵移準星、Enter 發射。
        </span>
      </div>

      {lastShot && (
        <p className="mt-2 rounded border-2 border-[var(--gold)] bg-[var(--surface2)] px-3 py-2 text-sm font-bold" role="status">
          {lastShot}
        </p>
      )}

      {ev && (
        <div className="mt-3">
          <p className="text-sm">
            {ev.desc} 弱點會移動，命中弱點傷害最高、擦傷船身少量傷害、未命中會遭反擊
            {hasShield || hasArmor ? "（防護罩／裝甲已減少反擊傷害）" : "（研發防護罩／裝甲可減少反擊傷害）"}。
            {!hasLaser && missiles <= 0 && (
              <strong className="text-[var(--red)]">目前沒有可用武器（未研發雷射、飛彈也用完了），只能逃跑、繞行或付物資引開對方。</strong>
            )}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button" disabled={readOnly || resolve.isPending}
              className="block-btn bg-[var(--surface2)] px-4 py-2"
              onClick={() => resolve.mutate("detour")}
            >
              繞行（燃料 -30）
            </button>
            <button
              type="button" disabled={readOnly || resolve.isPending}
              className="block-btn bg-[var(--orange)] px-4 py-2 text-black"
              onClick={() => resolve.mutate("flee")}
            >
              全速逃離（燃料 -50）
            </button>
            <button
              type="button" disabled={readOnly || resolve.isPending}
              className="block-btn bg-[var(--gold)] px-4 py-2 text-black"
              onClick={() => resolve.mutate("pay")}
            >
              付物資引開（食物 30・水 30）
            </button>
          </div>
        </div>
      )}
      {!ev && state.pendingEvent && (
        <p className="mt-2 text-sm font-bold text-[var(--gold)]">
          ⚠ 目前事件「{state.pendingEvent.title}」不是攻擊事件，請回主畫面處理（逾時會自動繞過）。
        </p>
      )}
    </section>
  );
}
