// Finds the written lines in a photo of a list. No text reading: it looks for
// clumps of ink that sit side by side and draws one box around each clump.
// Both functions take an ImageData; transparent pixels are ignored.

// Where the paper is, so chairs, railings and table tops aren't read as writing.
// Takes the biggest evenly coloured patch (plus any patches of the same shade,
// for lined paper) with the holes filled in. Returns a test for "is
// this pixel on the paper?", or null if no sheet stands out.
function findPaper(img) {
  const { width: W, height: H, data } = img;
  const k = Math.ceil(Math.max(W, H) / 320);
  const w = Math.floor(W / k), h = Math.floor(H / k);
  const rgb = new Float32Array(w * h * 3), label = new Int32Array(w * h);
  let total = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let ok = true;
      for (let dy = 0; dy < k; dy++)
        for (let dx = 0; dx < k; dx++) {
          const p = ((y * k + dy) * W + x * k + dx) * 4;
          if (data[p + 3] < 255) ok = false;
          for (let c = 0; c < 3; c++) rgb[i * 3 + c] += data[p + c] / (k * k);
        }
      if (ok) total++; else label[i] = -1;
    }

  const near = (i, j) =>
    Math.abs(rgb[i * 3] - rgb[j * 3]) <= 7 &&
    Math.abs(rgb[i * 3 + 1] - rgb[j * 3 + 1]) <= 7 &&
    Math.abs(rgb[i * 3 + 2] - rgb[j * 3 + 2]) <= 7;
  const patches = [], stack = [];
  for (let s = 0; s < w * h; s++) {
    if (label[s]) continue;
    const patch = { n: 0, mean: [0, 0, 0], cells: [] };
    label[s] = patches.length + 1;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop(), x = i % w;
      patch.n++;
      patch.cells.push(i);
      for (let c = 0; c < 3; c++) patch.mean[c] += rgb[i * 3 + c];
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= w * h || label[j] || !near(i, j)) continue;
        label[j] = label[s];
        stack.push(j);
      }
    }
    patch.mean = patch.mean.map(v => v / patch.n);
    patches.push(patch);
  }
  const main = patches.reduce((a, b) => (b.n > a.n ? b : a), patches[0]);
  if (!main || main.n < total * 0.2 || Math.max(...main.mean) < 80) return null;

  const on = new Uint8Array(w * h);
  for (const p of patches)
    if (p === main || (p.n > total * 0.01 && p.mean.every((v, c) => Math.abs(v - main.mean[c]) < 14)))
      for (const i of p.cells) on[i] = 1;

  // Grow or shrink the area by d cells. Beyond the photo counts as "no change".
  const spread = (from, value, d) => {
    let cur = from;
    for (let n = 0; n < d; n++) {
      const next = cur.slice();
      for (let i = 0; i < w * h; i++) {
        if (cur[i] === value) continue;
        const x = i % w;
        if ((x > 0 && cur[i - 1] === value) || (x < w - 1 && cur[i + 1] === value) ||
            (i >= w && cur[i - w] === value) || (i + w < w * h && cur[i + w] === value)) next[i] = value;
      }
      cur = next;
    }
    return cur;
  };

  // Bridge thin gaps (ruled lines), then fill the holes the writing left.
  const closed = spread(on, 1, 2);
  const outside = new Uint8Array(w * h);
  const visit = i => { if (!closed[i] && !outside[i]) { outside[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { visit(x); visit((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { visit(y * w); visit(y * w + w - 1); }
  while (stack.length) {
    const i = stack.pop(), x = i % w;
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i + w < w * h) visit(i + w);
  }

  // Stay a little inside the edge, which otherwise looks like a pen stroke.
  const inside = spread(outside.map(v => 1 - v), 0, 2 + Math.max(2, Math.round(w * 0.01)));
  return (x, y) => inside[Math.min(h - 1, Math.floor(y / k)) * w + Math.min(w - 1, Math.floor(x / k))] === 1;
}

// Ink = noticeably darker than the paper around it (copes with shadows).
// Pencil is often faint, so a clearly dark spot also pulls in the paler stroke
// joined to it. Paler marks with no dark spot are treated as paper grain.
function inkMask(img) {
  const { width: W, height: H, data } = img;
  const gray = new Uint8Array(W * H), valid = new Uint8Array(W * H);
  for (let i = 0, p = 0; i < W * H; i++, p += 4) {
    if (data[p + 3] < 255) continue;
    valid[i] = 1;
    gray[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  }
  const S = W + 1;
  const sum = new Float64Array(S * (H + 1)), cnt = new Int32Array(S * (H + 1));
  for (let y = 0; y < H; y++) {
    let rs = 0, rc = 0;
    for (let x = 0; x < W; x++) {
      const i = y * W + x, k = (y + 1) * S + x + 1;
      rs += gray[i]; rc += valid[i];
      sum[k] = sum[k - S] + rs;
      cnt[k] = cnt[k - S] + rc;
    }
  }
  const r = Math.max(8, Math.round(Math.max(W, H) / 50));
  const ink = new Uint8Array(W * H), faint = new Uint8Array(W * H);
  const seeds = [];
  const onPaper = findPaper(img);
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!valid[i] || (onPaper && !onPaper(x, y))) continue;
      const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1);
      const n = cnt[y1 * S + x1] - cnt[y0 * S + x1] - cnt[y1 * S + x0] + cnt[y0 * S + x0];
      const mean = (sum[y1 * S + x1] - sum[y0 * S + x1] - sum[y1 * S + x0] + sum[y0 * S + x0]) / n;
      if (mean <= 80) continue;
      if (gray[i] < mean * 0.92 && mean - gray[i] > 10) faint[i] = 1;
      if (gray[i] < mean * 0.85 && mean - gray[i] > 18) { ink[i] = 1; seeds.push(i); }
    }
  }
  while (seeds.length) {
    const i = seeds.pop(), x = i % W;
    for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, i - W, i + W])
      if (j >= 0 && j < W * H && faint[j] && !ink[j]) { ink[j] = 1; seeds.push(j); }
  }
  ink.onPaper = onPaper;
  return ink;
}

