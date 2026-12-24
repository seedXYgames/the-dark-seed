// Alberi procedurali: scheletro (tronco curvo con radici, branche) e fronde fotografiche. Modulo puro, deterministico.
// Ogni specie ha più individui (maturo, slanciato, vecchio o spezzato); altezza, inclinazione e tinta variano per istanza.
import { Rng } from '../core/rng';

export interface TreeArrays { pos: number[]; nor: number[]; uv: number[]; col: number[]; idx: number[] }
export const SPECIES = 6, INDIVIDUALS = 3;
/** Altezza e raggio di chioma nominali (scala 1). L'ordine è quello di `WorldModel.trees`. */
export const TREE_SIZE: { h: number; r: number }[] = [
  { h: 14.5, r: 2.5 }, { h: 12, r: 2.9 }, { h: 13.5, r: 3.0 }, { h: 12.5, r: 2.4 }, { h: 10, r: 3.0 }, { h: 9, r: 2.2 },
];
type V = [number, number, number];
const add = (a: V, b: V, k = 1): V => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const norm = (a: V): V => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

class Tree {
  a: TreeArrays = { pos: [], nor: [], uv: [], col: [], idx: [] };
  constructor(readonly r: Rng, readonly lod: 0 | 1, readonly tint: V) {}
  v(p: V, n: V, u: number, w: number, k: number, c: V = [1, 1, 1]): number {
    const a = this.a;
    a.pos.push(p[0], p[1], p[2]); a.nor.push(n[0], n[1], n[2]); a.uv.push(u, w); a.col.push(c[0] * k, c[1] * k, c[2] * k, 1);
    return a.pos.length / 3 - 1;
  }
  /** Tubo lungo una spezzata. `bark` = colonna della corteccia nell'atlante. */
  tube(pts: V[], rad: number[], bark: number, sides: number, k = 1, flare = 0): void {
    const ph = this.r.next() * 6.28, lobes = 4 + Math.floor(this.r.next() * 3);
    let prev = -1, len = this.r.next() * 3;
    for (let i = 0; i < pts.length; i++) {
      const d = norm(add(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(0, i - 1)], -1));
      const s = norm(cross(d, Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0])), t = cross(s, d);
      if (i) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
      const base = this.a.pos.length / 3;
      for (let j = 0; j <= sides; j++) {
        const f = j / sides, an = f * Math.PI * 2, c = Math.cos(an), q = Math.sin(an);
        // contrafforti delle radici: il piede si allarga a lobi
        const fl = flare ? Math.max(0, 1 - i / flare) : 0, rr = rad[i] * (1 + fl * fl * (0.55 + 0.75 * Math.max(0, Math.cos(an * lobes + ph))));
        const n: V = [s[0] * c + t[0] * q, s[1] * c + t[1] * q, s[2] * c + t[2] * q];
        this.v(add(pts[i], n, rr), n, (bark + 0.03 + 0.94 * f) * 0.125, len / 2.8, k * (1 - 0.45 * fl));
      }
      if (prev >= 0) for (let j = 0; j < sides; j++) { const p = prev + j, b = base + j; this.a.idx.push(p, b, p + 1, p + 1, b, b + 1); }
      prev = base;
    }
  }
  /** Fronda: striscia a tenda lungo il ramo, con la punta che ricade. */
  frond(p: V, dir: V, len: number, wid: number, cell: number, droop: number, roll: number, k0: number, k1: number, centre: V): void {
    const seg = this.lod ? 1 : 3, d0 = norm([dir[0], 0, dir[2]]), up: V = [0, 1, 0];
    const side = cross(up, d0), sr = Math.sin(roll), cr = Math.cos(roll);
    const u0 = 0.5 + (cell % 2) * 0.25, vm = 1 - (Math.floor(cell / 2) * 682 + 340) / 2048, hv = 336 / 2048;
    const flip = this.r.next() < 0.5 ? -1 : 1, w: V = [side[0] * cr, sr, side[2] * cr];
    const tn = 0.9 + 0.2 * this.r.next(), c: V = [this.tint[0] * tn, this.tint[1], this.tint[2] * (2 - tn)];
    let prev = -1;
    for (let i = 0; i <= seg; i++) {
      const f = i / seg, s = f * len, y = dir[1] * s - droop * f * f * len;
      const m: V = [p[0] + d0[0] * s, p[1] + y, p[2] + d0[2] * s];
      const base = this.a.pos.length / 3, k = k0 + (k1 - k0) * f;
      for (const e of [-1, 0, 1]) {
        const fall = Math.abs(e) * wid * 0.17 * cr;
        const q: V = [m[0] + w[0] * e * wid * 0.5, m[1] + w[1] * e * wid * 0.5 - fall, m[2] + w[2] * e * wid * 0.5];
        // normale piegata verso l'esterno della chioma: luce morbida, senza facce che si accendono di colpo
        const o = norm(add(q, centre, -1));
        this.v(q, norm([o[0] * 0.8 + side[0] * e * 0.25, o[1] * 0.45 + 0.6, o[2] * 0.8 + side[2] * e * 0.25]), u0 + 0.002 + 0.246 * f, vm + hv * e * flip, k * (e ? 1.06 : 0.9), c);
      }
      if (prev >= 0) for (const j of [0, 1]) this.a.idx.push(prev + j, base + j, prev + j + 1, prev + j + 1, base + j, base + j + 1);
      prev = base;
    }
  }
}

