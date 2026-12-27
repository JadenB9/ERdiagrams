// Arranges a diagram on a grid of cells, one element per cell, then sizes the columns and
// rows to fit. It starts from a rough breadth-first order and keeps the swaps that shorten
// lines, uncross them, or get a line off an element it runs through. The random numbers
// come from a fixed seed, so the same diagram always comes out the same way.
(function (root) {
  'use strict';

  const GAP_X = 90, GAP_Y = 70;

  function rng(seed) {
    return () => {
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // nodes: [{ id, w, h }], edges: [[idA, idB]]. Returns a Map of id -> centre { x, y }.
  function arrange(nodes, edges) {
    const n = nodes.length;
    const out = new Map();
    if (!n) return out;
    const index = new Map(nodes.map((nd, i) => [nd.id, i]));
    const links = [];
    const linkKeys = new Set();
    edges.forEach(([a, b]) => {
      const i = index.get(a), j = index.get(b);
      if (i === undefined || j === undefined || i === j) return;
      const key = Math.min(i, j) + ',' + Math.max(i, j);
      if (!linkKeys.has(key)) { linkKeys.add(key); links.push([i, j]); }
    });
    const near = nodes.map(() => []);
    links.forEach(([a, b]) => { near[a].push(b); near[b].push(a); });

    const cols = Math.max(1, Math.ceil(Math.sqrt(n * 1.9)) + (n > 3 ? 1 : 0));
    const rows = Math.max(1, Math.ceil(n / cols) + (n > 3 ? 1 : 0));
    const cx = (cols - 1) / 2, cy = (rows - 1) / 2;

    // Busiest first, then outwards through its neighbours, into the free cell nearest to them.
    const cell = new Array(n).fill(null);
    const taken = new Array(cols * rows).fill(-1);
    const byDegree = nodes.map((_, i) => i).sort((a, b) => near[b].length - near[a].length || a - b);
    const seen = new Set();
    const queue = [];
    byDegree.forEach(startNode => {
      if (!seen.has(startNode)) { seen.add(startNode); queue.push(startNode); }
      while (queue.length) {
        const i = queue.shift();
        const placed = near[i].filter(j => cell[j]);
        const tx = placed.length ? placed.reduce((s, j) => s + cell[j].x, 0) / placed.length : cx;
        const ty = placed.length ? placed.reduce((s, j) => s + cell[j].y, 0) / placed.length : cy;
        let best = -1, bestD = Infinity;
        for (let c = 0; c < taken.length; c++) {
          if (taken[c] >= 0) continue;
          const x = c % cols, y = (c / cols) | 0;
          const d = Math.hypot(x - tx, (y - ty) * 1.1) + 0.02 * Math.hypot(x - cx, y - cy);
          if (d < bestD) { bestD = d; best = c; }
        }
        taken[best] = i;
        cell[i] = { x: best % cols, y: (best / cols) | 0 };
        near[i].forEach(j => { if (!seen.has(j)) { seen.add(j); queue.push(j); } });
      }
    });

    const side = (ax, ay, bx, by, px, py) => (bx - ax) * (py - ay) - (by - ay) * (px - ax);
    const crosses = (p, q, r, s) => {
      const d1 = side(p.x, p.y, q.x, q.y, r.x, r.y), d2 = side(p.x, p.y, q.x, q.y, s.x, s.y);
      const d3 = side(r.x, r.y, s.x, s.y, p.x, p.y), d4 = side(r.x, r.y, s.x, s.y, q.x, q.y);
      return d1 * d2 < 0 && d3 * d4 < 0;
    };
    const runsThrough = (p, q, c) => {
      const dx = q.x - p.x, dy = q.y - p.y, len2 = dx * dx + dy * dy;
      const t = ((c.x - p.x) * dx + (c.y - p.y) * dy) / len2;
      if (t <= 0 || t >= 1) return false;
      return Math.hypot(p.x + t * dx - c.x, p.y + t * dy - c.y) < 0.42;
    };
    const linkCost = ([a, b]) => {
      const p = cell[a], q = cell[b];
      const dx = Math.abs(p.x - q.x), dy = Math.abs(p.y - q.y);
      let c = Math.pow(Math.hypot(dx, dy), 1.4) + (dx && dy ? 0.35 : 0);
      for (let k = 0; k < n; k++) if (k !== a && k !== b && runsThrough(p, q, cell[k])) c += 5;
      return c;
    };
    const pull = i => 0.05 * Math.hypot(cell[i].x - cx, (cell[i].y - cy) * 1.4);
    // Everything that can change when elements i and j (or an empty cell) trade places.
    const costAround = (i, j) => {
      let c = pull(i) + (j >= 0 ? pull(j) : 0);
      const mine = [], rest = [];
      links.forEach(l => ((l[0] === i || l[1] === i || l[0] === j || l[1] === j) ? mine : rest).push(l));
      mine.forEach((l, k) => {
        c += linkCost(l);
        const p = cell[l[0]], q = cell[l[1]];
        for (let m = 0; m < rest.length + k; m++) {
          const o = m < rest.length ? rest[m] : mine[m - rest.length];
          if (o[0] !== l[0] && o[0] !== l[1] && o[1] !== l[0] && o[1] !== l[1] && crosses(p, q, cell[o[0]], cell[o[1]])) c += 2.5;
        }
      });
      rest.forEach(l => {
        const p = cell[l[0]], q = cell[l[1]];
        if (runsThrough(p, q, cell[i])) c += 5;
        if (j >= 0 && runsThrough(p, q, cell[j])) c += 5;
      });
      return c;
    };

    const rand = rng(3610);
    const steps = n < 3 ? 0 : Math.min(24000, Math.round(5e7 / (links.length * 8 + n * 5)));
    for (let s = 0; s < steps; s++) {
      const heat = 2.2 * Math.pow(1 - s / steps, 2);
      const i = (rand() * n) | 0;
      // mostly short hops towards something it is joined to, sometimes anywhere
      let target;
      if (near[i].length && rand() < 0.6) {
        const o = cell[near[i][(rand() * near[i].length) | 0]];
        const x = o.x + ((rand() * 5) | 0) - 2, y = o.y + ((rand() * 5) | 0) - 2;
        if (x < 0 || y < 0 || x >= cols || y >= rows) continue;
        target = y * cols + x;
      } else target = (rand() * cols * rows) | 0;
      const from = cell[i].y * cols + cell[i].x;
      if (target === from) continue;
      const j = taken[target];
      const swap = () => {
        const a = cell[i];
        cell[i] = j >= 0 ? cell[j] : { x: target % cols, y: (target / cols) | 0 };
        if (j >= 0) cell[j] = a;
      };
      const before = costAround(i, j);
      swap();
      const change = costAround(i, j) - before;
      if (change < 0 || (heat > 0 && rand() < Math.exp(-change / heat))) { taken[target] = i; taken[from] = j; }
      else if (j >= 0) swap();
      else cell[i] = { x: from % cols, y: (from / cols) | 0 };
    }

    // Columns and rows as wide and tall as what is in them; empty ones close up.
    const colW = new Array(cols).fill(0), rowH = new Array(rows).fill(0);
    nodes.forEach((nd, i) => {
      colW[cell[i].x] = Math.max(colW[cell[i].x], nd.w);
      rowH[cell[i].y] = Math.max(rowH[cell[i].y], nd.h);
    });
    const centres = (sizes, gap) => {
      let at = 0;
      return sizes.map(s => {
        if (!s) return at;
        const c = at + s / 2;
        at += s + gap;
        return c;
      });
    };
    const xs = centres(colW, GAP_X), ys = centres(rowH, GAP_Y);
    nodes.forEach((nd, i) => out.set(nd.id, { x: xs[cell[i].x], y: ys[cell[i].y] }));
    return out;
  }

  root.ERLayout = { arrange };
})(typeof window === 'undefined' ? globalThis : window);
