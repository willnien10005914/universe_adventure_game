// Exploration-task rules (pure, so they can be unit-tested directly).
//
// Encountering an asteroid / small planet creates an exploration task with
// a 1-hour real-time window. Landing (starting the Slitherlink) inside the
// window locks the full "timely" reward; letting the window pass does not
// delete the task — it is queued as a deferred task worth about half, and
// can be played whenever the player returns. Each task pays out once.

export const EXPLORATION_WINDOW_MS = 60 * 60 * 1000; // 1 real hour to land
export const EXPLORATION_SIZES = [5, 7, 10] as const;

export type ExplorationReward = { food: number; water: number; parts: number; seeds: number };

// Full (timely-landing) reward per puzzle size. Deferred tasks get half.
export const EXPLORATION_REWARDS: Record<number, ExplorationReward> = {
  5: { food: 20, water: 25, parts: 4, seeds: 1 },
  7: { food: 40, water: 50, parts: 8, seeds: 1 },
  10: { food: 70, water: 85, parts: 14, seeds: 2 },
};

export type ExplorationTask = {
  id: string;
  sourceKind: "asteroid" | "planet";
  sourceName: string;
  createdAt: number;
  deadlineAt: number; // land by this real timestamp for the full reward
  status: "offered" | "active";
  queuedNotified: boolean; // commit log already recorded the auto-queue
  size: number | null; // chosen at landing
  clues: number[]; // empty until landing generates the puzzle
  solution: number[]; // server-only; stripped from the client response
  startedAt: number | null;
  timelyLocked: boolean; // landed inside the window
  hintsUsed: number;
  // v5: paid answer reveal (charged once per puzzle; solution is only sent
  // to the client by the reveal action after payment) and an optional
  // Avengers hero encountered at this body, invitable as temporary crew.
  answerRevealed: boolean;
  answerCostPaid: Record<string, number> | null;
  // v9 random body style, rolled at encounter time and hidden from the
  // client until landing (the map shows a silhouette before that).
  bodyStyle?: string;
  bodyColor?: string;
  bodyAccent?: string;
  bodyDiameterKm?: number;
  bodyResource?: string;
  bodyDesc?: string;
  heroOffer: {
    heroId: string;
    status: "offered" | "invited" | "declined";
    inviteCost: Record<string, number>;
    stayDays: number;
  } | null;
  // v10 nearby-scan metadata: how far the body is, which way to deviate,
  // how hard the landing is, what feedstock it likely holds, and the
  // engine-fuel units landing there will burn. Legacy tasks get defaults.
  distanceKm?: number;
  bearing?: string;
  difficulty?: string;
  estResource?: string;
  fuelCost?: number;
};

/** Derived display status: an unstarted task past its deadline is queued. */
export function explorationStatus(
  task: ExplorationTask,
  now: number,
): "timely" | "queued" | "active" {
  if (task.status === "active") return "active";
  return now <= task.deadlineAt ? "timely" : "queued";
}

/** Reward for completing a task: full when landed in time, half when
 *  deferred; each hint trims 10% (at most half). */
export function explorationReward(
  size: number,
  timely: boolean,
  hintsUsed: number,
): ExplorationReward {
  const base = EXPLORATION_REWARDS[size] ?? EXPLORATION_REWARDS[7]!;
  const factor = (timely ? 1 : 0.5) * Math.max(0.5, 1 - hintsUsed * 0.1);
  return {
    food: Math.max(1, Math.round(base.food * factor)),
    water: Math.max(1, Math.round(base.water * factor)),
    parts: Math.max(1, Math.round(base.parts * factor)),
    seeds: Math.max(1, Math.round(base.seeds * factor)),
  };
}