function trunkPath(r: Rng, h: number, bend: number, n: number): V[] {
  const a = r.next() * 6.28, b = r.next() * 6.28, out: V[] = [[0, -0.5, 0]];
  for (let i = 0; i <= n; i++) {
    const f = i / n, q = bend * f * f, w = bend * 0.35 * Math.sin(f * 5 + b) * f;
    out.push([Math.cos(a) * q + Math.cos(b) * w, f * h, Math.sin(a) * q + Math.sin(b) * w]);
  }
  return out;
}
const along = (p: V[], y: number): V => {
  for (let i = 1; i < p.length; i++) if (p[i][1] >= y) { const t = (y - p[i - 1][1]) / (p[i][1] - p[i - 1][1]); return add(p[i - 1], add(p[i], p[i - 1], -1), t); }
  return p[p.length - 1];
};

/** Conifera a palchi. */
interface Conifer { bark: number; cells: number[]; tint: V; r0: number; from: number; n: number; droop: number; rise: number; wid: number; shape: (f: number) => number; bend: number; stubs: number }
const CONIFER: Conifer[] = [
  { bark: 0, cells: [0, 1, 0], tint: [0.88, 1, 0.98], r0: 0.23, from: 0.1, n: 104, droop: 0.34, rise: 0.04, wid: 0.78, shape: (f) => Math.pow(1 - f, 0.82) * 0.95 + 0.07, bend: 0.25, stubs: 7 },
  { bark: 1, cells: [1, 0, 1], tint: [0.95, 1.08, 1.02], r0: 0.26, from: 0.07, n: 112, droop: 0.16, rise: 0.1, wid: 0.8, shape: (f) => Math.pow(1 - f, 0.95) + 0.07, bend: 0.3, stubs: 5 },
  { bark: 0, cells: [2, 2, 2], tint: [1.02, 1.0, 0.86], r0: 0.24, from: 0.5, n: 46, droop: 0.02, rise: 0.42, wid: 0.95, shape: (f) => 0.62 + 0.55 * Math.sin(Math.min(1, f * 1.25) * 2.6) - 0.35 * f, bend: 0.9, stubs: 13 },
  { bark: 3, cells: [3, 3, 3], tint: [0.92, 0.88, 0.8], r0: 0.2, from: 0.16, n: 72, droop: 0.2, rise: 0.02, wid: 0.62, shape: (f) => Math.pow(1 - f, 0.8) * 0.9 + 0.08, bend: 0.5, stubs: 10 },
];

