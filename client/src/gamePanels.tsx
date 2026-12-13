// Exploration (Slitherlink 數迴) + greenhouse planting panels.
//
// Slitherlink only opens by landing on an exploration task created by an
// asteroid / small-planet encounter — there is no free-play entry. Landing
// within 1 real hour locks the full reward; after that the task is queued
// as a deferred task at half reward and stays playable. The server
// generates the puzzle (unique solution) and validates the submitted loop.
//
// Greenhouse plants grow in crew game-time; the panel extrapolates growth
// between server refetches from the fetch timestamp + time multiplier, so
// the seed → sprout → seedling → plant → tree icon visibly advances.

import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { friendlyError } from "./errorText";
import { crewSkillEffects } from "./crewProfiles";

type Data = ApiResponse<typeof api, "getState">;
type State = Data["state"];
type Catalog = Data["catalog"];
type Task = State["explorationTasks"][number];

function fmtDuration(sec: number): string {
  if (sec < 3600) return `${Math.max(1, Math.round(sec / 60))} 分鐘`;
  if (sec < 86400 * 2) return `${(sec / 3600).toFixed(1)} 小時`;
  if (sec < 86400 * 730) return `${(sec / 86400).toFixed(1)} 天`;
  return `${(sec / 86400 / 365.25).toFixed(2)} 年`;
}
function fmtClock(ms: number): string {
  return new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(new Date(ms));
}
function fmtCountdown(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h > 0 ? `${h} 小時 ${m} 分` : `${m} 分 ${String(s).padStart(2, "0")} 秒`;
}

// ------------------------------------------------- Avengers hero icons
// Self-drawn pixel-style SVG icons: representative colors and symbols only,
// no official Marvel artwork, stills, or logos.

type Hero = Catalog["heroes"][number];

export function HeroIcon({ hero, size = 40 }: { hero: Hero; size?: number }) {
  const skin = "#f0c297";
  const common = (
    <>
      <rect x="0" y="0" width="40" height="40" fill={hero.color} />
      <rect x="11" y="10" width="18" height="18" fill={skin} />
      <rect x="15" y="18" width="3" height="3" fill="#15151d" />
      <rect x="22" y="18" width="3" height="3" fill="#15151d" />
      <rect x="17" y="24" width="6" height="2" fill="#9c5a3c" />
      <rect x="8" y="30" width="24" height="10" fill={hero.color} />
    </>
  );
  const art: Record<string, React.ReactNode> = {
    ironman: (
      <>
        <rect x="0" y="0" width="40" height="40" fill="#7a1f1f" />
        <rect x="10" y="6" width="20" height="24" fill="#c0392b" />
        <rect x="13" y="9" width="14" height="18" fill="#f2c94c" />
        <rect x="15" y="16" width="4" height="3" fill="#8fd8e8" />
        <rect x="21" y="16" width="4" height="3" fill="#8fd8e8" />
        <rect x="17" y="24" width="6" height="2" fill="#7a1f1f" />
        <rect x="8" y="30" width="24" height="10" fill="#c0392b" />
        <circle cx="20" cy="35" r="3.5" fill="#8fd8e8" />
      </>
    ),
    captain: (
      <>
        {common}
        <rect x="10" y="6" width="20" height="12" fill="#2456a6" />
        <text x="20" y="16" textAnchor="middle" fontSize="11" fontWeight="800" fill="#e8eefc">A</text>
        <rect x="8" y="32" width="24" height="3" fill="#e8eefc" />
        <rect x="8" y="36" width="24" height="3" fill="#c0392b" />
        <circle cx="20" cy="35" r="4" fill="#2456a6" stroke="#e8eefc" strokeWidth="1.6" />
      </>
    ),
    thor: (
      <>
        {common}
        <rect x="8" y="8" width="5" height="20" fill="#e8c88a" />
        <rect x="27" y="8" width="5" height="20" fill="#e8c88a" />
        <rect x="11" y="5" width="18" height="7" fill="#93a4c8" />
        <rect x="4" y="4" width="7" height="4" fill="#cfd6e4" />
        <rect x="29" y="4" width="7" height="4" fill="#cfd6e4" />
        <path d="M22 30 L17 37 L20 37 L18 40 L25 34 L21.5 34 L24 30 Z" fill="#ffd23c" />
      </>
    ),
    hulk: (
      <>
        <rect x="0" y="0" width="40" height="40" fill="#1d4d26" />
        <rect x="9" y="8" width="22" height="22" fill="#3f9e4d" />
        <rect x="9" y="8" width="22" height="6" fill="#15151d" />
        <rect x="13" y="18" width="5" height="3" fill="#e8eefc" />
        <rect x="22" y="18" width="5" height="3" fill="#e8eefc" />
        <rect x="14" y="25" width="12" height="3" fill="#e8eefc" />
        <rect x="6" y="30" width="28" height="10" fill="#3f9e4d" />
      </>
    ),
    widow: (
      <>
        {common}
        <rect x="7" y="6" width="26" height="10" fill="#a61e1e" />
        <rect x="7" y="6" width="6" height="24" fill="#a61e1e" />
        <rect x="27" y="6" width="6" height="24" fill="#a61e1e" />
        <path d="M16 31 L24 31 L20 35 Z M16 39 L24 39 L20 35 Z" fill="#ff5252" />
      </>
    ),
    hawkeye: (
      <>
        {common}
        <rect x="10" y="7" width="20" height="13" fill="#5b3a8e" />
        <rect x="14" y="16" width="5" height="3" fill="#e8eefc" />
        <rect x="21" y="16" width="5" height="3" fill="#e8eefc" />
        <path d="M30 28 Q36 34 30 40" stroke="#c3a6ff" strokeWidth="2.4" fill="none" />
        <line x1="30" y1="28" x2="30" y2="40" stroke="#e8eefc" strokeWidth="1.2" />
      </>
    ),
    strange: (
      <>
        {common}
        <rect x="10" y="6" width="20" height="7" fill="#2b2b33" />
        <rect x="15" y="24" width="10" height="5" fill="#2b2b33" />
        <rect x="6" y="29" width="28" height="11" fill="#8e2f2f" />
        <circle cx="20" cy="34" r="4" fill="none" stroke="#f2c94c" strokeWidth="2" />
        <circle cx="20" cy="34" r="1.6" fill="#7ee8a2" />
      </>
    ),
    witch: (
      <>
        {common}
        <rect x="7" y="8" width="6" height="22" fill="#7a3b21" />
        <rect x="27" y="8" width="6" height="22" fill="#7a3b21" />
        <path d="M11 5 L16 12 L20 8 L24 12 L29 5 L28 16 L12 16 Z" fill="#a61e4d" />
        <circle cx="12" cy="35" r="3" fill="#ff8fb3" />
        <circle cx="28" cy="35" r="3" fill="#ff8fb3" />
      </>
    ),
    spiderman: (
      <>
        <rect x="0" y="0" width="40" height="40" fill="#7a1f1f" />
        <rect x="10" y="6" width="20" height="24" fill="#c22f2f" />
        <path d="M10 12 H30 M10 20 H30 M15 6 V30 M25 6 V30 M10 6 L30 30 M30 6 L10 30" stroke="#5c1414" strokeWidth="1.2" />
        <path d="M13 16 L18 15 L17 20 L13 19 Z" fill="#e8eefc" />
        <path d="M27 16 L22 15 L23 20 L27 19 Z" fill="#e8eefc" />
        <rect x="8" y="30" width="24" height="10" fill="#2456a6" />
        <circle cx="20" cy="35" r="2.6" fill="#15151d" />
      </>
    ),
    panther: (
      <>
        <rect x="0" y="0" width="40" height="40" fill="#26262f" />
        <rect x="10" y="8" width="20" height="22" fill="#15151d" />
        <path d="M11 9 L14 3 L17 9 Z M23 9 L26 3 L29 9 Z" fill="#15151d" />
        <path d="M13 17 L18 16 L17 20 L13 19 Z" fill="#cfd6e4" />
        <path d="M27 17 L22 16 L23 20 L27 19 Z" fill="#cfd6e4" />
        <path d="M13 31 Q20 36 27 31" stroke="#cfd6e4" strokeWidth="2" fill="none" />
        <rect x="8" y="33" width="24" height="7" fill="#15151d" />
      </>
    ),
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      shapeRendering="crispEdges"
      className="pixelated shrink-0 rounded border-2 border-black"
      role="img"
      aria-label={`${hero.name}小圖示`}
    >
      {art[hero.id] ?? common}
    </svg>
  );
}