// How far the writing is tilted, in radians (positive = runs downhill).
function estimateSkew(img) {
  const { width: W, height: H } = img;
  const ink = inkMask(img);
  const pts = [];
  for (let y = 0; y < H; y += 2)
    for (let x = 0; x < W; x += 2)
      if (ink[y * W + x]) pts.push(x, y);
  let best = 0, bestScore = 0;
  for (let deg = -12; deg <= 12; deg += 0.5) {
    const t = Math.tan(deg * Math.PI / 180);
    const hist = new Float64Array(H * 2);
    for (let i = 0; i < pts.length; i += 2)
      hist[Math.round((pts[i + 1] - pts[i] * t) / 3) + (H >> 1)]++;
    let score = 0;
    for (const v of hist) score += v * v;
    if (score > bestScore) { bestScore = score; best = deg; }
  }
  return best * Math.PI / 180;
}

// Erase long straight strokes: ruled lines, margin lines, paper edges.
function eraseLongRuns(ink, W, H) {
  const erase = [];
  const scan = (outer, inner, at, max) => {
    for (let a = 0; a < outer; a++) {
      let start = 0;
      for (let b = 0; b <= inner; b++) {
        if (b < inner && ink[at(a, b)]) continue;
        if (b - start > max) for (let c = start; c < b; c++) erase.push(at(a, c));
        start = b + 1;
      }
    }
  };
  scan(H, W, (y, x) => y * W + x, W * 0.09);
  scan(W, H, (x, y) => y * W + x, H * 0.12);
  for (const i of erase) ink[i] = 0;
}

// Connected blobs of ink, as bounding boxes. `edge` marks the ones that run
// up to the edge of the paper.
function blobs(ink, W, H) {
  const on = ink.onPaper, d = 8 * Math.ceil(Math.max(W, H) / 320);
  const nearEdge = (x, y) =>
    !on(Math.max(0, x - d), y) || !on(Math.min(W - 1, x + d), y) ||
    !on(x, Math.max(0, y - d)) || !on(x, Math.min(H - 1, y + d));
  const out = [], stack = [];
  for (let s = 0; s < W * H; s++) {
    if (ink[s] !== 1) continue;
    let x0 = W, x1 = 0, y0 = H, y1 = 0, area = 0, edge = false;
    stack.push(s); ink[s] = 2;
    while (stack.length) {
      const i = stack.pop(), x = i % W, y = (i - x) / W;
      area++;
      if (on && !edge && nearEdge(x, y)) edge = true;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const j = ny * W + nx;
          if (ink[j] === 1) { ink[j] = 2; stack.push(j); }
        }
    }
    out.push({ x0, y0, x1: x1 + 1, y1: y1 + 1, w: x1 - x0 + 1, h: y1 - y0 + 1, area, edge });
  }
  return out;
}

const overlapY = (a, b) => Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
const gapX = (a, b) => Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1);
const union = (a, b) => ({
  x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0),
  x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1),
});

