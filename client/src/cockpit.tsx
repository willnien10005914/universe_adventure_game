// Cockpit screen (swipe right from the main screen), redesigned as a
// starship bridge: the upper half is a big outward window with a HUD
// (heading compass, target planet, distance, ETA, speed, fuel/power,
// deviation + treasure hints) over an animated space scene that follows
// the real mission state — the target planet grows as the ship approaches,
// nearby asteroids / meteor belts / black holes / the distant Sun appear
// when the state says so, and the crew plus any Avengers heroes currently
// aboard stand at the consoles working, with crew-OS speech bubbles.
// There is NO simulated enemy: an enemy ship and its moving weak point
// only appear during a real attack event. The lower half is one integrated
// tech control panel: mode toggle (navigation deviation / weapon aiming),
// a joystick whose job follows the mode, a big fire button, a slider to
// switch weapon type (laser / missile / ki wave) and fuel. Beam color is
// NOT player-selected: it is assigned dynamically per weapon and advances
// with weapon-related research (see BEAM_BY_WEAPON_STAGE), ending rainbow.
// Firing and steering stay server-validated (fireLaser / steerShip);
// spectator mode can look but cannot operate anything.

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { friendlyError } from "./errorText";
import { HeroIcon } from "./gamePanels";
import {
  CrewAvatar, CrewProfileCard, crewDisplayName, crewNickname, crewTagName,
  findCrewByAnyName, type CrewMember,
} from "./crewProfiles";

type Data = ApiResponse<typeof api, "getState">;
type State = Data["state"];
type Catalog = Data["catalog"];
type CrewOsEntry = Data["crewOs"][number];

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

type ShotFx = { x: number; y: number; at: number; weapon: string; tier: string; damage: number };
type BeamFx = { x: number; y: number; at: number; weapon: string; colorId: string };
type Mode = "nav" | "weapon";
type WeaponId = "laser" | "missile" | "ki";
const WEAPON_ORDER: WeaponId[] = ["laser", "missile", "ki"];
const WEAPON_ICON: Record<WeaponId, string> = { laser: "🔫", missile: "🚀", ki: "🔵" };

// Dynamic beam colors: assigned per selected weapon, recolored as new
// weapon-related research lands — no color picker. Each weapon keeps its
// own hue path so switching weapons visibly changes the beam, and every
// path ends at rainbow at the highest research stage.
//   laser:   blue -> purple -> gold -> rainbow
//   missile: red (tail flame) -> gold -> purple -> rainbow
//   ki wave: gold -> red -> blue -> rainbow
const BEAM_BY_WEAPON_STAGE: Record<WeaponId, string[]> = {
  laser: ["blue", "purple", "gold", "rainbow"],
  missile: ["red", "gold", "purple", "rainbow"],
  ki: ["gold", "red", "blue", "rainbow"],
};
const BEAM_ADJECTIVE: Record<string, string> = {
  blue: "藍色", red: "紅色", gold: "金色",
  purple: "紫色", green: "綠色", rainbow: "七彩",
};
const BEAM_NOUN: Record<WeaponId, string> = {
  laser: "雷射光束", missile: "飛彈尾焰", ki: "氣功波",
};
const BEAM_STAGE_LABEL = ["初階", "進階", "高階", "最高階"];

/** Weapon research stage 0-3 from the researched tech list. */
function weaponResearchStage(tech: string[]): { stage: number; nextHint: string } {
  const has = (id: string) => tech.includes(id);
  if (has("warpEngine") || has("antimatterEngine")) {
    return { stage: 3, nextHint: "已達最高階，七彩光束" };
  }
  const weaponTechs = ["laser", "missileSys", "shield", "armor", "solarArray"]
    .filter(has).length;
  if (has("fusionEngine") || weaponTechs >= 4) {
    return { stage: 2, nextHint: "研發反物質／曲速引擎後變七彩" };
  }
  if (has("missileSys") || has("shield") || has("solarArray")) {
    return { stage: 1, nextHint: "再研發武器／防禦科技或核融合引擎後換色" };
  }
  return { stage: 0, nextHint: "研發飛彈發射系統／防護罩／太陽能陣列後換色" };
}

/** Synthesized charge -> beam -> explosion sound (no audio files). */
function playBeamSound(weapon: string, muted: boolean) {
  if (muted) return;
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const t0 = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.16, t0 + 0.3);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.05);
    gain.connect(ctx.destination);
    const charge = ctx.createOscillator();
    charge.type = "sawtooth";
    charge.frequency.setValueAtTime(90, t0);
    charge.frequency.exponentialRampToValueAtTime(weapon === "ki" ? 880 : 620, t0 + 0.32);
    charge.frequency.exponentialRampToValueAtTime(70, t0 + 0.85);
    charge.connect(gain);
    charge.start(t0);
    charge.stop(t0 + 1.05);
    const boom = ctx.createOscillator();
    boom.type = "sine";
    boom.frequency.setValueAtTime(160, t0 + 0.62);
    boom.frequency.exponentialRampToValueAtTime(38, t0 + 1.0);
    const boomGain = ctx.createGain();
    boomGain.gain.setValueAtTime(0.0001, t0 + 0.62);
    boomGain.gain.exponentialRampToValueAtTime(0.28, t0 + 0.7);
    boomGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.05);
    boom.connect(boomGain);
    boomGain.connect(ctx.destination);
    boom.start(t0 + 0.62);
    boom.stop(t0 + 1.1);
    window.setTimeout(() => void ctx.close().catch(() => undefined), 1300);
  } catch {
    /* audio unavailable: visual FX still plays */
  }
}

function fmtKm(km: number): string {
  if (!Number.isFinite(km)) return "—";
  if (km >= 9.46e12) return `${(km / 9.46e12).toFixed(2)} 光年`;
  if (km >= 1e8) return `${(km / 1e8).toFixed(2)} 億 km`;
  if (km >= 1e4) return `${(km / 1e4).toFixed(1)} 萬 km`;
  return `${Math.round(km).toLocaleString()} km`;
}
function fmtDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "即將抵達";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d >= 365) return `約 ${(d / 365).toFixed(1)} 年`;
  if (d > 0) return `${d} 天 ${h} 小時`;
  if (h > 0) return `${h} 小時 ${m} 分`;
  return `${Math.max(1, m)} 分`;
}
function fmtTaipei(ms: number): string {
  try {
    return new Intl.DateTimeFormat("zh-TW", {
      timeZone: "Asia/Taipei", month: "numeric", day: "numeric",
      hour: "2-digit", minute: "2-digit", hour12: false,
    }).format(new Date(ms));
  } catch {
    return "";
  }
}
const COMPASS = ["北", "東北", "東", "東南", "南", "西南", "西", "西北"];
function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

const ROLE_COLORS: Record<string, string> = {
  指揮官: "#f2c94c", 駕駛員: "#4da3ff", 工程師: "#ff8a3c", 醫生: "#7ee8a2",
  科學家: "#c86be8", 植物學家: "#5fc94e", 通訊官: "#8fd8e8", 礦工: "#e0a24d",
};
const CREW_TASKS = [
  "監看航向", "調整控制台", "檢查燃料管線", "記錄航行日誌",
  "校準感測器", "望著窗外星空", "和隊友討論航線", "維護武器系統",
];

/** Small pixel star-crew figure at a console: avatar head + outfit body,
 *  arms working. */
function CrewFigure({ crew, working }: { crew: CrewMember; working: boolean }) {
  const color = crew.avatar?.outfit ?? "#3f7fbf";
  const skin = crew.avatar?.skin ?? "#f0c297";
  return (
    <span className="relative block" aria-hidden>
      <CrewAvatar crew={crew} size={34} />
      <svg width="34" height="24" viewBox="0 0 34 24" shapeRendering="crispEdges" className="pixelated -mt-1 block" aria-hidden>
        <rect x="8" y="0" width="18" height="13" fill={color} />
        <rect x="14" y="3" width="6" height="4" fill={crew.avatar?.accent ?? "#e8eefc"} opacity="0.9" />
        <g className={working ? "console-arm" : undefined} style={{ transformOrigin: "8px 2px" }}>
          <rect x="2" y="1" width="6" height="11" fill={color} />
          <rect x="2" y="11" width="6" height="4" fill={skin} />
        </g>
        <g className={working ? "console-arm console-arm-alt" : undefined} style={{ transformOrigin: "26px 2px" }}>
          <rect x="26" y="1" width="6" height="11" fill={color} />
          <rect x="26" y="11" width="6" height="4" fill={skin} />
        </g>
        <rect x="9" y="13" width="7" height="9" fill="#232c4d" />
        <rect x="18" y="13" width="7" height="9" fill="#232c4d" />
        <rect x="8" y="21" width="9" height="3" fill="#15151d" />
        <rect x="17" y="21" width="9" height="3" fill="#15151d" />
      </svg>
    </span>
  );
}