/** Active hero + star-crew skill factors, mirroring server caps. */
export function heroFactors(state: State, catalog?: Catalog) {
  const has = (id: string) => state.temporaryCrew.some((h) => h.heroId === id);
  const crew = catalog ? crewSkillEffects(state, catalog) : null;
  return {
    speedFactor: (has("ironman") ? 1.25 : 1) * (crew?.navigationSpeed ?? 1),
    plantFactor: Math.min(2.2, (has("strange") ? 2 : 1) * (has("witch") ? 1.8 : 1)) *
      (1 + (crew?.botanyGrowth ?? 0)),
    moraleBonus: Math.min(25, (has("captain") ? 15 : 0) + (has("spiderman") ? 12 : 0) + (has("witch") ? 5 : 0)) +
      (crew ? crew.leadershipMorale + crew.performanceMorale : 0),
    explorationBonus: Math.min(0.65,
      Math.min(0.5, (has("hulk") ? 0.2 : 0) + (has("hawkeye") ? 0.3 : 0)) +
      (crew?.explorationBonus ?? 0)),
    answerDiscount: 1 - (1 - (has("widow") ? 0.5 : 0)) * (1 - (crew?.communicationDiscount ?? 0)),
    researchDiscount: Math.min(0.4, (has("panther") ? 0.25 : 0) + (crew?.researchDiscount ?? 0)),
  };
}

const COST_LABELS: Record<string, string> = {
  food: "食物", water: "飲用水", oxygen: "氧氣", fuel: "燃料", parts: "零件", seeds: "種子",
};
export const costText = (cost: Record<string, number>) =>
  Object.entries(cost).map(([k, v]) => `${COST_LABELS[k] ?? k} ${v}`).join("＋");

// ------------------------------------------------------------- slitherlink

// Edge ids match the server: horizontal (r,c) -> r*n+c (r 0..n, c 0..n-1);
// vertical (r,c) -> n*(n+1)+r*(n+1)+c (r 0..n-1, c 0..n).
function cellEdges(n: number, r: number, c: number): number[] {
  return [r * n + c, (r + 1) * n + c, n * (n + 1) + r * (n + 1) + c, n * (n + 1) + r * (n + 1) + c + 1];
}
function edgeEnds(n: number, e: number): [number, number] {
  if (e < n * (n + 1)) {
    const r = Math.floor(e / n);
    const c = e % n;
    return [r * (n + 1) + c, r * (n + 1) + c + 1];
  }
  const v = e - n * (n + 1);
  const r = Math.floor(v / (n + 1));
  const c = v % (n + 1);
  return [r * (n + 1) + c, (r + 1) * (n + 1) + c];
}
function isSingleLoop(n: number, lineEdges: number[]): boolean {
  if (lineEdges.length < 4) return false;
  const adj = new Map<number, number[]>();
  for (const e of lineEdges) {
    const [a, b] = edgeEnds(n, e);
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a)!.push(e);
    adj.get(b)!.push(e);
  }
  for (const es of adj.values()) if (es.length !== 2) return false;
  const seen = new Set<number>();
  let cur: number | undefined = lineEdges[0];
  while (cur !== undefined && !seen.has(cur)) {
    seen.add(cur);
    const [a, b] = edgeEnds(n, cur);
    const nextA = adj.get(a)!.find((x) => x !== cur);
    const nextB = adj.get(b)!.find((x) => x !== cur);
    cur = nextA !== undefined && !seen.has(nextA) ? nextA : nextB;
  }
  return seen.size === lineEdges.length;
}

type Reward = { food: number; water: number; parts: number; seeds: number };
function rewardFor(catalog: Catalog, size: number, timely: boolean, hints: number, heroBonus = 0): Reward {
  const base = catalog.explorationRewards.find((r) => r.size === size) ??
    catalog.explorationRewards[1] ?? { food: 40, water: 50, parts: 8, seeds: 1 };
  const factor = (timely ? 1 : 0.5) * Math.max(0.5, 1 - hints * 0.1);
  const boosted = 1 + heroBonus;
  return {
    food: Math.round(Math.max(1, Math.round(base.food * factor)) * boosted),
    water: Math.round(Math.max(1, Math.round(base.water * factor)) * boosted),
    parts: Math.round(Math.max(1, Math.round(base.parts * factor)) * boosted),
    seeds: Math.max(Math.max(1, Math.round(base.seeds * factor)), Math.round(Math.max(1, Math.round(base.seeds * factor)) * boosted)),
  };
}
const rewardText = (r: Reward) => `食物 +${r.food}・水 +${r.water}・零件 +${r.parts}・種子 +${r.seeds}`;