export function growTree(species: number, individual: number, lod: 0 | 1): TreeArrays {
  const r = new Rng(`tds.albero.${species}.${individual}`), S = TREE_SIZE[species];
  const slim = individual === 1, old = individual === 2, sides = lod ? 5 : 10, rings = lod ? 4 : 11;
  if (species < 4) {
    const C = CONIFER[species], t = new Tree(r, lod, C.tint);
    const broken = old && species !== 3, h = S.h * (slim ? 1.06 : old ? 0.96 : 1), top = broken ? h * 0.9 : h;
    const p = trunkPath(r, top, C.bend * (old ? 1.8 : 1), rings), r0 = C.r0 * (slim ? 0.82 : old ? 1.18 : 1);
    t.tube(p, p.map((q) => Math.max(0.015, r0 * (1 - Math.max(0, q[1]) / h * 0.93))), C.bark, sides, 1, lod ? 1.4 : 2.6);
    const n = Math.round(C.n * (slim ? 0.85 : old ? 0.8 : 1) * (lod ? 0.46 : 1)), grow = lod ? 1.42 : 1;
    let an = r.next() * 6.28;
    for (let i = 0; i < n; i++) {
      const f = Math.pow((i + 0.5) / n, 0.88), y = h * (C.from + (0.985 - C.from) * f);
      an += 2.39996 + (r.next() - 0.5) * 0.7;
      const gone = r.next(); // rami caduti: chioma irregolare, soprattutto nei vecchi
      const c = along(p, y);
      if (y > top || (old && gone < 0.16)) { r.next(); continue; }
      const L = S.r * C.shape(f) * (slim ? 0.8 : 1) * (0.72 + 0.5 * r.next()), dir: V = [Math.cos(an), C.rise + (f > 0.86 ? (f - 0.86) * 5 : 0) + (r.next() - 0.5) * 0.16, Math.sin(an)];
      const cell = C.cells[i % 3], low = 1 - f, dk = 0.4 + 0.25 * f;
      if (!lod && L > 1.2) t.tube([c, add(c, dir, L * (species === 2 ? 0.8 : 0.45))], [0.028 + 0.012 * L, 0.012], C.bark, 3, 0.6);
      if (species === 2) {
        // pino: ciuffi separati lungo il ramo, orientati a caso, non un'unica fronda
        const m = lod ? 2 : 4;
        for (let j = 0; j < m; j++) {
          const g = 0.12 + 0.7 * ((j + r.next() * 0.8) / m), b = an + (r.next() - 0.5) * 2.4, l2 = L * (0.42 + 0.22 * r.next()) * (lod ? 1.45 : 1);
          t.frond(add(c, dir, L * g), [Math.cos(b), 0.05 + 0.6 * r.next(), Math.sin(b)], l2, l2 * 0.95, cell, 0.12, (r.next() - 0.5) * 2.6, 0.55 + 0.35 * g, 0.95 + 0.2 * f, [c[0], y - L * 0.35, c[2]]);
        }
        continue;
      }
      t.frond(c, dir, L * 1.08, L * C.wid * (0.85 + 0.3 * r.next()) * grow, cell, C.droop * (0.7 + 0.6 * r.next()) * (0.4 + low), (r.next() - 0.5) * (i % 3 === 0 ? 2.0 : 0.7), dk, 1.02 + 0.16 * f, [c[0], y - L * 0.35, c[2]]);
    }
    // cima
    if (!broken) for (let i = 0; i < 3; i++) t.frond(along(p, h * 0.93), [Math.cos(i * 2.1) * 0.35, 1.3, Math.sin(i * 2.1) * 0.35], S.r * 0.3 + 0.35, 0.5, C.cells[0], 0, 1.2 * i, 0.8, 1.2, [0, h * 0.8, 0]);
    // rami secchi sotto la chioma
    const stubs = Math.round(C.stubs * (old ? 1.6 : 1) * (lod ? 0.4 : 1));
    for (let i = 0; i < stubs; i++) {
      const y = h * (0.1 + (C.from + 0.06) * r.next()), a = r.next() * 6.28, c = along(p, y), L = 0.5 + r.next() * 1.3, d: V = [Math.cos(a), 0.1 - 0.4 * r.next(), Math.sin(a)];
      t.frond(c, d, L * 1.3, L * 0.8, 5, 0.15, (r.next() - 0.5) * 2.4, 0.8, 0.95, [0, y - 2, 0]);
    }
    return t.a;
  }
  const dead = species === 5, t = new Tree(r, lod, dead ? [0.95, 0.95, 0.95] : [0.98, 1.0, 0.82]), bark = dead ? 3 : 2;
  const snapped = dead && old, h = S.h * (snapped ? 0.55 : slim ? 1.1 : 1), r0 = (dead ? 0.25 : 0.2) * (old ? 1.2 : slim ? 0.8 : 1);
  const p = trunkPath(r, h * (dead ? 1 : 0.82), 0.7, rings);
  t.tube(p, p.map((q) => Math.max(0.02, r0 * (1 - Math.max(0, q[1]) / h * (snapped ? 0.35 : 0.88)))), bark, sides, 1, lod ? 1.4 : 2.4);
  const limbs = snapped ? 4 : dead ? 11 : 13;
  for (let i = 0; i < limbs; i++) {
    const f = (i + 0.5) / limbs, y = h * (dead ? 0.3 + 0.65 * f : 0.3 + 0.5 * f) * (snapped ? 0.95 : 1), a = i * 2.4 + r.next() * 0.8, L = S.r * (dead ? 0.85 : 1.0) * (1 - f * 0.45) * (0.7 + 0.5 * r.next());
    const up = dead ? 0.25 + 0.5 * r.next() : 0.65 + 0.5 * f, c = along(p, Math.min(y, p[p.length - 1][1])), d: V = [Math.cos(a), up, Math.sin(a)];
    const mid = add(c, d, L * 0.5), tip: V = [mid[0] + Math.cos(a + 0.4) * L * 0.5, mid[1] + up * L * 0.6, mid[2] + Math.sin(a + 0.4) * L * 0.5];
    t.tube([c, mid, tip], [r0 * 0.36 * (1 - f * 0.5), r0 * 0.2, 0.012], bark, lod ? 3 : 5, 0.85);
    const m = dead ? (lod ? 1 : 3) : lod ? 4 : 9;
    for (let j = 0; j < m; j++) {
      const g = 0.25 + 0.75 * ((j + 0.5) / m), q = g < 0.5 ? add(c, add(mid, c, -1), g * 2) : add(mid, add(tip, mid, -1), g * 2 - 1);
      const b = a + (j % 2 ? 1 : -1) * (0.3 + r.next() * 1.3), l2 = (dead ? 1.0 : 1.15) * (0.7 + 0.6 * r.next()) * (lod ? 1.45 : 1);
      t.frond(q, [Math.cos(b), dead ? 0.35 : 0.15 + 0.35 * r.next(), Math.sin(b)], l2, l2 * 0.8, dead ? 5 : 4, dead ? 0.05 : 0.4, (r.next() - 0.5) * 2.2, 0.62, 1.08, [0, h * 0.55, 0]);
    }
  }
  return t.a;
}