// For a list in columns: where each later column starts. A column start has a
// blank strip before it that almost no writing crosses, and several lines of
// writing on both sides.
function findColumns(marks, W, t) {
  const cover = new Int32Array(W);
  for (const b of marks) for (let x = b.x0; x < b.x1; x++) cover[x]++;
  const left = Math.min(...marks.map(b => b.x0));
  const starts = [];
  for (let x = 0, from = -1; x < W; x++) {
    if (cover[x] <= 1) { if (from < 0) from = x; continue; }
    if (from >= 0 && x - from >= t * 0.8 && from - left >= t * 3 &&
        cover.subarray(0, from).some(v => v >= 3) && cover.subarray(x).some(v => v >= 3))
      starts.push(x);
    from = -1;
  }
  return starts;
}

// True if a and b sit in different columns.
function splitBy(starts, a, b, t) {
  const [l, r] = a.x0 < b.x0 ? [a, b] : [b, a];
  return r.x0 - l.x1 > t * 0.4 &&
    starts.some(s => l.x0 < s - t * 0.6 && r.x0 >= s - t * 0.6);
}

// Returns [{x, y, w, h}] in image pixels, roughly top to bottom.
function findLines(img) {
  const { width: W, height: H } = img;
  const ink = inkMask(img);
  eraseLongRuns(ink, W, H);
  const all = blobs(ink, W, H).filter(b =>
    b.area >= 8 && b.h < H * 0.2 && b.w < W * 0.6 &&
    b.x0 > 1 && b.y0 > 1 && b.x1 < W - 1 && b.y1 < H - 1);

  const solid = all.filter(b => b.area >= 30 && b.h >= 8).sort((a, b) => a.h - b.h);
  if (!solid.length) return [];
  let seen = solid.reduce((sum, b) => sum + b.area, 0) / 2;
  const t = solid.find(b => (seen -= b.area) <= 0).h; // typical letter height

  const usable = all.filter(b => b.h < t * 4 && !(b.h < t * 0.25 && b.w > t * 3) &&
    !(b.edge && Math.min(b.w, b.h) < t * 0.5)); // slivers of the paper's edge
  const big = usable.filter(b => b.h >= t * 0.45);
  const small = usable.filter(b => b.h < t * 0.45);

  const columns = big.length ? findColumns(big, W, t) : [];

  // Link neighbouring letters and words into lines.
  const parent = big.map((_, i) => i);
  const root = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (let i = 0; i < big.length; i++)
    for (let j = i + 1; j < big.length; j++) {
      const a = big[i], b = big[j];
      const minH = Math.min(a.h, b.h);
      if (overlapY(a, b) >= minH * 0.45 && gapX(a, b) < t * 2.2 && !splitBy(columns, a, b, t) &&
          Math.abs((a.y0 + a.y1) - (b.y0 + b.y1)) / 2 < Math.max(t, minH) * 0.9)
        parent[root(i)] = root(j);
    }
  const groups = new Map();
  big.forEach((b, i) => {
    const k = root(i), g = groups.get(k);
    groups.set(k, g ? { ...union(g, b), area: g.area + b.area } : { ...b });
  });
  let lines = [...groups.values()];

  // Dots, dashes and other crumbs join the nearest line if they're close.
  for (const s of small) {
    let near = null, best = t;
    for (const g of lines) {
      const d = Math.max(0, gapX(s, g), -overlapY(s, g));
      if (d < best && !splitBy(columns, s, g, t)) { best = d; near = g; }
    }
    if (near) Object.assign(near, union(near, s), { area: near.area + s.area });
  }

  // Merge boxes that turned out to share a line.
  for (let merged = true; merged;) {
    merged = false;
    for (let i = 0; i < lines.length; i++)
      for (let j = lines.length - 1; j > i; j--) {
        const a = lines[i], b = lines[j];
        const minH = Math.min(a.y1 - a.y0, b.y1 - b.y0);
        if (overlapY(a, b) > minH * 0.6 && gapX(a, b) < t * 2.2 && !splitBy(columns, a, b, t)) {
          lines[i] = { ...union(a, b), area: a.area + b.area };
          lines.splice(j, 1);
          merged = true;
        }
      }
  }

  const pad = Math.round(t * 0.2);
  return lines
    .filter(g => g.x1 - g.x0 >= t * 0.6 && g.y1 - g.y0 >= t * 0.6 && g.area >= t * 3)
    .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)
    .map(g => {
      const x = Math.max(0, g.x0 - pad), y = Math.max(0, g.y0 - pad);
      return { x, y, w: Math.min(W, g.x1 + pad) - x, h: Math.min(H, g.y1 + pad) - y };
    });
}