function SlitherlinkBoard(props: {
  task: Task;
  catalog: Catalog;
  state: State;
  nowMs: number;
  onNotice: (msg: string) => void;
}) {
  const { task, catalog, state, nowMs } = props;
  const n = task.size ?? 7;
  const edgeTotal = 2 * n * (n + 1);
  const storageKey = `slitherlink-${task.id}`;
  const [edges, setEdges] = useState<number[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? "null") as number[] | null;
      if (Array.isArray(saved) && saved.length === edgeTotal) return saved;
    } catch {
      /* fresh board */
    }
    return new Array<number>(edgeTotal).fill(0);
  });
  const [history, setHistory] = useState<number[][]>([]);
  const [mode, setMode] = useState<"line" | "x">("line");
  const [checkMsg, setCheckMsg] = useState("");
  const [highlight, setHighlight] = useState(-1);
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  const [successOpen, setSuccessOpen] = useState(false);
  const successShownRef = useRef(false);
  const manualRef = useRef(true);
  const [confirmReveal, setConfirmReveal] = useState(false);
  const [solution, setSolution] = useState<number[] | null>(null);
  const [showSolution, setShowSolution] = useState(true);
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["mission"] });

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(edges));
    } catch {
      /* storage unavailable */
    }
  }, [edges, storageKey]);

  // Hint results are shown in the fixed status slot above the board, so
  // their panel notice is suppressed to avoid showing the same text twice.
  const quietNoticeRef = useRef(false);
  const mut = useMutation({
    mutationFn: async (fn: () => Promise<{ message: string }>) => await fn(),
    onSuccess: (r) => {
      if (!quietNoticeRef.current) props.onNotice(r.message);
      quietNoticeRef.current = false;
      invalidate();
    },
    onError: (e) => {
      quietNoticeRef.current = false;
      props.onNotice(friendlyError(e));
    },
    onSettled: invalidate,
  });

  const lineEdges = useMemo(
    () => edges.map((v, i) => (v === 1 ? i : -1)).filter((i) => i >= 0),
    [edges],
  );
  // Dynamic answer price: the server computes it from board size, reward
  // tier, hints, and how close the current loop is to the solution (the
  // solution itself never reaches the client before payment). Debounced
  // so tapping edges doesn't spam quote requests.
  const [debouncedEdges, setDebouncedEdges] = useState<number[]>(lineEdges);
  useEffect(() => {
    const to = setTimeout(() => setDebouncedEdges(lineEdges), 500);
    return () => clearTimeout(to);
  }, [lineEdges]);
  const quote = useQuery({
    queryKey: ["answerQuote", task.id, debouncedEdges.join(",")],
    queryFn: () => api.quoteAnswerCost({ taskId: task.id, edges: debouncedEdges }),
    enabled: !task.answerRevealed,
    staleTime: 30_000,
    // Keep showing the last quoted price while the next quote loads, so
    // the status line text doesn't flicker as edges are tapped.
    placeholderData: keepPreviousData,
  });
  // The pay-to-reveal confirmation lives below the board (see render):
  // opening it must never push the board down mid-game, so bring it into
  // view explicitly instead.
  const revealPanelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!confirmReveal) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    revealPanelRef.current?.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
  }, [confirmReveal]);
  const revealMut = useMutation({
    mutationFn: async () => await api.revealAnswer({ taskId: task.id, edges: lineEdges }),
    onSuccess: (r) => {
      setSolution(r.solution);
      setShowSolution(true);
      setConfirmReveal(false);
      props.onNotice(r.message);
      invalidate();
    },
    onError: (e) => props.onNotice(friendlyError(e, "看答案失敗，請再試一次。")),
    onSettled: invalidate,
  });
  // Already paid on an earlier visit: fetch the solution again for free.
  useEffect(() => {
    if (task.answerRevealed && solution === null && !revealMut.isPending) {
      revealMut.mutate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [task.answerRevealed]);

  const clueStats = useMemo(() => {
    let satisfied = 0;
    let total = 0;
    let violated = 0;
    const cellState: ("ok" | "bad" | "open" | "none")[] = [];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const clue = task.clues[r * n + c] ?? -1;
        if (clue < 0) {
          cellState.push("none");
          continue;
        }
        total++;
        const ce = cellEdges(n, r, c);
        const lines = ce.filter((e) => edges[e] === 1).length;
        const unk = ce.filter((e) => edges[e] === 0).length;
        if (lines === clue && unk === 0) {
          satisfied++;
          cellState.push("ok");
        } else if (lines > clue || lines + unk < clue) {
          violated++;
          cellState.push("bad");
        } else cellState.push("open");
      }
    }
    // Vertex degrees: >2 is a branch (error), ==1 is a dangling end.
    const degree = new Map<number, number>();
    for (const e of lineEdges) {
      const [a, b] = edgeEnds(n, e);
      degree.set(a, (degree.get(a) ?? 0) + 1);
      degree.set(b, (degree.get(b) ?? 0) + 1);
    }
    let branch = 0;
    let dangling = 0;
    for (const d of degree.values()) {
      if (d > 2) branch++;
      else if (d === 1) dangling++;
    }
    const cluesOk = task.clues.every((clue, i) => {
      if (clue < 0) return true;
      const r = Math.floor(i / n);
      const c = i % n;
      return cellEdges(n, r, c).filter((e) => edges[e] === 1).length === clue;
    });
    const solved = cluesOk && isSingleLoop(n, lineEdges);
    return { satisfied, total, violated, branch, dangling, solved, cellState };
  }, [edges, lineEdges, n, task.clues]);

  const applyEdges = (next: number[], manual = true) => {
    manualRef.current = manual;
    setHistory((h) => [...h.slice(-99), edges]);
    setEdges(next);
    setHighlight(-1);
    // Status slot returns to the answer price once play resumes; the
    // slot height is fixed either way, so the board never moves.
    setCheckMsg("");
  };
  const tapEdge = (e: number, forceX = false) => {
    const cur = edges[e] ?? 0;
    const wantX = forceX || mode === "x";
    const nextVal = wantX ? (cur === 2 ? 0 : 2) : cur === 1 ? 0 : 1;
    const next = edges.slice();
    next[e] = nextVal;
    applyEdges(next);
  };

  const cell = 44;
  const pad = 24;
  const view = pad * 2 + n * cell;
  const edgeGeom = (e: number) => {
    if (e < n * (n + 1)) {
      const r = Math.floor(e / n);
      const c = e % n;
      return { x1: pad + c * cell, y1: pad + r * cell, x2: pad + (c + 1) * cell, y2: pad + r * cell };
    }
    const v = e - n * (n + 1);
    const r = Math.floor(v / (n + 1));
    const c = v % (n + 1);
    return { x1: pad + c * cell, y1: pad + r * cell, x2: pad + c * cell, y2: pad + (r + 1) * cell };
  };

  const heroBonus = heroFactors(state, catalog).explorationBonus;
  const reward = rewardFor(catalog, n, task.timelyLocked, task.hintsUsed, heroBonus);
  const elapsedMs = task.startedAt ? nowMs - task.startedAt : 0;

  // Fixed-height layout above the board: header lines, toolbar grid and
  // the status slot all keep the same height while playing, so tapping
  // edges (price updates, solved toggling, hint/check messages) only
  // changes text — the board and the claim button never jump up/down.
  // Manual solve -> immediate success popup with reward details. The
  // popup is a fixed overlay, so the board/claim button never move.
  // One-key answer fill does not pop it (not a manual solve).
  useEffect(() => {
    if (clueStats.solved && manualRef.current && !successShownRef.current) {
      successShownRef.current = true;
      setSuccessOpen(true);
    }
    if (!clueStats.solved) {
      successShownRef.current = false;
      setSuccessOpen(false);
    }
  }, [clueStats.solved]);

  const toolBtn = "block-btn h-11 w-full min-w-0 overflow-hidden px-2 text-sm whitespace-nowrap";
  return (
    <div>
      <div className="flex flex-col items-start gap-1.5 text-sm">
        <span className={`rounded border-2 px-2 py-0.5 font-bold whitespace-nowrap ${task.timelyLocked ? "border-[var(--accent)] text-[var(--accent)]" : "border-[var(--gold)] text-[var(--gold)]"}`}>
          {task.timelyLocked ? "⚡ 即時探險加成（完整物資）" : "🕐 延後探險，物資減少（減半）"}
        </span>
        <span className="pixel-font tabular-nums">{n}×{n} 數迴・已用 {fmtCountdown(elapsedMs)}</span>
        <p className="h-5 overflow-hidden whitespace-nowrap text-[var(--dim)]">
          完成可得：{task.hintsUsed > 0 ? `提示獎勵 -${Math.min(50, task.hintsUsed * 10)}%` : "未用提示"}
          {heroBonus > 0 ? `・英雄加成 +${Math.round(heroBonus * 100)}%` : ""}
        </p>
        <div className="grid w-full grid-cols-2 gap-x-3 tabular-nums sm:grid-cols-4" aria-label={`完成可得：${rewardText(reward)}`}>
          <span className="h-5 whitespace-nowrap">食物 <strong className="text-[var(--accent)]">+{reward.food}</strong></span>
          <span className="h-5 whitespace-nowrap">水 <strong className="text-[var(--accent)]">+{reward.water}</strong></span>
          <span className="h-5 whitespace-nowrap">零件 <strong className="text-[var(--accent)]">+{reward.parts}</strong></span>
          <span className="h-5 whitespace-nowrap">種子 <strong className="text-[var(--accent)]">+{reward.seeds}</strong></span>
        </div>
      </div>

      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <button
          type="button"
          aria-pressed={mode === "line"}
          className={`${toolBtn} ${mode === "line" ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface2)]"}`}
          onClick={() => setMode("line")}
        >
          ✏️ 畫線模式
        </button>
        <button
          type="button"
          aria-pressed={mode === "x"}
          className={`${toolBtn} ${mode === "x" ? "bg-[var(--gold)] text-black" : "bg-[var(--surface2)]"}`}
          onClick={() => setMode("x")}
        >
          ✕ 標記模式
        </button>
        <button
          type="button"
          disabled={history.length === 0}
          className={`${toolBtn} bg-[var(--surface2)]`}
          onClick={() => {
            const prev = history[history.length - 1];
            if (prev) {
              setEdges(prev);
              setHistory(history.slice(0, -1));
              setCheckMsg("");
            }
          }}
        >
          ↩ 復原
        </button>
        <button
          type="button"
          className={`${toolBtn} bg-[var(--surface2)]`}
          onClick={() => applyEdges(new Array<number>(edgeTotal).fill(0))}
        >
          清除全部
        </button>
        <button
          type="button"
          className={`${toolBtn} bg-[var(--surface2)]`}
          onClick={() =>
            setCheckMsg(
              clueStats.solved
                ? `✅ 解謎成功！可領獎勵：${rewardText(reward)}。按下方「送出領獎」換獎。`
                : `已完成 ${clueStats.satisfied}/${clueStats.total} 個數字` +
                    (clueStats.violated > 0 ? `・不可能達成 ${clueStats.violated} 個（紅色）` : "") +
                    (clueStats.branch > 0 ? `・分支點 ${clueStats.branch} 個` : "") +
                    (clueStats.dangling > 0 ? `・未接端點 ${clueStats.dangling} 個` : "") +
                    (clueStats.violated === 0 && clueStats.branch === 0 && clueStats.dangling === 0
                      ? "，迴路尚未接成單一迴路"
                      : "") +
                    "。",
            )
          }
        >
          🔍 檢查進度
        </button>
        <button
          type="button"
          disabled={mut.isPending}
          aria-label="提示（獎勵 -10%）"
          className={`${toolBtn} bg-[var(--surface2)]`}
          onClick={() => {
            quietNoticeRef.current = true;
            mut.mutate(async () => {
              const r = await api.hintExploration({ taskId: task.id, edges: lineEdges });
              const next = edges.slice();
              next[r.edgeId] = r.shouldBeLine ? 1 : 2;
              setHistory((h) => [...h.slice(-99), edges]);
              setEdges(next);
              setHighlight(r.edgeId);
              setCheckMsg(r.message);
              return r;
            });
          }}
        >
          💡 提示（-10%）
        </button>
        {!task.answerRevealed ? (
          <button
            type="button"
            aria-expanded={confirmReveal}
            aria-label={`看答案（付物資${quote.data ? `：${costText(quote.data.cost)}` : ""}）`}
            className={`${toolBtn} bg-[var(--gold)] text-black`}
            onClick={() => setConfirmReveal((v) => !v)}
          >
            👁 看答案
          </button>
        ) : (
          <>
            <button
              type="button"
              aria-pressed={showSolution}
              aria-label={`答案${showSolution ? "顯示中" : "已隱藏"}（已付${task.answerCostPaid ? costText(task.answerCostPaid) : "物資"}）`}
              className={`${toolBtn} bg-[var(--gold)] text-black`}
              onClick={() => setShowSolution((v) => !v)}
            >
              👁 答案{showSolution ? "顯示中" : "已隱藏"}
            </button>
            <button
              type="button"
              disabled={!solution}
              className={`${toolBtn} bg-[var(--surface2)]`}
              onClick={() => {
                if (!solution) return;
                const sol = new Set(solution);
                applyEdges(Array.from({ length: edgeTotal }, (_, e) => (sol.has(e) ? 1 : 2)), false);
                setCheckMsg("已填入答案迴路，確認後按「送出領獎」。");
              }}
            >
              ✍️ 一鍵填入答案
            </button>
          </>
        )}
      </div>

      {/* Status slot: always rendered at the same height. Solved banner,
          check/hint messages and the answer price share it, so none of
          them can push the board or the claim button around. */}
      <div
        role="status"
        className={`mt-2 flex h-12 items-center justify-center rounded border-2 px-3 text-center text-sm font-bold ${
          clueStats.solved
            ? "border-[var(--accent)] text-[var(--accent)]"
            : checkMsg
              ? "border-[var(--gold)] text-[var(--gold)]"
              : "border-[var(--border)] text-[var(--dim)]"
        }`}
      >
        <p className="line-clamp-2 leading-5">
          {clueStats.solved
            ? `🎉 解謎成功！可領獎勵：${rewardText(reward)}（按下方「送出領獎」）`
            : checkMsg
              ? checkMsg
              : `進度 ${clueStats.satisfied}/${clueStats.total} 數字完成${clueStats.violated > 0 ? `・${clueStats.violated} 個不可能達成（紅色）` : ""}${clueStats.branch > 0 ? `・分支 ${clueStats.branch}` : ""}${clueStats.dangling > 0 ? `・未接端點 ${clueStats.dangling}` : ""}・${!task.answerRevealed ? `看答案 ${quote.data ? costText(quote.data.cost) : "計算中…"}` : "答案已揭曉"}`}
        </p>
      </div>

      <div className="mx-auto mt-2 aspect-square w-full max-w-[480px]">
        <svg
          viewBox={`0 0 ${view} ${view}`}
          className="block h-full w-full rounded border-[3px] border-black bg-[#0a1128]"
          role="img"
          aria-label={`${task.sourceName} ${n}×${n} 數迴棋盤`}
        >
          {/* clues */}
          {task.clues.map((clue, i) => {
            if (clue < 0) return null;
            const r = Math.floor(i / n);
            const c = i % n;
            const st = clueStats.cellState[i];
            return (
              <text
                key={`clue-${i}`}
                x={pad + (c + 0.5) * cell}
                y={pad + (r + 0.5) * cell}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={21}
                fontWeight={700}
                fill={st === "ok" ? "#5fc94e" : st === "bad" ? "#ff5252" : "#e8eefc"}
              >
                {clue}
              </text>
            );
          })}
          {/* paid answer overlay: faint gold loop under the player's lines */}
          {showSolution && solution && solution.map((e) => {
            const g = edgeGeom(e);
            return (
              <line
                key={`sol-${e}`}
                x1={g.x1} y1={g.y1} x2={g.x2} y2={g.y2}
                stroke="#f2c94c"
                strokeOpacity={0.45}
                strokeWidth={10}
                strokeLinecap="round"
              />
            );
          })}
          {/* drawn lines + X marks */}
          {edges.map((v, e) => {
            if (v === 0) return null;
            const g = edgeGeom(e);
            if (v === 1) {
              return (
                <line
                  key={`line-${e}`}
                  x1={g.x1} y1={g.y1} x2={g.x2} y2={g.y2}
                  stroke={highlight === e ? "#f2c94c" : "#5fc94e"}
                  strokeWidth={highlight === e ? 8 : 5.5}
                  strokeLinecap="round"
                />
              );
            }
            const mx = (g.x1 + g.x2) / 2;
            const my = (g.y1 + g.y2) / 2;
            const d = 6;
            return (
              <g key={`x-${e}`} stroke={highlight === e ? "#f2c94c" : "#ff8a3c"} strokeWidth={3} strokeLinecap="round">
                <line x1={mx - d} y1={my - d} x2={mx + d} y2={my + d} />
                <line x1={mx - d} y1={my + d} x2={mx + d} y2={my - d} />
              </g>
            );
          })}
          {/* dots */}
          {Array.from({ length: (n + 1) * (n + 1) }, (_, i) => {
            const r = Math.floor(i / (n + 1));
            const c = i % (n + 1);
            return <circle key={`dot-${i}`} cx={pad + c * cell} cy={pad + r * cell} r={3.6} fill="#93a4c8" />;
          })}
          {/* touch targets: shortened so corners stay unambiguous */}
          {edges.map((_, e) => {
            const g = edgeGeom(e);
            const inset = 0.28;
            const x1 = g.x1 + (g.x2 - g.x1) * inset;
            const y1 = g.y1 + (g.y2 - g.y1) * inset;
            const x2 = g.x1 + (g.x2 - g.x1) * (1 - inset);
            const y2 = g.y1 + (g.y2 - g.y1) * (1 - inset);
            const horiz = e < n * (n + 1);
            const r = horiz ? Math.floor(e / n) : Math.floor((e - n * (n + 1)) / (n + 1));
            const c = horiz ? e % n : (e - n * (n + 1)) % (n + 1);
            return (
              <line
                key={`hit-${e}`}
                x1={x1} y1={y1} x2={x2} y2={y2}
                stroke="transparent"
                strokeWidth={24}
                style={{ cursor: "pointer", touchAction: "manipulation" }}
                role="button"
                aria-label={`${horiz ? "水平" : "垂直"}邊 第${r + 1}列第${c + 1}行`}
                onClick={() => tapEdge(e)}
                onContextMenu={(ev) => {
                  ev.preventDefault();
                  tapEdge(e, true);
                }}
              />
            );
          })}
        </svg>
      </div>

      {successOpen && clueStats.solved && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4" role="dialog" aria-modal="true" aria-label="數迴解謎成功，可領獎勵">
          <div className="block-panel w-full max-w-sm border-[var(--accent)] p-4 text-center">
            <p className="text-5xl" aria-hidden>🎉</p>
            <h3 className="pixel-font mt-1 text-xl font-bold text-[var(--accent)]">解謎成功！</h3>
            <p className="mt-1 text-sm">
              {task.sourceName}數迴（{n}×{n}）手動完成
              {task.hintsUsed > 0 ? `（使用 ${task.hintsUsed} 次提示）` : "（未用提示）"}
              {task.timelyLocked ? "・即時探險完整獎勵" : "・延後探險減半獎勵"}
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2 text-sm" aria-label={`可領獎勵：${rewardText(reward)}`}>
              <span className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2 py-1.5">食物 <strong className="text-[var(--accent)]">+{reward.food}</strong></span>
              <span className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2 py-1.5">飲用水 <strong className="text-[var(--accent)]">+{reward.water}</strong></span>
              <span className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2 py-1.5">零件 <strong className="text-[var(--accent)]">+{reward.parts}</strong></span>
              <span className="rounded border-2 border-[var(--border)] bg-[var(--surface2)] px-2 py-1.5">種子 <strong className="text-[var(--accent)]">+{reward.seeds}</strong></span>
            </div>
            <button
              type="button"
              disabled={mut.isPending}
              aria-label={`解謎成功，立即領獎，領取 ${rewardText(reward)}`}
              className="block-btn mt-3 min-h-12 w-full bg-[var(--accent)] px-6 py-3 text-base text-[var(--on-accent)]"
              onClick={() => {
                setSuccessOpen(false);
                mut.mutate(async () => {
                  const r = await api.submitExploration({ taskId: task.id, edges: lineEdges });
                  try { localStorage.removeItem(storageKey); } catch { /* ignore */ }
                  return r;
                });
              }}
            >
              🏆 立即領獎（換物資）
            </button>
            <button
              type="button"
              aria-label="稍後領獎，查看棋盤"
              className="block-btn mt-2 min-h-11 w-full bg-[var(--surface2)] px-6 py-2 text-sm"
              onClick={() => setSuccessOpen(false)}
            >
              稍後領獎，查看棋盤
            </button>
          </div>
        </div>
      )}

      {/* Claim area: fixed heights in every state (unsolved / solved /
          abandon-confirm), so the button never moves while playing. */}
      <div className="mt-2 grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={mut.isPending || !clueStats.solved}
          aria-label={clueStats.solved ? `送出領獎，領取 ${rewardText(reward)}` : "送出領獎（完成迴路後可領）"}
          className={`block-btn col-span-2 h-12 w-full overflow-hidden px-5 text-base whitespace-nowrap ${clueStats.solved ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface2)]"}`}
          onClick={() =>
            mut.mutate(async () => {
              const r = await api.submitExploration({ taskId: task.id, edges: lineEdges });
              try {
                localStorage.removeItem(storageKey);
              } catch {
                /* ignore */
              }
              return r;
            })
          }
        >
          🏆 送出領獎
        </button>
        {!confirmAbandon ? (
          <button
            type="button"
            className="block-btn col-span-2 h-11 w-full overflow-hidden px-4 text-sm whitespace-nowrap bg-[var(--surface2)]"
            onClick={() => setConfirmAbandon(true)}
          >
            放棄本次探險，返回軌道
          </button>
        ) : (
          <>
            <button
              type="button"
              disabled={mut.isPending}
              aria-label="確定放棄（任務保留）"
              className="block-btn h-11 w-full min-w-0 overflow-hidden px-2 text-sm whitespace-nowrap bg-[var(--red)] text-white"
              onClick={() => {
                setConfirmAbandon(false);
                mut.mutate(async () => {
                  const r = await api.abandonExploration({ taskId: task.id });
                  try {
                    localStorage.removeItem(storageKey);
                  } catch {
                    /* ignore */
                  }
                  return r;
                });
              }}
            >
              確定放棄
            </button>
            <button
              type="button"
              className="block-btn h-11 w-full min-w-0 overflow-hidden px-2 text-sm whitespace-nowrap bg-[var(--surface2)]"
              onClick={() => setConfirmAbandon(false)}
            >
              繼續解謎
            </button>
          </>
        )}
      </div>
      {/* Pay-to-reveal confirmation below the board: opening/closing it
          only moves content further down the page, never the board. */}
      {!task.answerRevealed && confirmReveal && (
        <div ref={revealPanelRef} className="mt-2 scroll-mt-3 rounded border-2 border-[var(--gold)] bg-[var(--bg)] p-3 text-sm" role="group" aria-label="確認付物資看答案">
          <p className="font-bold text-[var(--gold)]">👁 付物資看答案</p>
          {quote.isPending ? (
            <p className="mt-1">正在依棋盤尺寸與目前進度計算所需物資…</p>
          ) : quote.error ? (
            <p className="mt-1 font-bold text-[var(--red)]">價格計算失敗，請稍後再試。</p>
          ) : quote.data ? (
            <>
              <p className="mt-1">
                所需物資：<strong>{costText(quote.data.cost)}</strong>
                （{n}×{n} 棋盤、{task.timelyLocked ? "完整獎勵" : "延後減半獎勵"}、目前完成進度約 {Math.round(quote.data.progressRatio * 100)}%
                {task.hintsUsed > 0 ? `、已用 ${task.hintsUsed} 次提示` : ""}
                {heroFactors(state, catalog).answerDiscount > 0 ? "、黑寡婦情報半價" : ""}；解得越多價格越低）
              </p>
              <p className="mt-1 text-[var(--dim)]">
                目前存量：食物 {Math.floor(state.resources.food ?? 0)}・飲用水 {Math.floor(state.resources.water ?? 0)}・零件 {Math.floor(state.resources.parts ?? 0)}。
                付款後解答會以淡色線條疊在棋盤上，也可一鍵填入，照著完成仍可領獎；同一題只扣一次。
              </p>
              {!quote.data.canAfford && (
                <p className="mt-1 font-bold text-[var(--red)]" role="alert">
                  物資不足：{quote.data.missing}。不會扣除任何物資；先解一部分降低價格，或補充物資後再看。
                </p>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!quote.data.canAfford || revealMut.isPending}
                  className="block-btn bg-[var(--gold)] px-4 py-2 text-black"
                  onClick={() => revealMut.mutate()}
                >
                  確認付{costText(quote.data.cost)}看答案
                </button>
                <button
                  type="button"
                  className="block-btn bg-[var(--surface2)] px-4 py-2"
                  onClick={() => setConfirmReveal(false)}
                >
                  取消，自己解
                </button>
              </div>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}

function HeroOfferCard(props: {
  task: Task;
  state: State;
  catalog: Catalog;
  onNotice: (msg: string) => void;
}) {
  const { task, state, catalog } = props;
  const offer = task.heroOffer;
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["mission"] });
  const mut = useMutation({
    mutationFn: async (fn: () => Promise<{ message: string }>) => await fn(),
    onSuccess: (r) => {
      props.onNotice(r.message);
      invalidate();
    },
    onError: (e) => props.onNotice(friendlyError(e)),
    onSettled: invalidate,
  });
  if (!offer) return null;
  const hero = catalog.heroes.find((h) => h.id === offer.heroId);
  if (!hero) return null;
  if (offer.status === "invited") {
    return (
      <p className="mt-2 flex items-center gap-2 text-sm font-bold text-[var(--accent)]">
        <HeroIcon hero={hero} size={28} /> {hero.name}已加入船員（船艙可看剩餘停留時間）
      </p>
    );
  }
  if (offer.status === "declined") {
    return (
      <p className="mt-2 flex items-center gap-2 text-sm text-[var(--dim)]">
        <HeroIcon hero={hero} size={28} /> 已婉拒{hero.name}的加入邀請
      </p>
    );
  }
  const aboard = state.temporaryCrew.some((h) => h.heroId === hero.id);
  const berthsFull = state.temporaryCrew.length >= catalog.maxTemporaryCrew;
  const missing = Object.entries(offer.inviteCost)
    .filter(([k, v]) => (state.resources[k] ?? 0) < v)
    .map(([k, v]) => `${COST_LABELS[k] ?? k}需要 ${v}，目前 ${Math.floor(state.resources[k] ?? 0)}`);
  const stayRealHours = (offer.stayDays * 86400) / state.speed / 3600;
  return (
    <div className="mt-2 rounded border-2 border-[var(--gold)] bg-[var(--bg)] p-3" role="group" aria-label={`英雄遭遇：${hero.name}`}>
      <div className="flex items-start gap-3">
        <HeroIcon hero={hero} size={52} />
        <div className="min-w-0 flex-1">
          <p className="font-bold">
            🦸 英雄遭遇：{hero.name}
            <span className="ml-2 text-sm text-[var(--gold)]">{hero.title}</span>
          </p>
          <p className="text-sm text-[var(--dim)]">{hero.desc}</p>
          <p className="mt-1 text-sm">
            能力：<strong className="text-[var(--accent)]">{hero.ability}</strong>
          </p>
          <p className="text-sm">
            邀請物資：<strong>{costText(offer.inviteCost)}</strong>（涵蓋停留期間所需，不另扣每日消耗）・
            停留 {offer.stayDays} 個遊戲日（依目前 {state.speed}x 倍率約 {stayRealHours >= 1 ? `${stayRealHours.toFixed(1)} 小時` : `${Math.round(stayRealHours * 60)} 分鐘`}真實時間，離線也計時，期滿自動離開）
          </p>
          <p className="text-xs text-[var(--dim)]">
            邀請機會會隨這個探險任務暫存：超過 1 小時沒回應也不會消失、不會卡住航行；任務完成或移除時機會才結束。
          </p>
          {missing.length > 0 && (
            <p className="mt-1 text-sm font-bold text-[var(--red)]" role="alert">
              物資不足：{missing.join("；")}。邀請機會仍保留，補充物資後再邀請。
            </p>
          )}
          {aboard && <p className="mt-1 text-sm font-bold text-[var(--gold)]">{hero.name}已經在船上了。</p>}
          {berthsFull && !aboard && (
            <p className="mt-1 text-sm font-bold text-[var(--gold)]">
              臨時船員艙位已滿（最多 {catalog.maxTemporaryCrew} 位），等一位英雄離開後再邀請。
            </p>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={mut.isPending || missing.length > 0 || aboard || berthsFull}
              aria-label={`邀請${hero.name}上船`}
              className="block-btn bg-[var(--gold)] px-4 py-2 text-black"
              onClick={() => mut.mutate(async () => await api.inviteHero({ taskId: task.id }))}
            >
              🦸 邀請{hero.name}上船（{costText(offer.inviteCost)}）
            </button>
            <button
              type="button"
              disabled={mut.isPending}
              aria-label={`婉拒${hero.name}`}
              className="block-btn bg-[var(--surface2)] px-4 py-2"
              onClick={() => mut.mutate(async () => await api.declineHero({ taskId: task.id }))}
            >
              婉拒
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ExplorationPanel(props: { state: State; catalog: Catalog; nowMs: number; fuelInfo: Data["fuelInfo"] }) {
  const { state, catalog, nowMs, fuelInfo } = props;
  const [notice, setNotice] = useState("");
  const [sizeByTask, setSizeByTask] = useState<Record<string, number>>({});
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["mission"] });
  const mut = useMutation({
    mutationFn: async (fn: () => Promise<{ message: string }>) => await fn(),
    onSuccess: (r) => {
      setNotice(r.message);
      invalidate();
    },
    onError: (e) => setNotice(friendlyError(e)),
    onSettled: invalidate,
  });

  const scanPowerCost = crewSkillEffects(state, catalog).scanPowerCost;
  const tasks = state.explorationTasks;
  const active = tasks.find((t) => t.status === "active");
  const offered = tasks
    .filter((t) => t.status === "offered")
    .sort((a, b) => {
      const aQ = nowMs > a.deadlineAt ? 1 : 0;
      const bQ = nowMs > b.deadlineAt ? 1 : 0;
      return aQ - bQ || a.createdAt - b.createdAt;
    });
  const queuedCount = offered.filter((t) => nowMs > t.deadlineAt).length;

  return (
    <section aria-label="探險任務：數迴解謎" className="block-panel mt-3 p-3">
      <h2 className="pixel-font text-lg font-bold">🔭 AI 掃描與附近探測・探險任務（數迴解謎）</h2>
      <p className="mt-0.5 flex h-5 items-center gap-3 overflow-hidden text-sm whitespace-nowrap">
        {queuedCount > 0 && <span className="font-bold text-[var(--gold)]">待處理 {queuedCount} 個</span>}
        {state.explorationSolvedCount > 0 && (
          <span className="text-[var(--dim)]">已完成 {state.explorationSolvedCount} 次探險</span>
        )}
        {queuedCount === 0 && state.explorationSolvedCount === 0 && (
          <span className="text-[var(--dim)]">降落小行星／小星球後在此解謎領物資</span>
        )}
      </p>
      <p className="mt-1 text-sm text-[var(--dim)]">
        原本的「AI 掃描新行星」與「AI 附近探測」已整合為同一項：手動按一次掃描（耗電力 {scanPowerCost}、通訊技能折抵、冷卻 15 分鐘）同時
        <strong className="text-[var(--text)]">① 發現新行星並加入地圖「已探險清單」</strong>（目前 {state.exploredBodies.length} 個天體，隨機風格、點清單可放大看地表）＋
        <strong className="text-[var(--text)]">② 依目前位置與航向列出附近小行星／小星球候選清單</strong>，你選一個才偏航前往。每 3–6 小時自動探測只更新候選清單，不會自動發現新行星。
        <strong className="text-[var(--accent)]">偵測後 1 小時內降落探險</strong>完成數迴可得完整物資＋燃料原料；
        超過 1 小時，任務存入<strong className="text-[var(--gold)]">待處理清單</strong>，之後再玩、物資減半。候選天體 6 小時後飛離探測範圍。
        降落依距離扣引擎燃料：目前可用 <strong className="text-[var(--text)]">{Math.floor(fuelInfo.availableUnits)} 單位</strong>，
        約可探險 <strong className="text-[var(--text)]">{fuelInfo.explorationTrips} 次</strong>。
        航行不會因等待探險而停下（危險小行星事件另行處理、逾時自動繞過）。
      </p>
      <div className="mt-2 rounded border-2 border-[var(--border)] bg-[var(--surface2)] p-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="pixel-font font-bold">🛰 附近可探險天體清單</h3>
          <span className="text-xs text-[var(--dim)]">
            {state.nearbyCandidates.length > 0
              ? `掃到 ${state.nearbyCandidates.length} 個候選・下次自動探測約 ${fmtClock(state.nextExplorationAt)}`
              : `目前沒有候選・下次自動探測約 ${fmtClock(state.nextExplorationAt)}`}
          </span>
          <button
            type="button"
            disabled={mut.isPending || (state.resources.power ?? 0) < scanPowerCost}
            aria-label={`AI 掃描與附近探測：發現新行星＋列出附近可探險天體（耗電力 ${scanPowerCost}）`}
            className="block-btn ml-auto bg-[var(--gold)] px-3 py-1.5 text-sm text-black"
            onClick={() => mut.mutate(async () => await api.scanNearby({}))}
          >
            🔭 AI 掃描與附近探測（電力 -{scanPowerCost}）
          </button>
        </div>
        {state.nearbyCandidates.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--dim)]">
            附近暫時沒有可探險的小行星／小星球。下次自動探測約 {fmtClock(state.nextExplorationAt)}，
            或按上方按鈕立即手動掃描（同時發現新行星＋刷新附近候選，耗電力 {scanPowerCost}，冷卻 15 分鐘）。
          </p>
        ) : (
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {state.nearbyCandidates.map((c) => {
              const timely = nowMs <= c.detectedAt + 3600_000;
              const hero = c.heroOffer ? catalog.heroes.find((h) => h.id === c.heroOffer!.heroId) : undefined;
              const landingFuel = Math.max(1, Math.round(c.fuelCost * (1 - crewSkillEffects(state, catalog).navigationFuelDiscount)));
              const canAffordFuel = fuelInfo.availableUnits >= landingFuel;
              return (
                <div key={c.id} className={`rounded border-2 p-2.5 ${timely ? "border-[var(--accent)]" : "border-[var(--gold)]"} bg-[var(--bg)]`}>
                  <p className="font-bold">
                    {c.sourceKind === "planet" ? "🪐" : "☄️"} {c.sourceName}
                  </p>
                  <ul className="mt-1 space-y-0.5 text-sm text-[var(--dim)]">
                    <li>距離：{c.bearing}約 {c.distanceKm.toLocaleString()} km</li>
                    <li>類型：{c.typeHint}（剪影，降落後揭曉風格）</li>
                    <li>預估資源：<span className="text-[var(--text)]">{c.estResource}</span></li>
                    <li>探險難度：{c.difficulty}・降落耗燃料 <strong className={canAffordFuel ? "text-[var(--accent)]" : "text-[var(--red)]"}>{landingFuel} 單位</strong>（導航技能折抵）</li>
                    <li>
                      {timely
                        ? `⚡ 即時加成：剩 ${fmtCountdown(c.detectedAt + 3600_000 - nowMs)} 降落得完整物資`
                        : "🕐 已逾即時窗口：選擇後存入待處理，物資減半"}
                      ・{fmtCountdown(c.expiresAt - nowMs)} 後飛離
                    </li>
                    {hero && <li className="font-bold text-[var(--gold)]">🦸 {hero.name}訊號在此，探險可邀請上船</li>}
                    {!canAffordFuel && <li className="font-bold text-[var(--red)]">燃料不足以降落（可用 {Math.floor(fuelInfo.availableUnits)}），先精煉／充電／補給</li>}
                  </ul>
                  <button
                    type="button"
                    disabled={mut.isPending}
                    aria-label={`選擇偏航探險 ${c.sourceName}`}
                    className="block-btn mt-2 w-full bg-[var(--accent)] px-3 py-2 text-sm text-[var(--on-accent)]"
                    onClick={() => mut.mutate(async () => await api.chooseNearby({ candidateId: c.id }))}
                  >
                    🧭 偏航前往探險
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        數迴規則：點格線的邊畫線，把所有線連成<strong className="text-[var(--text)]">一條不交叉、不分支的迴路</strong>；
        格內數字 = 該格四邊被迴路包圍的邊數。用 ✕ 模式標記確定不畫的邊（電腦右鍵也可放 ✕）。
        解不開時可<strong className="text-[var(--gold)]">付動態計算的物資看答案</strong>（解得越多越便宜，同一題只扣一次）。
        探險遭遇也可能遇到<strong className="text-[var(--gold)]">復仇者聯盟英雄</strong>，付物資邀請上船當臨時船員，能力真的生效，停留期滿自動離開。
      </p>
      {!active && notice && (
        <p className="mt-2 rounded border-2 border-[var(--accent)] bg-[var(--surface2)] px-3 py-2 text-sm font-bold" role="status">
          {notice}
        </p>
      )}

      {tasks.length === 0 && (
        <p className="mt-3 rounded border-2 border-dashed border-[var(--border)] px-3 py-3 text-sm text-[var(--dim)]">
          目前沒有已選擇的探險任務。從上方附近清單選一個天體偏航前往，或等下次自動探測（約 {fmtClock(state.nextExplorationAt)}）。
        </p>
      )}

      {active && (
        <div className="mt-3 rounded border-2 border-[var(--accent)] bg-[var(--surface2)] p-3">
          <h3 className="pixel-font font-bold">
            {active.sourceKind === "planet" ? "🪐" : "☄️"} 探險中：{active.sourceName}
          </h3>
          {active.bodyStyle && (
            <p className="mt-1 rounded border-2 border-[var(--accent)] bg-[var(--bg)] px-3 py-2 text-sm">
              <span className="mr-2 inline-block h-4 w-4 rounded-full border-2 border-black align-middle" style={{ background: active.bodyColor ?? "#888" }} aria-hidden />
              風格揭曉：<strong className="text-[var(--accent)]">{catalog.planetStyles.find((s) => s.id === active.bodyStyle)?.name ?? active.bodyStyle}</strong>
              {active.bodyDiameterKm ? `・直徑約 ${active.bodyDiameterKm.toLocaleString()} km` : ""}
              {active.bodyResource ? `・富含${active.bodyResource}` : ""}
              {active.bodyDesc ? `。${active.bodyDesc}` : ""}
              <span className="text-[var(--dim)]"> 已加入地圖「已探險清單」。</span>
            </p>
          )}
          <div className="mt-2">
            <SlitherlinkBoard task={active} catalog={catalog} state={state} nowMs={nowMs} onNotice={setNotice} />
            <HeroOfferCard task={active} state={state} catalog={catalog} onNotice={setNotice} />
          </div>
        </div>
      )}
      {active && notice && (
        <p className="mt-2 rounded border-2 border-[var(--accent)] bg-[var(--surface2)] px-3 py-2 text-sm font-bold" role="status">
          {notice}
        </p>
      )}

      {offered.length > 0 && (
        <div className="mt-3 space-y-2">
          <h3 className="pixel-font font-bold">{queuedCount > 0 ? "待處理／可降落的探險任務" : "可降落的探險任務"}</h3>
          {offered.map((task) => {
            const queued = nowMs > task.deadlineAt;
            const size = sizeByTask[task.id] ?? 7;
            const reward = rewardFor(catalog, size, !queued, 0, heroFactors(state, catalog).explorationBonus);
            return (
              <div
                key={task.id}
                className={`rounded border-2 p-3 ${queued ? "border-[var(--gold)]" : "border-[var(--accent)]"} bg-[var(--surface2)]`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-bold">
                    {task.sourceKind === "planet" ? "🪐" : "☄️"} {task.sourceName}
                  </p>
                  {queued ? (
                    <span className="rounded border-2 border-[var(--gold)] px-2 py-0.5 text-xs font-bold text-[var(--gold)]">
                      🕐 待處理・延後探險，物資減少（減半）
                    </span>
                  ) : (
                    <span className="rounded border-2 border-[var(--accent)] px-2 py-0.5 text-xs font-bold text-[var(--accent)]">
                      ⚡ 即時探險加成：剩 {fmtCountdown(task.deadlineAt - nowMs)} 降落得完整物資
                    </span>
                  )}
                  <span className="text-xs text-[var(--dim)]">
                    發現於 {fmtClock(task.createdAt)}・尚未探險（剪影，降落後揭曉風格）
                    {task.distanceKm ? `・${task.bearing ?? ""}約 ${task.distanceKm.toLocaleString()} km` : ""}
                    {task.difficulty ? `・難度${task.difficulty}` : ""}
                    {task.estResource ? `・預估${task.estResource}` : ""}
                    ・降落耗燃料 {task.fuelCost ?? 15} 單位（可用 {Math.floor(fuelInfo.availableUnits)}）
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="text-sm text-[var(--dim)]">數迴尺寸：</span>
                  {[5, 7, 10].map((s) => (
                    <button
                      key={s}
                      type="button"
                      aria-label={`${task.sourceName} 選擇 ${s}×${s}`}
                      aria-pressed={size === s}
                      className={`block-btn px-3 py-1 text-sm ${size === s ? "bg-[var(--gold)] text-black" : "bg-[var(--bg)]"}`}
                      onClick={() => setSizeByTask((m) => ({ ...m, [task.id]: s }))}
                    >
                      {s}×{s}
                    </button>
                  ))}
                  <span className="text-sm">獎勵預覽：{rewardText(reward)}</span>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={mut.isPending || !!active || fuelInfo.availableUnits < (task.fuelCost ?? 15)}
                    aria-label={`降落探險 ${task.sourceName}（耗燃料 ${task.fuelCost ?? 15} 單位）`}
                    className="block-btn bg-[var(--accent)] px-4 py-2 text-[var(--on-accent)]"
                    onClick={() =>
                      mut.mutate(async () => await api.startExploration({ taskId: task.id, size }))
                    }
                  >
                    🚀 降落探險（{size}×{size} 數迴・燃料 -{task.fuelCost ?? 15}）
                  </button>
                  {fuelInfo.availableUnits < (task.fuelCost ?? 15) && (
                    <span className="self-center text-xs font-bold text-[var(--red)]">
                      燃料不足：先在休息室精煉原料／等太陽能充電，或呼叫補給
                    </span>
                  )}
                  {!queued && (
                    <button
                      type="button"
                      disabled={mut.isPending}
                      className="block-btn bg-[var(--bg)] px-3 py-2 text-sm"
                      onClick={() => mut.mutate(async () => await api.deferExploration({ taskId: task.id }))}
                    >
                      稍後再說（存入待處理，物資減半）
                    </button>
                  )}
                  {queued && (
                    <button
                      type="button"
                      disabled={mut.isPending}
                      className="block-btn bg-[var(--bg)] px-3 py-2 text-sm text-[var(--red)]"
                      onClick={() => mut.mutate(async () => await api.dismissExploration({ taskId: task.id }))}
                    >
                      移除此任務
                    </button>
                  )}
                  {!!active && <span className="self-center text-xs text-[var(--dim)]">先完成進行中的探險</span>}
                </div>
                <HeroOfferCard task={task} state={state} catalog={catalog} onNotice={setNotice} />
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

// -------------------------------------------------------------- greenhouse

const STAGE_LABELS = ["種子", "發芽", "幼苗", "植株", "成熟・可收成"];

export function GreenhousePanel(props: {
  state: State;
  catalog: Catalog;
  nowMs: number;
  fetchedAt: number;
  readOnly?: boolean;
}) {
  const { state, catalog, nowMs, fetchedAt } = props;
  const readOnly = props.readOnly ?? false;
  const [notice, setNotice] = useState("");
  const [selectedCrop, setSelectedCrop] = useState("lettuce");
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["mission"] });
  const mut = useMutation({
    mutationFn: async (fn: () => Promise<{ message: string }>) => await fn(),
    onSuccess: (r) => {
      setNotice(r.message);
      invalidate();
    },
    onError: (e) => setNotice(friendlyError(e)),
    onSettled: invalidate,
  });

  const engine = catalog.engines.find((e) => e.id === state.engineId);
  const beta = engine ? Math.min(engine.speedKmS / 299792.458, 0.999) : 0;
  const dilation = Math.sqrt(1 - beta * beta);
  const hasGreenhouse = state.tech.includes("greenhouse");
  // Crew game-seconds gained per real second, mirroring the server.
  const heroPlant = heroFactors(state, catalog).plantFactor;
  const botanyYield = crewSkillEffects(state, catalog).botanyYield;
  const growthPerRealSec = state.speed * dilation * (hasGreenhouse ? 1.5 : 1) * heroPlant;
  const elapsedRealSec = Math.max(0, (nowMs - fetchedAt) / 1000);

  const seeds = Math.floor(state.resources.seeds ?? 0);
  const water = Math.floor(state.resources.water ?? 0);
  const parts = Math.floor(state.resources.parts ?? 0);
  const crop = catalog.crops.find((c) => c.id === selectedCrop) ?? catalog.crops[0]!;
  const canAfford =
    seeds >= crop.seedCost && water >= crop.waterCost && parts >= crop.partsCost;

  return (
    <section id="greenhouse-panel" aria-label="船艙溫室：種植食物植物" className="block-panel mt-3 scroll-mt-3 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="pixel-font text-lg font-bold">🌿 船艙溫室：種植食物</h2>
        <span className="text-xs text-[var(--dim)]">
          {hasGreenhouse ? "太空溫室已研發：成長 1.5 倍、收成 +25%" : "研發「太空溫室」後成長 1.5 倍、收成 +25%"}
          {heroPlant > 1 && `・英雄魔法與種植技能加速成長 ×${heroPlant.toFixed(2)}`}
          {state.harvestCount > 0 && `・已收成 ${state.harvestCount} 次`}
        </span>
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        種子 {seeds} 包・飲用水 {water} 公升・零件 {parts} 單位。植物隨遊戲時間長大（離線也繼續），
        圖示會從種子 🌰 → 發芽 🌱 → 幼苗 🌿 → 植株 → 成樹／結果；成熟後收成食物，番茄與果樹可多次收成。
        {readOnly && "（朋友觀看模式：只能看植物長大，不能種植或收成。）"}
      </p>
      {notice && (
        <p className="mt-2 rounded border-2 border-[var(--accent)] bg-[var(--surface2)] px-3 py-2 text-sm font-bold" role="status">
          {notice}
        </p>
      )}

      <h3 className="pixel-font mt-3 font-bold">選擇作物</h3>
      <div className="mt-1 grid grid-cols-2 gap-2 lg:grid-cols-4">
        {catalog.crops.map((c) => (
          <button
            key={c.id}
            type="button"
            aria-pressed={selectedCrop === c.id}
            aria-label={`選擇作物 ${c.name}`}
            className={`block-btn p-2 text-left ${selectedCrop === c.id ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface2)]"}`}
            onClick={() => setSelectedCrop(c.id)}
          >
            <span className="block text-2xl" aria-hidden>{c.stageIcons[4]}</span>
            <span className="block font-bold">{c.name}</span>
            <span className="block text-xs opacity-85">
              {c.growDays} 遊戲日成熟{c.regrowDays > 0 ? `，之後每 ${c.regrowDays} 天再收` : ""}・食物 +{c.foodYield}
            </span>
            <span className="block text-xs opacity-85">
              成本：種子 {c.seedCost} 包・水 {c.waterCost} 公升{c.partsCost > 0 ? `・零件 ${c.partsCost}` : ""}
            </span>
            <span className="mt-0.5 block text-xs opacity-75">{c.desc}</span>
          </button>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={readOnly || mut.isPending || parts < 10}
          className="block-btn bg-[var(--surface2)] px-3 py-1.5 text-sm"
          onClick={() => mut.mutate(async () => await api.exchangeSeeds({}))}
        >
          零件 -10 換種子 +1 包
        </button>
        {!canAfford && (
          <span className="text-sm font-bold text-[var(--red)]">
            資源不足以種植{crop.name}（需種子 {crop.seedCost} 包・水 {crop.waterCost} 公升
            {crop.partsCost > 0 ? `・零件 ${crop.partsCost}` : ""}）
          </span>
        )}
      </div>

      <h3 className="pixel-font mt-3 font-bold">種植格（{state.greenhouse.plots.length} 格）</h3>
      <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {state.greenhouse.plots.map((plant, i) => {
          if (!plant) {
            return (
              <div key={i} className="flex flex-col items-center rounded border-2 border-dashed border-[var(--border)] bg-[var(--surface2)] px-2 py-3 text-center">
                <span className="text-3xl opacity-40" aria-hidden>🕳️</span>
                <p className="mt-1 text-sm text-[var(--dim)]">第 {i + 1} 格・空</p>
                <button
                  type="button"
                  disabled={readOnly || mut.isPending || !canAfford}
                  aria-label={`在第 ${i + 1} 格種植${crop.name}`}
                  className="block-btn mt-2 bg-[var(--accent)] px-3 py-1.5 text-sm text-[var(--on-accent)]"
                  onClick={() =>
                    mut.mutate(async () => await api.plantCrop({ plotIndex: i, cropId: crop.id }))
                  }
                >
                  🌰 種植{crop.name}
                </button>
              </div>
            );
          }
          const c = catalog.crops.find((x) => x.id === plant.cropId) ?? crop;
          const matureSec = c.growDays * 86400;
          const growth = Math.min(
            matureSec * 1.5,
            plant.growthSec + elapsedRealSec * growthPerRealSec,
          );
          const mature = growth >= matureSec;
          const progress = Math.min(1, growth / matureSec);
          const stage = mature
            ? 4
            : progress < 0.08
              ? 0
              : progress < 0.28
                ? 1
                : progress < 0.55
                  ? 2
                  : 3;
          const cycleProgress =
            c.regrowDays > 0 && plant.harvestCount > 0
              ? Math.min(1, Math.max(0, (growth - (matureSec - c.regrowDays * 86400)) / (c.regrowDays * 86400)))
              : progress;
          const remainingGameSec = Math.max(0, matureSec - growth);
          const etaRealSec = growthPerRealSec > 0 ? remainingGameSec / growthPerRealSec : 0;
          const stageLabel =
            mature && c.id === "appleTree" ? "成樹・結果可收成" : STAGE_LABELS[stage];
          return (
            <div
              key={i}
              className={`flex flex-col items-center rounded border-2 px-2 py-3 text-center ${
                mature ? "border-[var(--accent)] bg-[var(--surface2)]" : "border-[var(--border)] bg-[var(--surface2)]"
              }`}
            >
              <div className="relative flex h-16 items-end justify-center" aria-hidden>
                <span
                  style={{ fontSize: 24 + stage * 8, lineHeight: 1, transition: "font-size 0.6s ease" }}
                  className={mature ? "blink" : undefined}
                >
                  {c.stageIcons[stage]}
                </span>
                {mature && c.id === "appleTree" && (
                  <span className="absolute -right-4 top-0 text-xl">🍎</span>
                )}
              </div>
              <p className="mt-1 font-bold">
                {c.name} <span className="text-sm text-[var(--gold)]">{stageLabel}</span>
              </p>
              <p className="text-xs text-[var(--dim)]">
                第 {i + 1} 格・種於 {fmtClock(plant.plantedAt)}
                {plant.harvestCount > 0 && `・已收成 ${plant.harvestCount} 次`}
              </p>
              <div
                className="mt-1.5 h-3 w-full overflow-hidden rounded border-2 border-black bg-[var(--bg)]"
                role="progressbar"
                aria-valuenow={Math.round(cycleProgress * 100)}
                aria-valuemax={100}
                aria-label={`${c.name}成長進度`}
              >
                <div
                  className="h-full transition-all"
                  style={{ width: `${cycleProgress * 100}%`, background: mature ? "var(--accent)" : "var(--gold)" }}
                />
              </div>
              <p className="pixel-font mt-0.5 text-xs">
                成長 {Math.round(cycleProgress * 100)}%
                {mature
                  ? "・可收成！"
                  : `・約 ${(remainingGameSec / 86400).toFixed(1)} 遊戲日後收成（真實約 ${fmtDuration(etaRealSec)}，${fmtClock(nowMs + etaRealSec * 1000)}）`}
              </p>
              <div className="mt-2 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  disabled={readOnly || mut.isPending || !mature}
                  aria-label={`收成第 ${i + 1} 格的${c.name}`}
                  className="block-btn bg-[var(--gold)] px-3 py-1.5 text-sm text-black"
                  onClick={() => mut.mutate(async () => await api.harvestCrop({ plotIndex: i }))}
                >
                  🧺 收成（食物 +{Math.round(c.foodYield * (hasGreenhouse ? 1.25 : 1) * (1 + botanyYield))}）
                </button>
                <button
                  type="button"
                  disabled={readOnly || mut.isPending}
                  aria-label={`移除第 ${i + 1} 格的${c.name}`}
                  className="block-btn bg-[var(--bg)] px-2.5 py-1.5 text-xs text-[var(--red)]"
                  onClick={() => mut.mutate(async () => await api.clearPlot({ plotIndex: i }))}
                >
                  移除
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
