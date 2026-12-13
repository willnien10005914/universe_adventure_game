// Planet surface drawing (procedural blocky texture, continuous zoom —
// used by the merged universe map in App.tsx) plus the survival / SOS
// rescue race / bases / Earth news panel. All planet art is drawn
// procedurally on canvas — no copyrighted game assets or photos. The
// cockpit weapon aiming lives in cockpit.tsx.

import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { friendlyError } from "./errorText";

type Data = ApiResponse<typeof api, "getState">;
type State = Data["state"];
type Catalog = Data["catalog"];
type Planet = Catalog["planets"][number] & { style?: string };

function fmtClock(ms: number): string {
  return new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).format(new Date(ms));
}
function fmtCountdown(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h > 0 ? `${h} 小時 ${m} 分` : m > 0 ? `${m} 分 ${String(s).padStart(2, "0")} 秒` : `${s} 秒`;
}

// ------------------------------------------------------- planet explorer

// Deterministic value noise so every viewer sees the same planet surface.
function hash2(x: number, y: number, seed: number): number {
  let h = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453;
  h = h - Math.floor(h);
  return h;
}
function noise2(x: number, y: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi, seed), b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed), d = hash2(xi + 1, yi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function shade(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.min(255, Math.max(0, Math.round(((n >> 16) & 255) * f)));
  const g = Math.min(255, Math.max(0, Math.round(((n >> 8) & 255) * f)));
  const b = Math.min(255, Math.max(0, Math.round((n & 255) * f)));
  return `rgb(${r},${g},${b})`;
}

function surfaceColor(planet: Planet, u: number, v: number, zoom: number): string {
  // u,v in -1..1 across the disc. Detail octaves appear as you zoom in.
  const seed = [...planet.id].reduce((a, c) => a + c.charCodeAt(0), 0) * 13 + planet.diameterKm % 97;
  const detail = zoom >= 2 ? noise2(u * 14 + 9, v * 14, seed + 5) * 0.16 : 0;
  const detail2 = zoom >= 4 ? noise2(u * 34, v * 34 + 7, seed + 9) * 0.12 : 0;
  const lat = Math.abs(v);
  const n0 = noise2(u * 4 + 3, v * 4, seed) + detail;
  switch (planet.style) {
    case "ocean": {
      if (n0 > 0.78) return shade("#7ee8a2", 0.9 + detail2 * 2); // tiny islands
      return shade(n0 > 0.55 ? "#2f9dff" : n0 > 0.38 ? "#1f7fe0" : "#1450a8", 0.92 + detail);
    }
    case "ice": {
      if (n0 > 0.72) return shade("#ffffff", 0.95);
      return shade(n0 > 0.48 ? "#cfeefb" : "#8fcbe8", 0.92 + detail2 * 2);
    }
    case "desert": {
      const dune = Math.sin((u * 3 + v * 7) + noise2(u * 3, v * 3, seed) * 3);
      return shade(dune > 0.35 ? "#f0bc6b" : dune > -0.3 ? "#e0a24d" : "#b56f2a", 0.9 + detail2 * 2);
    }
    case "rainbow": {
      const band = Math.floor(((v + 1) / 2 + noise2(u * 2, v * 2, seed) * 0.18) * 7);
      const cols = ["#ff5252", "#ff8a3c", "#ffd23c", "#5fc94e", "#2f9dff", "#7a4dff", "#ff6be8"];
      return shade(cols[Math.abs(band) % 7] ?? "#c86be8", 0.88 + detail2 * 2);
    }
    case "lava": {
      if (n0 > 0.68) return shade("#ff6a2c", 1);
      if (n0 > 0.6) return shade("#ffb03c", 0.95);
      return shade(n0 > 0.42 ? "#4a2c22" : "#2b1a16", 0.9 + detail2 * 2);
    }
    case "forest": {
      return shade(n0 > 0.62 ? "#57c96b" : n0 > 0.42 ? "#2f9e57" : "#1d6b3a", 0.9 + detail2 * 2);
    }
    case "gas": {
      const band = Math.sin(v * 10 + noise2(u * 2, v * 2, seed) * 1.8);
      return shade(band > 0.35 ? planet.color : band > -0.3 ? planet.accent : shade(planet.color, 0.72), 0.94 + detail);
    }
    case "crystal": {
      const facet = hash2(Math.round(u * 9), Math.round(v * 9), seed);
      return shade(facet > 0.72 ? "#e6f7ff" : facet > 0.45 ? "#a89bff" : "#6a5ae0", 0.92 + detail2 * 2);
    }
    case "toxic": {
      const swirl = Math.sin((u - v * 1.7) * 6 + noise2(u * 3, v * 3, seed) * 3.4);
      return shade(swirl > 0.45 ? "#b46be8" : swirl > -0.2 ? "#9ec94d" : "#5f7a2c", 0.92 + detail);
    }
    case "rocky": {
      return shade(n0 > 0.6 ? "#b8a894" : n0 > 0.42 ? "#8d7f6e" : "#5f554a", 0.9 + detail2 * 2);
    }
    default:
      break;
  }
  switch (planet.id) {
    case "earth": {
      if (lat > 0.86) return shade("#eef6ff", 0.92 + detail);
      const land = noise2(u * 3.2 + 4, v * 3.2, seed) + detail;
      if (land > 0.56) return shade(land > 0.72 ? "#c9a86a" : "#4da653", 0.85 + detail2 * 2);
      return shade(land > 0.48 ? "#3f8fe0" : "#2563b8", 0.9 + detail);
    }
    case "mars": {
      if (lat > 0.88) return "#f4ece2";
      const n = noise2(u * 4 + 2, v * 4, seed) + detail;
      return shade(n > 0.62 ? "#c65a35" : n > 0.45 ? "#e07a4d" : "#9c3d22", 0.88 + detail2 * 2);
    }
    case "moon":
    case "mercury": {
      const n = noise2(u * 5, v * 5, seed) + detail;
      return shade(n > 0.6 ? "#d8dee9" : n > 0.42 ? "#aeb6c4" : "#7d8595", 0.9 + detail2 * 2);
    }
    case "jupiter":
    case "saturn": {
      const band = Math.sin(v * 11 + noise2(u * 2, v * 2, seed) * 1.6);
      const base = planet.id === "jupiter"
        ? band > 0.35 ? "#e8c39a" : band > -0.3 ? "#c98d5f" : "#a86a42"
        : band > 0.35 ? "#f0e0b0" : band > -0.3 ? "#ddc488" : "#bfa15f";
      return shade(base, 0.92 + detail);
    }
    case "venus": {
      const swirl = Math.sin((u + v * 1.6) * 6 + noise2(u * 3, v * 3, seed) * 3);
      return shade(swirl > 0.2 ? "#f0d49a" : "#d9a860", 0.92 + detail);
    }
    case "uranus":
    case "neptune": {
      const band = Math.sin(v * 7 + noise2(u * 2, v * 3, seed) * 2);
      const base = planet.id === "uranus"
        ? band > 0 ? "#a8e4f0" : "#7cc4dc"
        : band > 0.3 ? "#7a97ff" : band > -0.4 ? "#4a68e8" : "#2c3d9e";
      return shade(base, 0.92 + detail);
    }
    case "sun": {
      const n = noise2(u * 8, v * 8, seed) + detail + detail2;
      return shade(n > 0.66 ? "#ffe98a" : n > 0.45 ? "#ffd23c" : "#ff9a2c", 0.95);
    }
    default:
      return shade(planet.color, 0.85 + detail);
  }
}

export function drawPlanet(
  canvas: HTMLCanvasElement,
  planet: Planet,
  zoom: number,
  pan: { x: number; y: number },
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const W = canvas.width, H = canvas.height;
  ctx.fillStyle = "#05081a";
  ctx.fillRect(0, 0, W, H);
  // stars
  for (let i = 0; i < 90; i++) {
    const sx = hash2(i, 3, 7) * W, sy = hash2(i, 9, 7) * H;
    ctx.fillStyle = i % 7 === 0 ? "#ffe9a8" : "#aebfe8";
    ctx.fillRect(sx, sy, 2, 2);
  }
  const cx = W / 2 + pan.x, cy = H / 2 + pan.y;
  const R = Math.min(W, H) * 0.34 * zoom;
  const hasRing = planet.id === "saturn" || planet.id === "uranus" || planet.id === "neptune" || planet.id === "jupiter" || planet.style === "gas";
  const ringAlpha = planet.id === "saturn" || planet.style === "gas" ? 0.95 : planet.id === "jupiter" ? 0.25 : 0.45;
  if (planet.style === "blackhole") {
    // Accretion disk + photon ring + gravitational distortion arcs.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, 0.34);
    for (let i = 0; i < 7; i++) {
      ctx.beginPath();
      ctx.strokeStyle = `rgba(${255 - i * 18},${150 - i * 12},${60 + i * 10},${0.95 - i * 0.11})`;
      ctx.lineWidth = Math.max(3, R * (0.16 - i * 0.015));
      ctx.arc(0, 0, R * (1.05 + i * 0.22), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
    ctx.beginPath();
    ctx.fillStyle = "#000000";
    ctx.arc(cx, cy, R * 0.72, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.strokeStyle = "rgba(255,220,170,0.95)";
    ctx.lineWidth = Math.max(2, R * 0.045);
    ctx.arc(cx, cy, R * 0.74, 0, Math.PI * 2);
    ctx.stroke();
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.strokeStyle = `rgba(180,210,255,${0.5 - i * 0.13})`;
      ctx.lineWidth = 2;
      ctx.arc(cx, cy, R * (1.55 + i * 0.3), Math.PI * (0.15 + i * 0.2), Math.PI * (0.85 + i * 0.2));
      ctx.stroke();
    }
    return;
  }
  const drawRing = (front: boolean) => {
    if (!hasRing) return;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, 0.32);
    for (let i = 0; i < 5; i++) {
      const rr = R * (1.35 + i * 0.16);
      ctx.beginPath();
      ctx.strokeStyle = planet.id === "saturn"
        ? `rgba(${232 - i * 14},${210 - i * 12},${154 - i * 10},${ringAlpha - i * 0.12})`
        : `rgba(190,220,240,${ringAlpha - i * 0.07})`;
      ctx.lineWidth = Math.max(2, R * 0.07);
      ctx.arc(0, 0, rr, front ? 0 : Math.PI, front ? Math.PI : Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  };
  drawRing(false);
  // Blocky Minecraft-style surface: square blocks, finer as you zoom.
  const block = Math.max(3, Math.round(11 / Math.sqrt(zoom)));
  const seed = [...planet.id].reduce((a, c) => a + c.charCodeAt(0), 0) * 13 + (planet.diameterKm % 97);
  for (let y = cy - R; y < cy + R; y += block) {
    for (let x = cx - R; x < cx + R; x += block) {
      const u = (x + block / 2 - cx) / R;
      const v = (y + block / 2 - cy) / R;
      const d2 = u * u + v * v;
      if (d2 > 1) continue;
      const light = 0.72 + 0.38 * Math.max(0, 1 - Math.hypot(u + 0.45, v + 0.45) / 1.6);
      ctx.fillStyle = surfaceColor(planet, u, v, zoom);
      ctx.globalAlpha = 1;
      ctx.fillRect(x, y, block, block);
      ctx.fillStyle = `rgba(0,0,20,${Math.max(0, 0.55 - light * 0.5)})`;
      ctx.fillRect(x, y, block, block);
      // clouds (earth / venus / gas giants), clearer when zoomed
      if (["earth", "venus", "jupiter", "saturn"].includes(planet.id) || planet.style === "gas" || planet.style === "toxic" || planet.style === "ocean") {
        const cloud = noise2(u * 6 + 20, v * 9, seed + 21);
        if (cloud > (zoom >= 2 ? 0.62 : 0.7)) {
          ctx.fillStyle = `rgba(255,255,255,${zoom >= 3 ? 0.55 : 0.35})`;
          ctx.fillRect(x, y, block, Math.max(2, block * 0.6));
        }
      }
      // city lights / surface sparkle at high zoom on Earth
      if (planet.id === "earth" && zoom >= 5 && hash2(Math.round(u * 90), Math.round(v * 90), seed) > 0.93) {
        ctx.fillStyle = "#ffe9a8";
        ctx.fillRect(x + block / 3, y + block / 3, 2.5, 2.5);
      }
    }
  }
  // craters (moon / mercury / mars), more visible as you zoom
  if (["moon", "mercury", "mars"].includes(planet.id) || planet.style === "rocky" || planet.style === "desert") {
    const count = zoom >= 3 ? 26 : 12;
    for (let i = 0; i < count; i++) {
      const a = hash2(i, 1, seed) * Math.PI * 2;
      const rr = Math.sqrt(hash2(i, 2, seed)) * 0.82;
      const px = cx + Math.cos(a) * rr * R;
      const py = cy + Math.sin(a) * rr * R;
      const pr = R * (0.03 + hash2(i, 4, seed) * 0.06) * Math.min(1.6, zoom * 0.7);
      ctx.beginPath();
      ctx.fillStyle = "rgba(40,44,58,0.5)";
      ctx.arc(px, py, pr, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.strokeStyle = "rgba(255,255,255,0.35)";
      ctx.lineWidth = 1.5;
      ctx.arc(px, py, pr, Math.PI * 0.9, Math.PI * 1.7);
      ctx.stroke();
    }
  }
  // Jupiter's Great Red Spot
  if (planet.id === "jupiter") {
    ctx.beginPath();
    ctx.fillStyle = "rgba(192,57,43,0.9)";
    ctx.ellipse(cx + R * 0.32, cy + R * 0.28, R * 0.2, R * 0.11, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.fillStyle = "rgba(232,120,90,0.85)";
    ctx.ellipse(cx + R * 0.32, cy + R * 0.28, R * 0.12, R * 0.06, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // Neptune dark storm
  if (planet.id === "neptune") {
    ctx.beginPath();
    ctx.fillStyle = "rgba(20,30,90,0.75)";
    ctx.ellipse(cx - R * 0.25, cy - R * 0.2, R * 0.18, R * 0.09, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  drawRing(true);
  // atmosphere rim
  ctx.beginPath();
  ctx.strokeStyle = "rgba(160,200,255,0.35)";
  ctx.lineWidth = 2;
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.stroke();
}

// ---------------------------------------------- survival / rescue / news

export function SurvivalPanel(props: { state: State; catalog: Catalog; nowMs: number }) {
  const { state, nowMs } = props;
  const [notice, setNotice] = useState("");
  const [newsOpen, setNewsOpen] = useState<boolean>(() => {
    try { return window.localStorage.getItem("earth-news-open") !== "0"; } catch { return true; }
  });
  const toggleNews = () =>
    setNewsOpen((open) => {
      try { window.localStorage.setItem("earth-news-open", open ? "0" : "1"); } catch { /* private mode */ }
      return !open;
    });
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
  const run = (fn: () => Promise<{ message: string }>) => mut.mutate(fn);

  const alive = state.crew.filter((c) => c.alive !== false);
  const n = Math.max(1, alive.length);
  const recycle = state.tech.includes("recycler") ? 0.5 : 1;
  const days = {
    food: (state.resources.food ?? 0) / (n * (state.tech.includes("greenhouse") ? 0.45 : 0.9)),
    water: (state.resources.water ?? 0) / (n * 2.2 * recycle),
    oxygen: (state.resources.oxygen ?? 0) / (n * 0.84 * recycle),
  };
  const endurance = Math.min(days.food, days.water, days.oxygen);
  const starving = (state.resources.food ?? 0) <= 0 || (state.resources.water ?? 0) <= 0 || (state.resources.oxygen ?? 0) <= 0;
  const crisis = starving || endurance <= 7;
  const canSos = endurance <= 30 || state.hull <= 40;
  const enroute = useMemo(
    () => state.supplyMissions.filter((m) => m.status === "enroute").sort((a, b) => a.etaAt - b.etaAt),
    [state.supplyMissions],
  );
  const finished = state.supplyMissions.filter((m) => m.status !== "enroute").slice(-3).reverse();
  const economy = state.worldEconomy;
  const factor = economy ? Math.min(1.8, Math.max(0.5, economy.index / 100)) : 1;
  const baseTask = state.explorationTasks.find((t) => t.status === "active" || t.status === "offered");
  const canBaseHere = state.phase === "arrived" && state.currentId !== "earth";
  const news = [...state.earthNews].sort((a, b) => b.receivedAt - a.receivedAt).slice(0, 12);

  return (
    <section aria-label="生存、求救救援、基地與地球新聞" className="block-panel mt-3 p-3">
      <h2 className="pixel-font text-lg font-bold">
        🆘 生存與求救救援
        <span className="ml-2 text-sm font-normal text-[var(--dim)]">
          目前飛船「{state.shipName}」第 {state.shipGeneration} 代
          {state.rescueCount > 0 && `・已呼叫救援 ${state.rescueCount} 次`}
          {state.alienVictories > 0 && `・武器擊退外星目標 ${state.alienVictories} 次`}
        </span>
      </h2>
      <p className={`mt-1 text-sm ${crisis ? "font-bold text-[var(--red)]" : "text-[var(--dim)]"}`} role={crisis ? "alert" : undefined}>
        {starving
          ? "⚠ 物資已耗盡！船員健康快速下降，可能有人過世（船艙會留下黑白紀念照片）。立刻求救，或改去附近小行星尋找物資！"
          : crisis
            ? `⚠ 物資危機：食物約 ${Math.floor(days.food)} 天、水約 ${Math.floor(days.water)} 天、氧氣約 ${Math.floor(days.oxygen)} 天。建議現在就按求救，救援船需要時間趕來。`
            : `物資續航：食物約 ${Math.floor(days.food)} 天、水約 ${Math.floor(days.water)} 天、氧氣約 ${Math.floor(days.oxygen)} 天（以最短者約 ${Math.floor(endurance)} 天計）。續航低於 30 天或船體重損時可呼叫救援。`}
      </p>
      {state.waitingForRescue && (
        <p className="mt-1 text-sm font-bold text-[var(--gold)]">
          ⏳ 原地等待救援／補給中：航行暫停、時間與物資消耗繼續。也可以改去附近小行星尋找物資，救援仍會照 ETA 會合。
        </p>
      )}
      {notice && (
        <p className="mt-2 rounded border-2 border-[var(--accent)] bg-[var(--surface2)] px-3 py-2 text-sm font-bold" role="status">
          {notice}
        </p>
      )}

      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={mut.isPending || !canSos || enroute.length > 0}
          aria-label="按下求救，地球與基地同時出發競速"
          className="block-btn bg-[var(--red)] px-5 py-2.5 text-base text-white"
          onClick={() => run(async () => await api.requestRescue({ source: "both" }))}
        >
          🆘 求救 SOS（地球＋基地競速）
        </button>
        <button
          type="button"
          disabled={mut.isPending || !canSos || enroute.some((m) => m.source === "earth")}
          className="block-btn bg-[var(--orange)] px-4 py-2.5 text-black"
          onClick={() => run(async () => await api.requestRescue({ source: "earth" }))}
        >
          只呼叫地球救援船
        </button>
        <button
          type="button"
          disabled={mut.isPending || !canSos || state.bases.length === 0 || enroute.some((m) => m.source === "base")}
          className="block-btn bg-[var(--gold)] px-4 py-2.5 text-black"
          onClick={() => run(async () => await api.requestRescue({ source: "base" }))}
        >
          只呼叫基地物資艙{state.bases.length === 0 ? "（尚無基地）" : ""}
        </button>
        <button
          type="button"
          disabled={mut.isPending}
          className="block-btn bg-[var(--surface2)] px-4 py-2.5"
          onClick={() => run(async () => await api.divertToAsteroid({}))}
        >
          ☄️ 改去附近小行星等待／找物資
        </button>
        {enroute.length > 0 && (
          <button
            type="button"
            disabled={mut.isPending}
            className="block-btn bg-[var(--bg)] px-4 py-2.5 text-[var(--red)]"
            onClick={() => run(async () => await api.cancelSupply({}))}
          >
            取消求救，恢復航行
          </button>
        )}
      </div>
      {!canSos && enroute.length === 0 && (
        <p className="mt-1 text-xs text-[var(--dim)]">
          目前續航約 {Math.floor(endurance)} 天，地球任務中心還不會派救援船；先靠探險、種植與採礦補給，危機時再按 SOS。
        </p>
      )}

      {enroute.length > 0 && (
        <div className="mt-3 space-y-2" aria-label="救援與補給競速狀態">
          <h3 className="pixel-font font-bold">🏁 補給競速（地標 ETA）</h3>
          {enroute.map((m, i) => {
            const total = Math.max(1, m.etaAt - m.calledAt);
            const frac = Math.min(1, Math.max(0, (nowMs - m.calledAt) / total));
            return (
              <div key={m.id} className="rounded border-2 border-[var(--gold)] bg-[var(--surface2)] p-2">
                <p className="flex flex-wrap gap-x-2 text-sm">
                  <strong>{m.source === "earth" ? "🚀" : "📦"} {m.sourceName}</strong>
                  {m.shipName && <span className="text-[var(--gold)]">新飛船「{m.shipName}」</span>}
                  <span className="font-bold text-[var(--accent)]">
                    {m.extra ? "額外補給" : i === 0 ? "目前領先" : "競速中"}
                  </span>
                  <span className="pixel-font ml-auto">
                    預計 {fmtClock(m.etaAt)} 抵達・剩 {fmtCountdown(m.etaAt - nowMs)}
                  </span>
                </p>
                <div
                  className="mt-1 h-4 overflow-hidden rounded border-2 border-black bg-[var(--bg)]"
                  role="progressbar" aria-valuenow={Math.round(frac * 100)} aria-valuemax={100}
                  aria-label={`${m.sourceName}抵達進度`}
                >
                  <div className="h-full bg-[var(--gold)] transition-all" style={{ width: `${frac * 100}%` }} />
                </div>
                <p className="mt-0.5 text-xs text-[var(--dim)]">
                  {m.source === "earth"
                    ? `地球船速度依世界經濟指數${m.economyIndex ? ` ${m.economyIndex}（×${factor.toFixed(2)}）` : "（尚無資料，中性速度）"}，每日更新會即時調整 ETA；抵達後換新飛船，可能升級引擎、帶來新船員或寵物。`
                    : "基地物資艙不受地球經濟影響，距離近通常更快；先到先補給。"}
                </p>
              </div>
            );
          })}
          <p className="text-xs text-[var(--dim)]">地圖上也有救援地標：金色小火箭正朝我們的火箭移動，標籤顯示剩餘時間。先到者先補給，後到者改為額外補給。</p>
        </div>
      )}
      {finished.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-[var(--dim)]" aria-label="最近補給結果">
          {finished.map((m) => (
            <li key={m.id}>
              {m.status === "arrived" ? "✅" : "↩"} {m.sourceName}
              {m.status === "arrived" ? `已於 ${fmtClock(m.etaAt)} 抵達` : "已取消返航"}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <div className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] p-3">
          <h3 className="pixel-font font-bold">🏠 基地（{state.bases.length}）</h3>
          {state.bases.length === 0 ? (
            <p className="mt-1 text-sm text-[var(--dim)]">
              還沒有基地。在行星停靠或小行星／小星球探險時建立基地（零件 30、食物 40、水 40），
              基地會標在宇宙地圖上，呼叫補給時可派物資艙與地球救援競速。
            </p>
          ) : (
            <ul className="mt-1 space-y-1 text-sm">
              {state.bases.map((b) => (
                <li key={b.id}>
                  🏠 <strong>{b.name}</strong>
                  <span className="text-[var(--dim)]">・{fmtClock(b.establishedAt)} 建立・可派物資艙</span>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            disabled={mut.isPending || (!canBaseHere && !baseTask)}
            aria-label="建立基地"
            className="block-btn mt-2 bg-[var(--accent)] px-4 py-2 text-[var(--on-accent)]"
            onClick={() =>
              run(async () =>
                await api.establishBase(canBaseHere ? {} : { taskId: baseTask!.id }),
              )
            }
          >
            🏠 在{canBaseHere ? "目前停靠地" : baseTask ? baseTask.sourceName : "附近天體"}建立基地（零件 30・食物 40・水 40）
          </button>
          {!canBaseHere && !baseTask && (
            <p className="mt-1 text-xs text-[var(--dim)]">航行中且附近沒有探險天體，暫時無法建立基地；抵達行星或遇到小行星探險時再建。</p>
          )}
        </div>

        <div className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] p-3" aria-label="地球新聞與世界經濟">
          <div className="flex items-center gap-2">
            <h3 className="pixel-font min-w-0 flex-1 text-[15px] font-bold whitespace-nowrap sm:text-base">📡 地球傳輸：世界新聞與經濟</h3>
            <button
              type="button"
              aria-expanded={newsOpen}
              aria-label={newsOpen ? "收合地球新聞與世界經濟" : "展開地球新聞與世界經濟"}
              className="block-btn shrink-0 bg-[var(--bg)] px-3 py-1 text-sm"
              onClick={toggleNews}
            >
              {newsOpen ? "▲ 收合" : "▼ 展開"}
            </button>
          </div>
          {!newsOpen && (
            <p className="mt-1 text-sm text-[var(--dim)]">
              {economy
                ? `${economy.date} 世界經濟指數 ${economy.index}（救援船速度 ×${factor.toFixed(2)}）・已收到 ${news.length} 篇新聞，點「展開」上下捲動查看。`
                : "等待地球傳輸中……點「展開」查看。"}
            </p>
          )}
          {newsOpen && (
            <div
              className="earth-news-scroll mt-1 max-h-72 overflow-y-auto overscroll-contain pr-1 sm:max-h-80"
              aria-label="地球新聞內容，可上下捲動"
              tabIndex={0}
            >
              {economy ? (
                <p className="text-sm">
                  <span className="pixel-font font-bold text-[var(--gold)]">
                    {economy.date} 世界經濟指數 {economy.index}
                  </span>
                  （救援船速度 ×{factor.toFixed(2)}）・{economy.summary}
                  <span className="block text-xs text-[var(--dim)]">接收於 {fmtClock(economy.updatedAt)}（台北時間）・內容可上下捲動，標題列可收合</span>
                </p>
              ) : (
                <p className="text-sm text-[var(--dim)]">
                  等待地球傳輸中……每日世界經濟指數與 1–2 篇重要新聞（有趣或災難）會傳送到火箭，
                  影響地球救援船速度，船員也會在船員 OS 裡討論新聞。
                </p>
              )}
              {news.length === 0 ? (
                <p className="mt-2 rounded border-2 border-dashed border-[var(--border)] px-2 py-2 text-sm text-[var(--dim)]">
                  尚未收到地球新聞。傳輸抵達後會顯示在這裡並寫入任務紀錄。
                </p>
              ) : (
                <ul className="mt-2 space-y-2 pb-1">
                  {news.map((item) => (
                    <li key={item.id} className="rounded border-2 border-[var(--border)] bg-[var(--bg)] px-2 py-2">
                      <p className="text-sm font-bold">📰 {item.title}</p>
                      <p className="mt-0.5 text-sm text-[var(--dim)]">{item.summary}</p>
                      <p className="mt-0.5 text-xs text-[var(--dim)]">
                        {item.date}・來源 {item.source}
                        {item.url.startsWith("http") && (
                          <>
                            {" "}・<a className="font-bold text-[var(--accent)] underline" href={item.url} target="_blank" rel="noreferrer">原文連結</a>
                          </>
                        )}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