/** Cespugli alti: getti di foglie (0 nocciolo, 1 ramaglia mista, 2 giovane abete). Altezza circa 1,2 m. */
export function growBush(kind: number): TreeArrays {
  const r = new Rng('tds.cespuglio.' + kind), t = new Tree(r, 1, kind === 0 ? [0.95, 1.05, 0.85] : kind === 1 ? [1.1, 0.95, 0.75] : [0.95, 1.05, 1]);
  const n = kind === 2 ? 26 : 22;
  for (let i = 0; i < n; i++) {
    const f = (i + 0.5) / n, a = i * 2.4 + r.next() * 0.6;
    if (kind === 2) { t.frond([0, 0.12 + 1.15 * f, 0], [Math.cos(a), 0.25 + f * f * 1.2, Math.sin(a)], 0.75 * (1 - f * 0.75), 0.5 * (1 - f * 0.6), 0, 0.2, (r.next() - 0.5) * 1.4, 0.5, 1.1, [0, 0.2, 0]); continue; }
    const d = 0.1 + 0.3 * r.next(), dry = kind === 1 && i % 3 === 0;
    t.frond([Math.cos(a) * d, 0.02 + 0.45 * f, Math.sin(a) * d], [Math.cos(a), 0.7 + 1.0 * r.next(), Math.sin(a)], 0.75 + 0.35 * r.next(), 0.62, dry ? 5 : 4, 0.45, (r.next() - 0.5) * 2, 0.45, 1.1, [0, 0, 0]);
  }
  return t.a;
}

/** Ciuffi d'erba: tre quadri incrociati per ciuffo, più ciuffi per istanza. L'atlante ha quattro celle. */
export function growGrass(kind: number): TreeArrays {
  const r = new Rng('tds.erba.' + kind), a: TreeArrays = { pos: [], nor: [], uv: [], col: [], idx: [] };
  for (let i = 0; i < 7; i++) {
    const cell = (i + kind) % 4, an = r.next() * Math.PI, w = 0.34 + 0.2 * r.next(), h = w * (cell < 2 ? 1.0 : 1.25) * (0.9 + 0.5 * r.next()), x = (r.next() - 0.5) * 0.85, z = (r.next() - 0.5) * 0.85, c = Math.cos(an) * w, s = Math.sin(an) * w, lean = (r.next() - 0.5) * 0.25, b = a.pos.length / 3, t = 0.85 + 0.3 * r.next(), dry = 1 + 0.35 * r.next();
    a.pos.push(x - c, -0.03, z - s, x + c, -0.03, z + s, x + c - s * lean, h * 1.5, z + s + c * lean, x - c - s * lean, h * 1.5, z - s + c * lean);
    for (let k = 0; k < 4; k++) { a.nor.push(0, 1, 0); const q = t * (k < 2 ? 0.5 : 1.1); a.col.push(q * dry, q, q * 0.9, 1); }
    a.uv.push(cell * 0.25 + 0.002, 0.004, cell * 0.25 + 0.248, 0.004, cell * 0.25 + 0.248, 0.99, cell * 0.25 + 0.002, 0.99);
    a.idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  return a;
}
