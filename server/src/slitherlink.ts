// Slitherlink (數迴) generation + validation, implemented from the rules:
// draw one non-branching, non-crossing loop on the dot lattice; a clue in a
// cell says how many of its four sides belong to the loop.
//
// Generation: grow a random blob of cells (connected, no holes, no diagonal
// pinch points) — its boundary is a single loop. Every cell starts clued,
// then clues are removed one at a time in random order, keeping a removal
// only when a solver proves the puzzle still has exactly one solution.
// A time budget bounds generation; whatever clues remain at that point
// still guarantee a unique solution, because removals are only kept when
// uniqueness was proven.
//
// Edge ids: horizontal edge (r,c), r in 0..n, c in 0..n-1 -> r*n + c.
// Vertical edge (r,c), r in 0..n-1, c in 0..n -> n*(n+1) + r*(n+1) + c.
// Clues are row-major per cell; -1 means no clue.

export function slitherEdgeCount(n: number): number {
  return 2 * n * (n + 1);
}

export function slitherCellEdges(n: number, r: number, c: number): number[] {
  return [r * n + c, (r + 1) * n + c, n * (n + 1) + r * (n + 1) + c, n * (n + 1) + r * (n + 1) + c + 1];
}

function vertexEdges(n: number, r: number, c: number): number[] {
  const e: number[] = [];
  if (c > 0) e.push(r * n + (c - 1));
  if (c < n) e.push(r * n + c);
  if (r > 0) e.push(n * (n + 1) + (r - 1) * (n + 1) + c);
  if (r < n) e.push(n * (n + 1) + r * (n + 1) + c);
  return e;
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

/** True when the drawn edges form exactly one closed loop. */
export function isSingleLoop(n: number, lineEdges: number[]): boolean {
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

/** Server-side answer check: every clue satisfied + one single loop. */
export function validateSlitherlink(n: number, clues: number[], edges: number[]): boolean {
  const set = new Set(edges);
  if (set.size !== edges.length) return false;
  for (const e of set) if (!Number.isInteger(e) || e < 0 || e >= slitherEdgeCount(n)) return false;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const clue = clues[r * n + c] ?? -1;
      if (clue < 0) continue;
      const count = slitherCellEdges(n, r, c).filter((e) => set.has(e)).length;
      if (count !== clue) return false;
    }
  }
  return isSingleLoop(n, [...set]);
}

// ------------------------------------------------------------------ solver