export function CockpitScreen(props: {
  state: State;
  catalog: Catalog;
  nowMs: number;
  readOnly: boolean;
  onNotice: (msg: string) => void;
  onGoMain: () => void;
  traveledKm?: number;
  etaRealMs?: number;
  remainingGameSec?: number;
  effectiveSpeedKmS?: number;
  fuelInfo?: Data["fuelInfo"];
  crewOs?: CrewOsEntry[];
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
  const engine = catalog.engines.find((e) => e.id === state.engineId);
  const queryClient = useQueryClient();

  const [mode, setMode] = useState<Mode>("nav");
  const [weaponId, setWeaponId] = useState<WeaponId>(hasLaser ? "laser" : "missile");
  const prevLaser = useRef(hasLaser);
  useEffect(() => {
    if (hasLaser && !prevLaser.current) setWeaponId("laser");
    prevLaser.current = hasLaser;
  }, [hasLaser]);
  // A real attack switches the panel to weapon mode once per event.
  const evId = ev?.id ?? null;
  const autoModeRef = useRef<string | null>(null);
  useEffect(() => {
    if (evId && autoModeRef.current !== evId) {
      autoModeRef.current = evId;
      setMode("weapon");
    }
  }, [evId]);

  const [cross, setCross] = useState({ x: 0.5, y: 0.42 });
  const [lastShot, setLastShot] = useState("");
  const [shotFx, setShotFx] = useState<ShotFx | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [selectedPerson, setSelectedPerson] = useState<string | null>(null);

  const weapon = catalog.weapons.find((w) => w.id === weaponId) ?? catalog.weapons[0]!;
  const weaponLocked = weaponId !== "missile" && !hasLaser;
  const weaponReady =
    weaponId === "missile" ? missiles >= 1 : hasLaser && power >= weapon.ammoCost;
  // Beam color follows the selected weapon + research stage; the legacy
  // saved state.beamColor is ignored (kept only for save compatibility).
  const beamStage = weaponResearchStage(state.tech);
  const beamColorIdFor = (id: WeaponId) =>
    BEAM_BY_WEAPON_STAGE[id][beamStage.stage] ?? "blue";
  const beamColor =
    catalog.beamColors.find((c) => c.id === beamColorIdFor(weaponId)) ??
    catalog.beamColors[0]!;
  const beamColorName = `${BEAM_ADJECTIVE[beamColor.id] ?? ""}${BEAM_NOUN[weaponId]}`;
  const [beamFx, setBeamFx] = useState<BeamFx | null>(null);
  const [muted, setMuted] = useState(() => {
    try { return localStorage.getItem("cockpit-muted") === "1"; } catch { return false; }
  });
  const [shakeFx, setShakeFx] = useState(() => {
    try {
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
      return localStorage.getItem("cockpit-shake") !== "0";
    } catch { return true; }
  });
  const startBeamFx = (pt: { x: number; y: number }) => {
    setBeamFx({ x: pt.x, y: pt.y, at: Date.now(), weapon: weaponId, colorId: beamColor.id });
    playBeamSound(weaponId, muted);
    window.setTimeout(() => setBeamFx((fx) => (fx && Date.now() - fx.at >= 1050 ? null : fx)), 1150);
  };
  const cooldownLeftMs = Math.max(0, cooldownUntil - nowMs);
  const cooling = cooldownLeftMs > 0;

  const fire = useMutation({
    mutationFn: async (pt: { x: number; y: number }) =>
      await api.fireLaser({ x: pt.x, y: pt.y, weapon: weaponId }),
    onSuccess: (r, pt) => {
      setLastShot(r.message);
      props.onNotice(r.message);
      setCooldownUntil(Date.now() + r.cooldownMs);
      setShotFx({ x: pt.x, y: pt.y, at: Date.now(), weapon: r.weapon, tier: r.tier, damage: r.damage });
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
  const steer = useMutation({
    mutationFn: async (delta: number) => {
      const treasure = (state.treasures ?? []).find((x) => x.status === "available");
      return await api.steerShip({ delta, targetTreasureId: treasure?.id });
    },
    onSuccess: (r) => {
      setLastShot(r.message);
      props.onNotice(r.message);
      queryClient.invalidateQueries({ queryKey: ["mission"] });
    },
    onError: (e) => props.onNotice(friendlyError(e)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["mission"] }),
  });
  // ---- navigation facts for the HUD + window scene ----
  const destOf = (id: string) =>
    catalog.destinations.find((d) => d.id === id) ?? catalog.destinations[0]!;
  const leg = state.leg;
  const target = leg ? destOf(leg.toId) : destOf(state.currentId);
  const traveledKm = leg ? Math.min(leg.distanceKm, props.traveledKm ?? leg.traveledKm) : 0;
  const frac = leg ? Math.min(1, traveledKm / Math.max(1, leg.distanceKm)) : 1;
  const remainingKm = leg ? Math.max(0, leg.distanceKm - traveledKm) : 0;
  const speedKmS = props.effectiveSpeedKmS ?? engine?.speedKmS ?? 0;
  const remainingGameSec =
    props.remainingGameSec ?? (leg && speedKmS > 0 ? remainingKm / speedKmS : 0);
  const etaRealMs =
    props.etaRealMs ?? (leg ? nowMs + (remainingGameSec / Math.max(1, state.speed)) * 1000 : nowMs);
  const lateral = state.shipLateral ?? 0;
  const headingDeg = leg
    ? (hashStr(`${leg.fromId}->${leg.toId}`) % 360 + lateral * 22 + 360) % 360
    : (hashStr(state.currentId) % 360);
  const compass = COMPASS[Math.round(headingDeg / 45) % 8] ?? "北";
  const availableTreasure = (state.treasures ?? []).find((x) => x.status === "available") ?? null;
  const fuelUnits = props.fuelInfo ? Math.floor(props.fuelInfo.availableUnits) : null;

  // Target body look: real planet data when known, else destination data.
  const planetInfo = catalog.planets.find((p) => p.id === target.id);
  const exploredTarget = state.exploredBodies.find((b) => b.id === target.id);
  const bodyColor = exploredTarget?.color ?? planetInfo?.color ?? target.color;
  const bodyAccent = exploredTarget?.accent ?? planetInfo?.accent ?? target.color;
  const bodyRing = exploredTarget?.ring ?? planetInfo?.ring ?? target.ring;
  const hasRing = /光環|吸積盤|明顯|淡環/.test(bodyRing) && !/無環|極淡/.test(bodyRing);
  const isBlackHoleTarget = target.id === "galactic";
  const isBeltTarget = target.id === "belt" || target.id === "kuiper" || target.id === "oort";
  // Planet apparent size grows as we approach; docked = big in the window.
  const diameterFactor = Math.min(1.6, Math.max(0.55, Math.log10(Math.max(1000, target.diameterKm)) / 4.2));
  const planetSizePct = state.phase === "prelaunch"
    ? 46
    : leg
      ? Math.min(62, (13 + Math.pow(frac, 1.5) * 46) * diameterFactor)
      : 52 * diameterFactor;
  // Distant Sun: shrinks as the ship gets farther from Earth/Sun.
  const distFromSunKm = leg
    ? destOf(leg.fromId).distFromEarthKm +
      (target.distFromEarthKm - destOf(leg.fromId).distFromEarthKm) * frac
    : target.distFromEarthKm;
  const sunSize = Math.max(10, Math.min(54, 46 / (1 + Math.log10(1 + distFromSunKm / 1.5e8))));
  const sunLeft = 8 + (hashStr(leg ? leg.toId : state.currentId) % 18);

  // Scene extras from real state only.
  const pending = state.pendingEvent;
  const showBlackHole = pending?.kind === "blackhole" || isBlackHoleTarget;
  const nearbyRocks = (state.nearbyCandidates ?? []).slice(0, 3);
  const offeredTasks = state.explorationTasks.filter((t) => t.status === "offered").slice(0, 2);
  const showBelt =
    isBeltTarget || pending?.kind === "asteroid" || nearbyRocks.length >= 2;
  const beltRocks = useMemo(
    () =>
      Array.from({ length: 26 }, (_, i) => ({
        left: (i * 41.3 + 7) % 104,
        top: 30 + ((i * 29.7) % 34),
        size: 5 + ((i * 13) % 15),
        delay: (i % 7) * 1.3,
        dur: 16 + (i % 5) * 4,
      })),
    [],
  );
  const stars = useMemo(
    () =>
      Array.from({ length: 90 }, (_, i) => ({
        left: (i * 37.7) % 100,
        top: (i * 53.3) % 100,
        size: i % 9 === 0 ? 3 : 2,
        gold: i % 7 === 0,
        layer: i % 3,
      })),
    [],
  );

  // ---- people on the bridge: alive crew + heroes currently aboard ----
  type Person = {
    key: string; name: string; shortName: string; starName?: string;
    role: string; detail: string;
    hero?: Catalog["heroes"][number]; crew?: CrewMember; color: string; task: string;
  };
  const people: Person[] = useMemo(() => {
    const list: Person[] = state.crew
      .filter((c) => c.alive !== false)
      .map((c, i) => ({
        key: `crew-${c.starId ?? c.name}`,
        // Nickname primary (log-consistent); tag adds the star short
        // name beside it, the profile card shows the full star name.
        name: crewNickname(c),
        shortName: crewTagName(c),
        starName: c.starName,
        role: c.role,
        crew: c,
        color: c.avatar?.outfit ?? ROLE_COLORS[c.role] ?? "#8fd8e8",
        task: CREW_TASKS[(Math.floor(nowMs / 900000) + i * 3) % CREW_TASKS.length] ?? "監看航向",
        detail: `${c.age ?? ""} 歲・健康 ${Math.round(c.health)}・心情 ${Math.round(c.morale)}`,
      }));
    state.temporaryCrew.forEach((h, i) => {
      const hero = catalog.heroes.find((x) => x.id === h.heroId);
      if (!hero) return;
      const remainDays = Math.max(0, (h.expiresAtCrewSec - state.crewGameSec) / 86400);
      list.push({
        key: `hero-${h.heroId}`,
        name: hero.name,
        shortName: hero.name,
        role: `${hero.title}・臨時船員`,
        color: hero.color,
        hero,
        task: ["協助導航", "在窗前警戒", "檢查武器系統", "和船員聊天"][
          (Math.floor(nowMs / 900000) + i) % 4
        ] ?? "協助導航",
        detail: `${hero.ability}・剩餘停留約 ${remainDays.toFixed(1)} 遊戲日`,
      });
    });
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.crew, state.temporaryCrew, state.crewGameSec, catalog, Math.floor(nowMs / 900000)]);
  const selected = people.find((p) => p.key === selectedPerson) ?? null;
  // One rotating OS bubble above whoever said it (recent entries only).
  const osEntries = (props.crewOs ?? []).slice(0, 6);
  const osShown = osEntries.length
    ? osEntries[Math.floor(nowMs / 9000) % osEntries.length]
    : undefined;

  const wp = ev ? weakPointNow(ev, nowMs) : null;
  const eventSecondsLeft = ev?.deadlineAt
    ? Math.max(0, Math.ceil((ev.deadlineAt - nowMs) / 1000))
    : null;
  const fxFresh = shotFx && nowMs - shotFx.at < 900;

  const pointFromEvent = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  };

  const shoot = (pt: { x: number; y: number }) => {
    if (readOnly) {
      props.onNotice("朋友觀看模式（唯讀）：可以看窗外與座艙，但不能開火或操作。");
      return;
    }
    if (!ev) {
      props.onNotice("目前沒有攻擊目標，武器保持待命（不做模擬攻擊）。有真實攻擊事件時敵艦才會出現在窗外。");
      return;
    }
    if (fire.isPending || cooling) return;
    if (!weaponReady) {
      props.onNotice(
        weaponId !== "missile"
          ? hasLaser
            ? `電力不足，${weapon.name}發射需要 ${weapon.ammoCost} 單位電力（目前 ${power}）。`
            : `尚未研發雷射武器，無法使用${weapon.name}：請用滑桿改選飛彈，或回主畫面研發雷射武器。`
          : "飛彈已用完（剩 0 枚）：請用滑桿改選雷射炮／氣功波，或選擇逃跑／繞行／付物資引開對方。",
      );
      return;
    }
    startBeamFx(pt);
    fire.mutate(pt);
  };

  // ---- joystick: nav mode steers on release; weapon mode moves crosshair ----
  const [joy, setJoy] = useState({ x: 0, y: 0 });
  const joyRef = useRef<HTMLDivElement>(null);
  const joyDrag = useRef(false);
  const joyFromEvent = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const dx = (e.clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
    const dy = (e.clientY - (rect.top + rect.height / 2)) / (rect.height / 2);
    const len = Math.hypot(dx, dy);
    const scale = len > 1 ? 1 / len : 1;
    return { x: dx * scale, y: dy * scale };
  };
  const joyMove = (v: { x: number; y: number }) => {
    setJoy(v);
    if (mode === "weapon") {
      setCross((c) => ({
        x: Math.min(1, Math.max(0, c.x + v.x * 0.035)),
        y: Math.min(1, Math.max(0, c.y + v.y * 0.035)),
      }));
    }
  };
  const joyRelease = () => {
    if (mode === "nav" && Math.abs(joy.x) >= 0.15) {
      steer.mutate(Number(joy.x.toFixed(2)));
    } else if (mode === "nav" && joyDrag.current && Math.abs(joy.x) > 0.03) {
      props.onNotice("搖桿推太小了：往左或往右推多一點再放開偏航。");
    }
    setJoy({ x: 0, y: 0 });
    joyDrag.current = false;
  };

  const hudBox =
    "pointer-events-none rounded border border-[rgba(143,216,232,0.55)] bg-[rgba(4,10,28,0.62)] px-2 py-1 text-[11px] leading-snug text-[#cfe8ff] backdrop-blur-[1px]";

  return (
    <section aria-label="太空艙座艙" className="block-panel mt-3 p-2.5 sm:p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="pixel-font text-lg font-bold">🎛 {state.shipName}・座艙</h2>
        <span className="text-sm text-[var(--dim)]">
          {ev
            ? `⚠ 攻擊事件：${ev.title}`
            : leg
              ? `航向${target.name}・船員${state.temporaryCrew.length ? "與英雄" : ""}在座艙值勤中`
              : state.phase === "prelaunch"
                ? "台北發射場待命，窗外是地球"
                : `停靠${target.name}，窗外近距離看著它`}
        </span>
        {eventSecondsLeft !== null && (
          <span className="pixel-font ml-auto font-bold text-[var(--gold)]" role="timer" aria-label="攻擊事件回應倒數">
            ⏱ {eventSecondsLeft} 秒（逾時自動繞過）
          </span>
        )}
      </div>

      {/* ============ upper: outward window + HUD + bridge crew ============ */}
      <div
        data-crosshair="true"
        role={mode === "weapon" && ev ? "button" : undefined}
        tabIndex={mode === "weapon" && ev ? 0 : -1}
        aria-label={
          ev
            ? `座艙窗外：${ev.enemyName ?? "敵艦"}攻擊中，移動十字準星對準移動中的發光弱點，點擊或按 Enter 以${weapon.name}發射`
            : `座艙窗外場景：${leg ? `航向${target.name}，距離${fmtKm(remainingKm)}` : target.name}，HUD 顯示方位、距離與 ETA`
        }
        className={`relative mt-2 aspect-[4/3] w-full overflow-hidden rounded-lg border-[3px] border-black bg-[#04061a] sm:aspect-[16/9] ${mode === "weapon" && ev ? "cursor-crosshair touch-none" : ""} ${beamFx && shakeFx ? "cockpit-shake" : ""}`}
        onPointerMove={(e) => {
          if (mode === "weapon" && ev) setCross(pointFromEvent(e));
        }}
        onPointerDown={(e) => {
          if (mode === "weapon" && ev) {
            const pt = pointFromEvent(e);
            setCross(pt);
            shoot(pt);
          }
        }}
        onKeyDown={(e) => {
          if (mode !== "weapon" || !ev) return;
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
        {/* flowing starfield (two drift speeds, reduced-motion safe) */}
        {[0, 1].map((layer) => (
          <div key={layer} aria-hidden className={`absolute inset-y-0 left-0 w-[200%] ${layer === 0 ? "star-drift-slow" : "star-drift-fast"}`}>
            {stars.filter((s) => s.layer !== layer).map((star, i) => (
              <span
                key={i}
                className="absolute"
                style={{
                  left: `${star.left / 2}%`, top: `${star.top}%`,
                  width: star.size, height: star.size,
                  background: star.gold ? "#ffe9a8" : "#aebfe8",
                  opacity: layer === 0 ? 0.65 : 1,
                }}
              />
            ))}
            {stars.filter((s) => s.layer !== layer).map((star, i) => (
              <span
                key={`b${i}`}
                className="absolute"
                style={{
                  left: `${50 + star.left / 2}%`, top: `${star.top}%`,
                  width: star.size, height: star.size,
                  background: star.gold ? "#ffe9a8" : "#aebfe8",
                  opacity: layer === 0 ? 0.65 : 1,
                }}
              />
            ))}
          </div>
        ))}

        {/* distant Sun */}
        {!isBlackHoleTarget && (
          <div aria-hidden className="absolute" style={{ left: `${sunLeft}%`, top: "12%" }}>
            <div
              className="rounded-full"
              style={{
                width: sunSize, height: sunSize,
                background: "radial-gradient(circle, #fff7d6 0%, #ffd23c 45%, #ff8a3c 75%, transparent 78%)",
                boxShadow: `0 0 ${sunSize}px ${Math.round(sunSize / 2)}px rgba(255,180,60,0.55)`,
              }}
            />
            <span className="mt-0.5 block text-center text-[10px] font-bold text-[#ffe9a8]">☀ 太陽</span>
          </div>
        )}

        {/* target planet / belt / black hole, growing on approach */}
        {showBlackHole ? (
          <div aria-hidden className="absolute left-1/2 top-[40%] -translate-x-1/2 -translate-y-1/2 text-center">
            <div className="relative mx-auto" style={{ width: `${planetSizePct * 3.4}px`, maxWidth: "62vw", aspectRatio: "1" }}>
              <div className="accretion-spin absolute inset-0 rounded-full" style={{
                background: "conic-gradient(from 0deg, transparent 0deg, rgba(255,138,60,0.85) 60deg, rgba(255,210,60,0.95) 130deg, transparent 200deg, rgba(255,82,82,0.7) 270deg, transparent 340deg)",
                maskImage: "radial-gradient(circle, transparent 34%, black 46%, black 62%, transparent 74%)",
                WebkitMaskImage: "radial-gradient(circle, transparent 34%, black 46%, black 62%, transparent 74%)",
              }} />
              <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-black" style={{
                width: "46%", height: "46%",
                boxShadow: "0 0 34px 10px rgba(255,160,60,0.75), inset 0 0 18px rgba(255,210,60,0.5)",
              }} />
            </div>
            <span className="pixel-font text-xs font-bold text-[var(--orange)]">
              🕳 {pending?.kind === "blackhole" ? "黑洞經過中・吸積盤" : target.name}
            </span>
          </div>
        ) : isBeltTarget && leg ? (
          <div aria-hidden className="absolute left-1/2 top-[38%] -translate-x-1/2 text-center">
            <span className="text-5xl">🪨</span>
            <span className="pixel-font block text-xs font-bold text-[var(--gold)]">{target.name}・隕石帶前方</span>
          </div>
        ) : (
          <div aria-hidden className="absolute left-1/2 top-[40%] -translate-x-1/2 -translate-y-1/2 text-center">
            <div className="relative mx-auto" style={{ width: `min(${planetSizePct * 4.6}px, 58vw)`, aspectRatio: "1" }}>
              {hasRing && (
                <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-[50%] border-[6px]" style={{
                  width: "168%", height: "42%",
                  borderColor: `${bodyAccent}cc`,
                  transform: "translate(-50%,-50%) rotate(-14deg)",
                }} />
              )}
              <div className="absolute inset-0 overflow-hidden rounded-full" style={{
                background: `radial-gradient(circle at 32% 30%, ${bodyAccent} 0%, ${bodyColor} 52%, rgba(0,0,0,0.55) 100%)`,
                boxShadow: `0 0 42px 6px ${bodyColor}66`,
              }}>
                {/* blocky surface hints + bands for gas giants */}
                <div className="absolute inset-x-0 top-[30%] h-[10%] opacity-50" style={{ background: bodyAccent }} />
                <div className="absolute inset-x-0 top-[55%] h-[8%] opacity-40" style={{ background: bodyAccent }} />
                <div className="absolute left-[18%] top-[18%] h-[16%] w-[22%] rounded-full opacity-60" style={{ background: bodyAccent }} />
                <div className="absolute bottom-[14%] right-[16%] h-[13%] w-[18%] rounded-full opacity-50" style={{ background: bodyAccent }} />
                {target.id === "jupiter" && (
                  <div className="absolute bottom-[26%] right-[22%] h-[14%] w-[20%] rounded-full bg-[#c0392b] opacity-90" />
                )}
                {(target.id === "mars" || target.id === "earth") && (
                  <div className="absolute inset-x-[30%] top-0 h-[9%] rounded-b-full bg-white opacity-85" />
                )}
              </div>
            </div>
            <span className="pixel-font mt-1 block text-xs font-bold text-[#cfe8ff]">
              {leg ? `目標・${target.name}` : target.name}
              {leg && frac > 0.75 ? "・接近中" : ""}
            </span>
          </div>
        )}

        {/* meteor / asteroid belt drifting past */}
        {showBelt && !showBlackHole && (
          <div aria-hidden className="absolute inset-0">
            {beltRocks.map((r, i) => (
              <span
                key={i}
                className="asteroid-drift absolute rounded-[38%] bg-[#8a7a63]"
                style={{
                  left: `${r.left}%`, top: `${r.top}%`,
                  width: r.size, height: Math.round(r.size * 0.8),
                  boxShadow: "inset -3px -2px 0 rgba(0,0,0,0.45)",
                  animationDuration: `${r.dur}s`,
                  animationDelay: `-${r.delay}s`,
                }}
              />
            ))}
            <span className="absolute right-2 top-[24%] rounded bg-black/55 px-1.5 py-0.5 text-[10px] font-bold text-[var(--gold)]">
              ☄ 隕石帶／小行星群
            </span>
          </div>
        )}

        {/* nearby candidate asteroids from the AI scan */}
        {nearbyRocks.map((c, i) => (
          <div
            key={c.id}
            aria-hidden
            className="absolute text-center"
            style={{ left: `${12 + i * 30}%`, top: `${47 + (i % 2) * 8}%` }}
          >
            <span className="bob inline-block text-2xl" style={{ animationDelay: `${i * 0.4}s` }}>🪨</span>
            <span className="block max-w-24 truncate rounded bg-black/55 px-1 text-[10px] font-bold text-[#cfe8ff]">
              {c.sourceName}・{c.bearing}
            </span>
          </div>
        ))}
        {offeredTasks.map((t, i) => (
          <div key={t.id} aria-hidden className="absolute text-center" style={{ right: `${10 + i * 24}%`, top: "45%" }}>
            <span className="bob inline-block text-2xl" style={{ animationDelay: `${i * 0.5}s` }}>
              {t.sourceKind === "planet" ? "🪐" : "☄️"}
            </span>
            <span className="block max-w-24 truncate rounded bg-black/55 px-1 text-[10px] font-bold text-[var(--gold)]">
              可探險・{t.sourceName}
            </span>
          </div>
        ))}

        {/* treasure direction marker */}
        {availableTreasure && leg && (
          <div
            aria-hidden
            className="absolute top-[30%] -translate-x-1/2 text-center"
            style={{ left: `${50 + availableTreasure.lateral * 38}%` }}
          >
            <span className="blink block text-2xl">{availableTreasure.icon}</span>
            <span className="block whitespace-nowrap rounded bg-black/55 px-1 text-[10px] font-bold text-[var(--gold)]">
              {availableTreasure.name} {availableTreasure.lateral < lateral - 0.05 ? "◀" : availableTreasure.lateral > lateral + 0.05 ? "▶" : "◎ 已對準"}
            </span>
          </div>
        )}

        {/* real enemy only during a real attack event */}
        {ev && wp && (
          <>
            <div className="absolute left-1/2 top-[40%] -translate-x-1/2 -translate-y-1/2 text-center" aria-hidden>
              <div className="text-[84px] leading-none sm:text-[116px]">
                {ev.kind === "aliens" ? "🛸" : "👾"}
              </div>
              <div className="pixel-font mt-1 text-xs font-bold text-[var(--red)]">
                {ev.enemyName ?? "敵艦"}・血量 {Math.max(0, Math.round(ev.enemyHp ?? 100))}/{ev.enemyMaxHp ?? 100}
              </div>
              <div className="mx-auto mt-1 h-3 w-40 overflow-hidden rounded border-2 border-black bg-[var(--bg)]">
                <div className="h-full bg-[var(--red)] transition-all" style={{
                  width: `${Math.max(0, Math.min(100, ((ev.enemyHp ?? 100) / (ev.enemyMaxHp ?? 100)) * 100))}%`,
                }} />
              </div>
            </div>
            <div className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${wp.x * 100}%`, top: `${wp.y * 100}%` }} aria-hidden>
              <span className="blink block h-7 w-7 rounded-full border-[3px] border-[var(--gold)] bg-[rgba(242,201,76,0.45)]" />
              <span className="mt-0.5 block text-center text-[10px] font-bold text-[var(--gold)]">弱點</span>
            </div>
          </>
        )}

        {/* last shot impact */}
        {fxFresh && shotFx && (
          <div className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 text-center" style={{ left: `${shotFx.x * 100}%`, top: `${shotFx.y * 100}%` }} aria-hidden>
            <span className="block text-4xl leading-none">{shotFx.tier === "miss" ? "💨" : shotFx.weapon === "missile" ? "💥" : "✨"}</span>
            {shotFx.damage > 0 && <span className="pixel-font block text-sm font-bold text-[var(--gold)]">-{shotFx.damage}</span>}
          </div>
        )}

        {/* crosshair: weapon mode only */}
        {mode === "weapon" && (
          <div className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${cross.x * 100}%`, top: `${cross.y * 100}%` }} aria-hidden>
            <span className={`block h-12 w-12 rounded-full border-2 ${cooling ? "border-[var(--dim)]" : "border-[var(--red)]"}`} />
            <span className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--red)]" />
            <span className="absolute left-1/2 top-[-9px] h-3.5 w-0.5 -translate-x-1/2 bg-[var(--red)]" />
            <span className="absolute bottom-[-9px] left-1/2 h-3.5 w-0.5 -translate-x-1/2 bg-[var(--red)]" />
            <span className="absolute left-[-9px] top-1/2 h-0.5 w-3.5 -translate-y-1/2 bg-[var(--red)]" />
            <span className="absolute right-[-9px] top-1/2 h-0.5 w-3.5 -translate-y-1/2 bg-[var(--red)]" />
          </div>
        )}

        {/* weapon FX: charge orb -> thick beam -> explosion */}
        {beamFx && (() => {
          const color = catalog.beamColors.find((c) => c.id === beamFx.colorId) ?? beamColor;
          const thick = beamFx.weapon === "ki" ? 34 : beamFx.weapon === "missile" ? 13 : 16;
          const origin = { x: 50, y: 96 };
          const targetPt = { x: beamFx.x * 100, y: beamFx.y * 100 };
          const angle = Math.atan2(targetPt.y - origin.y, targetPt.x - origin.x) * (180 / Math.PI);
          const len = Math.hypot(targetPt.x - origin.x, targetPt.y - origin.y);
          return (
            <div key={beamFx.at} className="pointer-events-none absolute inset-0" aria-hidden>
              {shakeFx && <div className="flash-fade absolute inset-0" style={{ background: color.core }} />}
              <div className={`beam-charge absolute rounded-full ${color.id === "rainbow" ? "rainbow-hue" : ""}`} style={{
                left: `${origin.x}%`, top: `${origin.y}%`,
                width: beamFx.weapon === "ki" ? 92 : 56, height: beamFx.weapon === "ki" ? 92 : 56,
                background: `radial-gradient(circle, #ffffff 0%, ${color.core} 32%, ${color.mid} 62%, transparent 72%)`,
                boxShadow: `0 0 44px 14px ${color.mid}`,
              }} />
              <div className={`beam-fire absolute origin-left rounded-full ${color.id === "rainbow" ? "rainbow-hue" : ""}`} style={{
                left: `${origin.x}%`, top: `${origin.y}%`,
                width: `${len}%`, height: thick,
                transform: `translateY(-50%) rotate(${angle}deg)`,
                background: beamFx.weapon === "missile"
                  ? `linear-gradient(90deg, transparent, ${color.edge} 45%, ${color.mid} 82%, #ffffff)`
                  : `linear-gradient(180deg, transparent, ${color.edge} 18%, ${color.mid} 38%, #ffffff 50%, ${color.core} 62%, ${color.edge} 84%, transparent)`,
                boxShadow: `0 0 ${thick}px ${Math.round(thick / 2)}px ${color.mid}`,
              }} />
              {beamFx.weapon === "missile" && (
                <div className="beam-fire absolute text-3xl" style={{ left: `${targetPt.x}%`, top: `${targetPt.y}%`, transform: "translate(-50%, -50%)" }}>🚀</div>
              )}
              <div className="explosion-pop absolute rounded-full" style={{
                left: `${targetPt.x}%`, top: `${targetPt.y}%`, width: 90, height: 90,
                background: `radial-gradient(circle, #ffffff 0%, ${color.core} 30%, ${color.mid} 58%, transparent 72%)`,
                boxShadow: `0 0 52px 18px ${color.mid}`,
              }} />
              {Array.from({ length: 14 }, (_, i) => (
                <span key={i} className="particle-fly absolute block rounded-full" style={{
                  left: `${targetPt.x}%`, top: `${targetPt.y}%`,
                  width: i % 3 === 0 ? 9 : 6, height: i % 3 === 0 ? 9 : 6,
                  background: i % 2 === 0 ? color.core : color.mid,
                  boxShadow: `0 0 10px 3px ${color.mid}`,
                  ["--p-angle" as string]: `${i * 26}deg`,
                  ["--p-dist" as string]: `${58 + (i % 5) * 18}px`,
                } as React.CSSProperties} />
              ))}
            </div>
          );
        })()}

        {/* window frame */}
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[5%] bg-[#101a33]" />
        <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-[3%] bg-[#101a33]" />
        <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-[3%] bg-[#101a33]" />
        <div aria-hidden className="pointer-events-none absolute left-1/2 top-0 h-[5%] w-2 -translate-x-1/2 bg-[#0a1024]" />

        {/* HUD: target / distance / ETA (top-left) */}
        <div className={`${hudBox} absolute left-[4%] top-[7%]`} aria-label="HUD 目標資訊">
          <div className="pixel-font text-[13px] font-bold text-white">
            ◎ {leg ? target.name : `${target.name}（停靠）`}
          </div>
          {leg ? (
            <>
              <div>距離 <strong className="pixel-font">{fmtKm(remainingKm)}</strong>・進度 {(frac * 100).toFixed(1)}%</div>
              <div>ETA <strong className="pixel-font">{fmtDuration(remainingGameSec)}</strong>（遊戲時間）</div>
              <div>預計抵達 {fmtTaipei(etaRealMs)}（台北）・{state.speed}x</div>
            </>
          ) : (
            <div>{state.phase === "prelaunch" ? "尚未出發" : "已抵達・停靠中"}</div>
          )}
        </div>

        {/* HUD: heading compass + speed (top-right) */}
        <div className={`${hudBox} absolute right-[4%] top-[7%] text-right`} aria-label="HUD 方位與速度">
          <div className="pixel-font text-[13px] font-bold text-white">
            🧭 {compass} {Math.round(headingDeg)}°
          </div>
          <div className="pixel-font" aria-hidden>
            {["北", "東", "南", "西"].map((d) => (
              <span key={d} className={compass.startsWith(d) ? "font-bold text-[var(--gold)]" : "opacity-60"}>{d} </span>
            ))}
          </div>
          <div>
            速度 <strong className="pixel-font">
              {leg ? (speedKmS >= 29979 ? `${(speedKmS / 299792.458).toFixed(2)}c` : `${Math.round(speedKmS).toLocaleString()} km/s`) : "0 km/s"}
            </strong>
          </div>
          <div>{engine?.name ?? ""}</div>
        </div>

        {/* HUD: fuel / power / hull (bottom-left, above consoles) */}
        <div className={`${hudBox} absolute bottom-[26%] left-[4%]`} aria-label="HUD 燃料電力">
          <div>
            ⛽ 燃料 <strong className="pixel-font">{fuelUnits ?? "—"}</strong>
            {engine ? `（${engine.fuelLabel}）` : ""}
            {props.fuelInfo?.lowFuel && <span className="font-bold text-[var(--orange)]"> ⚠ 低燃料</span>}
          </div>
          <div>🔋 電力 <strong className="pixel-font">{power}</strong>・🚀 飛彈 {missiles}・船體 {Math.round(state.hull)}%</div>
        </div>

        {/* HUD: deviation + treasure/event hint (bottom-right) */}
        <div className={`${hudBox} absolute bottom-[26%] right-[4%] text-right`} aria-label="HUD 偏航與提示">
          <div>
            偏航 <strong className="pixel-font">{lateral >= 0 ? "+" : ""}{lateral.toFixed(2)}</strong>
            {Math.abs(lateral) < 0.05 ? "（在原航線）" : lateral < 0 ? "（左偏）" : "（右偏）"}
          </div>
          <div>
            {ev
              ? `⚠ 敵艦在前方・剩 ${ev.shotsLeft ?? 8} 發窗口`
              : availableTreasure
                ? `🎁 ${availableTreasure.name}在${availableTreasure.lateral < lateral ? "左" : "右"}側`
                : pending
                  ? `⚠ 事件：${pending.title}`
                  : "航道淨空"}
          </div>
        </div>

        {/* bridge consoles + crew/heroes working (bottom of window) */}
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-[17%] bg-gradient-to-t from-[#0d1730] via-[#13203f] to-transparent" />
        <div className="absolute inset-x-[3%] bottom-0 flex items-end justify-center gap-1 sm:gap-3">
          {people.map((p, i) => (
            <div key={p.key} className="relative flex min-w-0 flex-col items-center">
              {osShown && (findCrewByAnyName(state, osShown.crewName)?.name ?? osShown.crewName) === p.name && (
                <div className="absolute bottom-full left-1/2 z-10 mb-1 w-28 -translate-x-1/2 rounded-lg border-2 border-black bg-white px-2 py-1 text-[11px] font-bold leading-snug text-black shadow" role="status">
                  💭 {osShown.text.length > 24 ? `${osShown.text.slice(0, 24)}…` : osShown.text}
                </div>
              )}
              <button
                type="button"
                aria-label={`查看${p.hero ? "英雄" : "船員"}${p.crew ? crewDisplayName(p.crew) : p.name}（${p.role}），目前${p.task}`}
                aria-pressed={selectedPerson === p.key}
                className={`flex flex-col items-center rounded-t px-0.5 pt-0.5 ${selectedPerson === p.key ? "bg-[rgba(242,201,76,0.35)]" : ""}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedPerson((cur) => (cur === p.key ? null : p.key));
                }}
                onPointerDown={(e) => e.stopPropagation()}
              >
                <span className="bob block" style={{ animationDelay: `${i * 0.35}s` }}>
                  {p.hero ? <HeroIcon hero={p.hero} size={36} /> : p.crew ? <CrewFigure crew={p.crew} working={i % 2 === 0} /> : null}
                </span>
                <span className="max-w-16 truncate rounded bg-black/60 px-0.5 text-[9px] font-bold text-white sm:px-1 sm:text-[10px]">
                  {p.hero ? "🦸" : ""}{p.shortName}
                </span>
              </button>
              {/* console desk in front of each person */}
              <div aria-hidden className="mt-0.5 h-3.5 w-12 rounded-t border border-[rgba(143,216,232,0.5)] bg-[#16264a] sm:w-16">
                <div className="console-blink mx-1 mt-1 h-1 rounded bg-[#5fc94e]" style={{ animationDelay: `${i * 0.3}s` }} />
              </div>
            </div>
          ))}
          {people.length === 0 && (
            <p className="pb-3 text-sm text-[var(--dim)]">座艙目前無人值勤</p>
          )}
        </div>
      </div>

      {/* selected person detail */}
      {selected && (
        <div className="mt-2" role="status">
          {selected.crew ? (
            <CrewProfileCard
              crew={selected.crew}
              catalog={catalog}
              activity={selected.task}
              onClose={() => setSelectedPerson(null)}
            />
          ) : (
            <p className="rounded border-2 border-[var(--gold)] bg-[var(--surface2)] px-3 py-2 text-sm">
              <strong>{selected.hero ? "🦸 " : ""}{selected.name}</strong>・{selected.role}・正在{selected.task}・{selected.detail}
              <button type="button" className="ml-2 font-bold text-[var(--accent)] underline" onClick={() => setSelectedPerson(null)}>
                關閉
              </button>
            </p>
          )}
        </div>
      )}

      {/* ============ lower: integrated tech control panel ============ */}
      <div className="mt-2 rounded-lg border-[3px] border-black bg-gradient-to-b from-[#18264a] to-[#0d1730] p-2.5 shadow-[0_4px_0_rgba(0,0,0,0.55)]" aria-label="座艙控制面板">
        {/* mode toggle */}
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="座艙模式切換">
          <button
            type="button"
            aria-pressed={mode === "nav"}
            aria-label="航行偏航模式：搖桿控制飛船左右偏航"
            className={`block-btn min-h-12 px-2 py-2 text-sm font-bold sm:text-base ${mode === "nav" ? "bg-[#2c7be5] text-white" : "bg-[var(--surface2)]"}`}
            onClick={() => setMode("nav")}
          >
            🧭 航行偏航
          </button>
          <button
            type="button"
            aria-pressed={mode === "weapon"}
            aria-label="武器瞄準模式：搖桿移動準星，發射按鈕開火"
            className={`block-btn min-h-12 px-2 py-2 text-sm font-bold sm:text-base ${mode === "weapon" ? "bg-[var(--red)] text-white" : "bg-[var(--surface2)]"}`}
            onClick={() => setMode("weapon")}
          >
            🎯 武器瞄準{ev ? "（攻擊中！）" : ""}
          </button>
        </div>

        <div className="mt-2.5 flex flex-wrap items-stretch gap-2.5 sm:flex-nowrap">
          {/* joystick */}
          <div className="flex shrink-0 flex-col items-center gap-1">
            <div
              ref={joyRef}
              role="slider"
              tabIndex={0}
              aria-label={
                mode === "nav"
                  ? "偏航搖桿：拖曳往左或往右偏航，放開送出；鍵盤左右方向鍵也可偏航"
                  : "瞄準搖桿：拖曳移動十字準星；鍵盤方向鍵也可移動準星"
              }
              aria-valuemin={-1}
              aria-valuemax={1}
              aria-valuenow={Number((mode === "nav" ? lateral : cross.x * 2 - 1).toFixed(2))}
              aria-disabled={readOnly || (mode === "nav" && !leg)}
              className={`relative h-28 w-28 touch-none rounded-full border-[3px] border-black bg-[radial-gradient(circle_at_50%_42%,#1d2f5c,#0a1128_72%)] shadow-[inset_0_0_18px_rgba(0,0,0,0.7)] sm:h-32 sm:w-32 ${readOnly || (mode === "nav" && !leg) ? "opacity-50" : "cursor-grab active:cursor-grabbing"}`}
              onPointerDown={(e) => {
                if (readOnly) { props.onNotice("朋友觀看模式（唯讀）：可以看座艙與窗外，但不能操作搖桿。"); return; }
                if (mode === "nav" && !leg) { props.onNotice("偏航搖桿要在航行中才能使用。"); return; }
                joyDrag.current = true;
                (e.target as HTMLDivElement).setPointerCapture(e.pointerId);
                joyMove(joyFromEvent(e));
              }}
              onPointerMove={(e) => {
                if (joyDrag.current) joyMove(joyFromEvent(e));
              }}
              onPointerUp={joyRelease}
              onPointerCancel={() => { joyDrag.current = false; setJoy({ x: 0, y: 0 }); }}
              onKeyDown={(e) => {
                if (!e.key.startsWith("Arrow")) return;
                e.preventDefault();
                e.stopPropagation();
                if (readOnly) { props.onNotice("朋友觀看模式（唯讀）：不能操作搖桿。"); return; }
                if (mode === "nav") {
                  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                  if (!leg) { props.onNotice("偏航搖桿要在航行中才能使用。"); return; }
                  steer.mutate(e.key === "ArrowLeft" ? -0.35 : 0.35);
                } else {
                  const step = 0.05;
                  setCross((c) => ({
                    x: Math.min(1, Math.max(0, c.x + (e.key === "ArrowRight" ? step : e.key === "ArrowLeft" ? -step : 0))),
                    y: Math.min(1, Math.max(0, c.y + (e.key === "ArrowDown" ? step : e.key === "ArrowUp" ? -step : 0))),
                  }));
                }
              }}
            >
              <div aria-hidden className="absolute inset-x-3 top-1/2 h-1 -translate-y-1/2 rounded bg-[var(--border)]" />
              <div aria-hidden className="absolute inset-y-3 left-1/2 w-1 -translate-x-1/2 rounded bg-[var(--border)]" />
              <span aria-hidden className="absolute left-1.5 top-1/2 -translate-y-1/2 text-[10px] text-[var(--dim)]">◀</span>
              <span aria-hidden className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[10px] text-[var(--dim)]">▶</span>
              <div
                aria-hidden
                className={`absolute left-1/2 top-1/2 flex h-14 w-14 items-center justify-center rounded-full border-[3px] border-black text-2xl shadow-[0_4px_0_rgba(0,0,0,0.55)] ${mode === "nav" ? "bg-[#2c7be5]" : "bg-[var(--orange)]"}`}
                style={{ transform: `translate(calc(-50% + ${joy.x * 34}px), calc(-50% + ${joy.y * 34}px))` }}
              >
                🕹
              </div>
            </div>
            <span className="text-[11px] font-bold text-[var(--dim)]">
              {mode === "nav" ? "拖曳偏航・放開送出" : "拖曳移動準星"}
            </span>
          </div>

          {/* right side: mode-specific controls */}
          <div className="flex min-w-[150px] flex-1 flex-col gap-2">
            {mode === "nav" ? (
              <>
                {/* lateral track */}
                <div className="relative h-11 rounded border-2 border-black bg-[#05081a]" aria-label={`航線位置圖：飛船在 ${lateral.toFixed(2)}${availableTreasure ? `，寶物${availableTreasure.name}在 ${availableTreasure.lateral.toFixed(2)}` : ""}`}>
                  <div aria-hidden className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-[rgba(160,190,255,0.7)]" />
                  <span className="absolute left-1.5 top-0.5 text-[10px] text-[var(--dim)]">◀ 左</span>
                  <span className="absolute left-1/2 top-0.5 -translate-x-1/2 text-[10px] text-[var(--dim)]">原航線</span>
                  <span className="absolute right-1.5 top-0.5 text-[10px] text-[var(--dim)]">右 ▶</span>
                  {availableTreasure && (
                    <span aria-hidden className="absolute top-4 -translate-x-1/2 text-base leading-none" style={{ left: `${((availableTreasure.lateral + 1) / 2) * 100}%` }}>
                      {availableTreasure.icon}
                    </span>
                  )}
                  <span aria-hidden className="absolute top-3.5 -translate-x-1/2 text-xl leading-none transition-all" style={{ left: `${((lateral + 1) / 2) * 100}%` }}>🚀</span>
                </div>
                <p className="text-xs leading-snug text-[#cfe8ff]" role="status">
                  {availableTreasure
                    ? `🎁 ${availableTreasure.icon}${availableTreasure.name}在航線${availableTreasure.lateral < 0 ? "左" : "右"}側、航程約 ${Math.round(availableTreasure.frac * 100)}% 處。${Math.abs(lateral - availableTreasure.lateral) <= 0.28 ? "已對準，經過時自動取得！" : `搖桿往${availableTreasure.lateral < lateral ? "左" : "右"}偏航靠近。`}`
                    : leg
                      ? "前方暫無寶物點，航行中會隨機出現（物資艙／稀有礦／元素結晶／英雄訊號）。"
                      : "出發航行後才能偏航，寶物點會出現在航線左右前方。"}
                  {leg && ` 偏航依幅度耗 1–10 單位${engine?.name ?? ""}燃料。`}
                </p>
                <div className="mt-auto grid grid-cols-3 gap-2">
                  <button type="button" disabled={readOnly || !leg || steer.isPending} aria-label="往左偏航" className="block-btn min-h-12 bg-[var(--surface2)] px-1 py-2 text-sm font-bold" onClick={() => steer.mutate(-0.4)}>
                    ◀ 左偏
                  </button>
                  <button type="button" disabled={readOnly || !leg || steer.isPending || Math.abs(lateral) < 0.05} aria-label="修正回原航線" className="block-btn min-h-12 bg-[var(--surface2)] px-1 py-2 text-sm font-bold" onClick={() => steer.mutate(Number((-lateral).toFixed(2)))}>
                    ◎ 回正
                  </button>
                  <button type="button" disabled={readOnly || !leg || steer.isPending} aria-label="往右偏航" className="block-btn min-h-12 bg-[var(--surface2)] px-1 py-2 text-sm font-bold" onClick={() => steer.mutate(0.4)}>
                    右偏 ▶
                  </button>
                </div>
              </>
            ) : (
              <>
                {/* weapon slider */}
                <div>
                  <div className="flex items-baseline justify-between gap-2">
                    <label htmlFor="weapon-slider" className="text-sm font-bold">
                      {WEAPON_ICON[weaponId]} {weapon.name}
                      {weaponLocked && <span className="text-[var(--orange)]"> 🔒 未研發</span>}
                    </label>
                    <span className="pixel-font text-sm">
                      {weaponId === "missile" ? `飛彈剩 ${missiles} 枚` : `電力 ${power}・每發 -${weapon.ammoCost}`}
                    </span>
                  </div>
                  <input
                    id="weapon-slider"
                    type="range"
                    min={0}
                    max={2}
                    step={1}
                    value={WEAPON_ORDER.indexOf(weaponId)}
                    aria-label="滑桿切換武器種類：雷射炮、飛彈、氣功波"
                    aria-valuetext={weapon.name}
                    className="weapon-slider mt-1 w-full"
                    onChange={(e) => {
                      const next = WEAPON_ORDER[Number(e.target.value)] ?? "laser";
                      setWeaponId(next);
                    }}
                  />
                  <div className="grid grid-cols-3 text-center" role="group" aria-label="武器種類">
                    {WEAPON_ORDER.map((id) => {
                      const w = catalog.weapons.find((x) => x.id === id);
                      if (!w) return null;
                      const locked = id !== "missile" && !hasLaser;
                      const empty = !locked && (id === "missile" ? missiles < 1 : power < w.ammoCost);
                      const wColor = catalog.beamColors.find((c) => c.id === beamColorIdFor(id));
                      const wColorName = `${BEAM_ADJECTIVE[beamColorIdFor(id)] ?? ""}${BEAM_NOUN[id]}`;
                      return (
                        <button
                          key={id}
                          type="button"
                          aria-pressed={weaponId === id}
                          aria-label={`選擇武器${w.name}，光束為${wColorName}${locked ? "（尚未研發）" : empty ? "（彈藥不足）" : ""}`}
                          className={`rounded px-1 py-1 text-xs font-bold ${weaponId === id ? "bg-[var(--red)] text-white" : "text-[var(--dim)]"} ${locked || empty ? "opacity-60" : ""}`}
                          onClick={() => setWeaponId(id)}
                        >
                          {WEAPON_ICON[id]} {w.name}{locked ? "🔒" : ""}
                          {wColor && (
                            <span
                              aria-hidden
                              className={`mx-auto mt-0.5 block h-2 w-8 rounded-full border border-black ${wColor.id === "rainbow" ? "rainbow-hue" : ""}`}
                              style={{ background: `linear-gradient(90deg, ${wColor.edge}, ${wColor.mid}, ${wColor.core}, ${wColor.mid}, ${wColor.edge})` }}
                            />
                          )}
                          <span className="block text-[10px] font-normal">
                            {id === "missile" ? `${missiles} 枚` : `-${w.ammoCost} 電`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-0.5 text-xs leading-snug text-[var(--dim)]">
                    {weaponLocked
                      ? `研發「雷射武器」後解鎖${weaponId === "ki" ? "氣功波（蓄力粗大光束）" : "雷射炮（連發低傷）"}。`
                      : `${weapon.desc}弱點傷害 ${weapon.damageWeak + (weaponId === "missile" && hasMissileSys ? 15 : 0)}。`}
                    {!ev && " 目前無攻擊目標，武器待命。"}
                  </p>
                </div>
                {/* cooldown */}
                <div className="h-2.5 overflow-hidden rounded border border-black bg-[var(--bg)]" role="progressbar" aria-valuenow={cooling ? Math.round((1 - coolingLeftMs(weapon, cooldownLeftMs)) * 100) : 100} aria-valuemax={100} aria-label="武器冷卻進度">
                  <div className="h-full bg-[var(--orange)]" style={{ width: `${cooling ? Math.max(0, (1 - cooldownLeftMs / weapon.cooldownMs) * 100) : 100}%` }} />
                </div>
              </>
            )}
          </div>

          {/* big fire button */}
          <div className="flex w-full shrink-0 flex-row items-center justify-center gap-3 sm:w-auto sm:flex-col sm:gap-1">
            <button
              type="button"
              disabled={readOnly || !ev || fire.isPending || cooling}
              aria-label={
                readOnly
                  ? "觀看模式不能開火"
                  : ev
                    ? `以${weapon.name}對準星位置發射`
                    : "目前沒有攻擊目標，武器待命"
              }
              className={`flex h-20 w-20 flex-col sm:h-28 sm:w-28 items-center justify-center rounded-full border-4 border-black text-center font-black shadow-[0_6px_0_rgba(0,0,0,0.6)] transition-transform active:translate-y-1 ${
                ev && !readOnly
                  ? "bg-[radial-gradient(circle_at_38%_32%,#ff8a7a,#e03131_55%,#8e1616)] text-white"
                  : "bg-[radial-gradient(circle_at_38%_32%,#3a4a75,#1b2745_60%,#101a33)] text-[var(--dim)]"
              } disabled:opacity-70`}
              onClick={() => shoot(cross)}
            >
              <span className="text-2xl leading-none">{ev ? "🔥" : "◎"}</span>
              <span className="mt-1 px-1 text-sm leading-tight">
                {readOnly ? "觀看模式" : cooling ? `冷卻 ${(cooldownLeftMs / 1000).toFixed(1)}s` : ev ? `發射${weapon.name}` : "武器待命"}
              </span>
            </button>
            <span className="max-w-24 text-center text-[11px] leading-tight text-[var(--dim)]">
              {ev ? "對準發光弱點再射" : "無攻擊目標不開火"}
            </span>
          </div>
        </div>

        {/* current weapon's auto beam color + sound/shake + defense */}
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-[var(--border)] pt-2" role="group" aria-label="目前武器光束與效果">
          <span
            className="flex items-center gap-1.5 text-xs font-bold"
            role="status"
            aria-label={`目前武器${weapon.name}，光束顏色${beamColorName}，研發${BEAM_STAGE_LABEL[beamStage.stage]}，依武器與研發自動換色`}
          >
            <span
              aria-hidden
              className={`inline-block h-3.5 w-8 rounded-full border border-black ${beamColor.id === "rainbow" ? "rainbow-hue" : ""}`}
              style={{ background: `linear-gradient(90deg, ${beamColor.edge}, ${beamColor.mid}, ${beamColor.core}, ${beamColor.mid}, ${beamColor.edge})` }}
            />
            {weapon.name}・{beamColorName}
            <span className="font-normal text-[var(--dim)]">
              （{BEAM_STAGE_LABEL[beamStage.stage]}・{beamStage.nextHint}）
            </span>
          </span>
          <button
            type="button"
            aria-pressed={!muted}
            aria-label={muted ? "開啟武器音效" : "靜音武器音效"}
            className="block-btn bg-[var(--surface2)] px-2 py-1 text-xs"
            onClick={() => {
              const next = !muted;
              setMuted(next);
              try { localStorage.setItem("cockpit-muted", next ? "1" : "0"); } catch { /* ignore */ }
            }}
          >
            {muted ? "🔇 音效關" : "🔊 音效開"}
          </button>
          <button
            type="button"
            aria-pressed={shakeFx}
            aria-label={shakeFx ? "關閉震動與閃光" : "開啟震動與閃光"}
            className="block-btn bg-[var(--surface2)] px-2 py-1 text-xs"
            onClick={() => {
              const next = !shakeFx;
              setShakeFx(next);
              try { localStorage.setItem("cockpit-shake", next ? "1" : "0"); } catch { /* ignore */ }
            }}
          >
            {shakeFx ? "📳 震動開" : "震動關"}
          </button>
          <span className="text-xs text-[var(--dim)]">
            防禦：{hasShield ? "🛡 防護罩" : "無防護罩"}{hasArmor ? "・裝甲" : ""}
            {state.temporaryCrew.some((h) => h.heroId === "thor") ? "・雷神護航" : ""}
            <button type="button" className="ml-1 font-bold text-[var(--accent)] underline" onClick={props.onGoMain}>
              主畫面研發
            </button>
          </span>
        </div>
      </div>

      {lastShot && (
        <p className="mt-2 rounded border-2 border-[var(--gold)] bg-[var(--surface2)] px-3 py-2 text-sm font-bold" role="status">
          {lastShot}
        </p>
      )}

      {ev && (
        <div className="mt-3">
          <p className="text-sm">
            {ev.desc} 弱點會移動，命中弱點傷害最高、擦傷少量傷害、未命中會遭反擊
            {hasShield || hasArmor ? "（防護罩／裝甲已減少反擊傷害）" : "（研發防護罩／裝甲可減少反擊傷害）"}。
            {!hasLaser && missiles <= 0 && (
              <strong className="text-[var(--red)]">目前沒有可用武器（未研發雷射／氣功波、飛彈也用完了），只能逃跑、繞行或付物資引開對方。</strong>
            )}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={readOnly || resolve.isPending} className="block-btn bg-[var(--surface2)] px-4 py-2" onClick={() => resolve.mutate("detour")}>
              繞行（燃料 -30）
            </button>
            <button type="button" disabled={readOnly || resolve.isPending} className="block-btn bg-[var(--orange)] px-4 py-2 text-black" onClick={() => resolve.mutate("flee")}>
              全速逃離（燃料 -50）
            </button>
            <button type="button" disabled={readOnly || resolve.isPending} className="block-btn bg-[var(--gold)] px-4 py-2 text-black" onClick={() => resolve.mutate("pay")}>
              付物資引開（食物 30・水 30）
            </button>
          </div>
        </div>
      )}
      {!ev && pending && (
        <p className="mt-2 text-sm font-bold text-[var(--gold)]">
          {pending.kind === "blackhole" ? "🕳" : "⚠"} 目前事件「{pending.title}」不是攻擊事件，請回主畫面處理{pending.kind === "blackhole" ? "（繞行／加速逃離／靠近觀測）" : ""}（逾時會自動繞過）。
        </p>
      )}
    </section>
  );
}

function coolingLeftMs(weapon: { cooldownMs: number }, leftMs: number): number {
  return Math.min(1, leftMs / Math.max(1, weapon.cooldownMs));
}