// Count solutions up to `limit`. Returns exhausted=true when the node
// budget ran out before the count was proven.
function countSolutions(
  n: number,
  clues: number[],
  limit: number,
  nodeBudget: number,
): { solutions: number; exhausted: boolean } {
  const E = slitherEdgeCount(n);
  const cells: number[][] = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) cells.push(slitherCellEdges(n, r, c));
  const verts: number[][] = [];
  for (let r = 0; r <= n; r++) for (let c = 0; c <= n; c++) verts.push(vertexEdges(n, r, c));
  const edgeCells: number[][] = Array.from({ length: E }, () => []);
  cells.forEach((ce, i) => ce.forEach((e) => edgeCells[e]!.push(i)));
  const edgeVerts: number[][] = Array.from({ length: E }, () => []);
  verts.forEach((ve, i) => ve.forEach((e) => edgeVerts[e]!.push(i)));

  let nodes = 0;
  let solutions = 0;
  let exhausted = false;

  function propagate(st: number[]): boolean {
    const queue: number[] = [];
    const set = (e: number, v: number): boolean => {
      if (st[e] === v) return true;
      if (st[e] !== 0) return false;
      st[e] = v;
      queue.push(e);
      return true;
    };
    const checkCell = (i: number): boolean => {
      const clue = clues[i] ?? -1;
      if (clue < 0) return true;
      let lines = 0;
      const unk: number[] = [];
      for (const e of cells[i]!) {
        if (st[e] === 1) lines++;
        else if (st[e] === 0) unk.push(e);
      }
      if (lines > clue || lines + unk.length < clue) return false;
      if (lines === clue) {
        for (const e of unk) if (!set(e, 2)) return false;
      } else if (lines + unk.length === clue) {
        for (const e of unk) if (!set(e, 1)) return false;
      }
      return true;
    };
    const checkVert = (i: number): boolean => {
      let lines = 0;
      const unk: number[] = [];
      for (const e of verts[i]!) {
        if (st[e] === 1) lines++;
        else if (st[e] === 0) unk.push(e);
      }
      if (lines > 2) return false;
      if (lines === 2) {
        for (const e of unk) if (!set(e, 2)) return false;
      } else if (lines === 1 && unk.length === 1) {
        if (!set(unk[0]!, 1)) return false;
      } else if (lines === 0 && unk.length === 1) {
        if (!set(unk[0]!, 2)) return false;
      } else if (lines === 1 && unk.length === 0) return false;
      return true;
    };
    for (let i = 0; i < cells.length; i++) if (!checkCell(i)) return false;
    for (let i = 0; i < verts.length; i++) if (!checkVert(i)) return false;
    while (queue.length) {
      const e = queue.pop()!;
      for (const i of edgeCells[e]!) if (!checkCell(i)) return false;
      for (const i of edgeVerts[e]!) if (!checkVert(i)) return false;
    }
    return true;
  }

  function search(st: number[]): void {
    if (solutions >= limit || exhausted) return;
    if (++nodes > nodeBudget) {
      exhausted = true;
      return;
    }
    if (!propagate(st)) return;
    // Branch on the most constrained unknown edge.
    let pick = -1;
    let bestScore = -1;
    for (let e = 0; e < E; e++) {
      if (st[e] !== 0) continue;
      let score = 0;
      for (const i of edgeCells[e]!) {
        if ((clues[i] ?? -1) >= 0) {
          score += 2;
          const unk = cells[i]!.filter((x) => st[x] === 0).length;
          if (unk <= 2) score += 3;
        }
      }
      for (const i of edgeVerts[e]!) {
        if (verts[i]!.some((x) => st[x] === 1)) score += 2;
      }
      if (score > bestScore) {
        bestScore = score;
        pick = e;
      }
    }
    if (pick === -1) {
      const lines: number[] = [];
      for (let e = 0; e < E; e++) if (st[e] === 1) lines.push(e);
      if (isSingleLoop(n, lines)) solutions++;
      return;
    }
    for (const v of [1, 2]) {
      const copy = st.slice();
      copy[pick] = v;
      search(copy);
      if (solutions >= limit || exhausted) return;
    }
  }

  search(new Array<number>(E).fill(0));
  return { solutions, exhausted };
}

// --------------------------------------------------------------- generator

function hasPinch(n: number, inside: Set<number>): boolean {
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const a = inside.has(r * n + c);
      const b = inside.has(r * n + c + 1);
      const d = inside.has((r + 1) * n + c);
      const e = inside.has((r + 1) * n + c + 1);
      if (a && e && !b && !d) return true;
      if (b && d && !a && !e) return true;
    }
  }
  return false;
}

function hasHole(n: number, inside: Set<number>): boolean {
  const seen = new Set<string>();
  const stack: [number, number][] = [[-1, -1]];
  while (stack.length) {
    const [r, c] = stack.pop()!;
    const k = `${r},${c}`;
    if (seen.has(k)) continue;
    seen.add(k);
    for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nr = r + dr;
      const nc = c + dc;
      if (nr < -1 || nr > n || nc < -1 || nc > n) continue;
      if (nr >= 0 && nr < n && nc >= 0 && nc < n && inside.has(nr * n + nc)) continue;
      stack.push([nr, nc]);
    }
  }
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) if (!inside.has(r * n + c) && !seen.has(`${r},${c}`)) return true;
  return false;
}

function genBlob(n: number, rng: () => number): Set<number> {
  const inside = new Set<number>([Math.floor(rng() * n) * n + Math.floor(rng() * n)]);
  const target = Math.floor(n * n * (0.35 + rng() * 0.2));
  let guard = 0;
  while (inside.size < target && guard++ < 8000) {
    const cells = [...inside];
    const base = cells[Math.floor(rng() * cells.length)]!;
    const r = Math.floor(base / n);
    const c = base % n;
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
    const [dr, dc] = dirs[Math.floor(rng() * 4)]!;
    const nr = r + dr;
    const nc = c + dc;
    if (nr < 0 || nr >= n || nc < 0 || nc >= n) continue;
    const id = nr * n + nc;
    if (inside.has(id)) continue;
    inside.add(id);
    if (hasPinch(n, inside) || hasHole(n, inside)) inside.delete(id);
  }
  return inside;
}

export type SlitherlinkPuzzle = { size: number; clues: number[]; solution: number[] };

/**
 * Generate a fresh puzzle with a proven unique solution. `rng` returns
 * [0,1). Generation is time-bounded; clue removal stops at the budget or
 * once ~62% of clues are gone, whichever comes first.
 */
export function generateSlitherlink(n: number, rng: () => number): SlitherlinkPuzzle {
  const budgetMs = n <= 5 ? 500 : n <= 7 ? 1500 : 3000;
  const nodeBudget = n <= 5 ? 20000 : n <= 7 ? 40000 : 30000;
  const started = Date.now();

  for (let attempt = 0; attempt < 6; attempt++) {
    const inside = genBlob(n, rng);
    const solution = new Set<number>();
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const inn = inside.has(r * n + c);
        const ce = slitherCellEdges(n, r, c);
        const nb: [number, number, number][] = [
          [r - 1, c, 0],
          [r + 1, c, 1],
          [r, c - 1, 2],
          [r, c + 1, 3],
        ];
        for (const [nr, nc, side] of nb) {
          const nIn = nr >= 0 && nr < n && nc >= 0 && nc < n && inside.has(nr * n + nc);
          if (inn !== nIn) solution.add(ce[side]!);
        }
      }
    }
    if (!isSingleLoop(n, [...solution])) continue;
    const clues: number[] = [];
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++)
        clues.push(slitherCellEdges(n, r, c).filter((e) => solution.has(e)).length);

    // The fully-clued puzzle must already be unique; otherwise retry.
    const full = countSolutions(n, clues, 2, nodeBudget * 4);
    if (full.solutions !== 1 || full.exhausted) continue;

    const order = clues.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    const removeTarget = Math.floor(n * n * 0.62);
    let removed = 0;
    for (const i of order) {
      if (removed >= removeTarget || Date.now() - started > budgetMs) break;
      const saved = clues[i]!;
      clues[i] = -1;
      const r = countSolutions(n, clues, 2, nodeBudget);
      if (r.solutions === 1 && !r.exhausted) removed++;
      else clues[i] = saved;
    }
    return { size: n, clues, solution: [...solution].sort((a, b) => a - b) };
  }
  // Extremely unlikely fallback: a plain rectangular loop, fully clued.
  const inside = new Set<number>();
  for (let r = 1; r < n - 1; r++) for (let c = 1; c < n - 1; c++) inside.add(r * n + c);
  const solution = new Set<number>();
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const inn = inside.has(r * n + c);
      const ce = slitherCellEdges(n, r, c);
      const nb: [number, number, number][] = [[r - 1, c, 0], [r + 1, c, 1], [r, c - 1, 2], [r, c + 1, 3]];
      for (const [nr, nc, side] of nb) {
        const nIn = nr >= 0 && nr < n && nc >= 0 && nc < n && inside.has(nr * n + nc);
        if (inn !== nIn) solution.add(ce[side]!);
      }
    }
  }
  const clues: number[] = [];
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) clues.push(slitherCellEdges(n, r, c).filter((e) => solution.has(e)).length);
  return { size: n, clues, solution: [...solution].sort((a, b) => a - b) };
}
