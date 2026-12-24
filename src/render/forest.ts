// Bosco: alberi procedurali con fronde fotografiche. Vicino, individui interi scelti attorno al giocatore; lontano, quadri
// ripresi dagli stessi individui. Il sottobosco (erba, felci, tronchi, ceppi, massi) nasce a riquadri, sempre uguale per lo stesso seed.
import { WORLD_HALF } from '../core/contracts';
import type { Scene } from '@babylonjs/core/scene';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import '@babylonjs/core/Meshes/thinInstanceMesh';
import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase';
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer';
import { BoundingInfo } from '@babylonjs/core/Culling/boundingInfo';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Rng } from '../core/rng';
import type { WorldModel } from '../world/model';
import { CHUNK_N, CHUNK_SIZE, chunkCenter, chunkDistance, chunkIndex, groupByChunk, hash3, mix, sstep, type QualityParams } from './envMath';
import { makeEnvMaterial, sampleField, type TerrainFields } from './terrainMesh';
import { realAssets } from './realAssets';
import { ImpostorPlugin, kindOf, swap, toVertexData, treeKit } from './impostors';
import { growBush, growGrass, INDIVIDUALS, SPECIES } from './treeGen';

type C3 = [number, number, number];
/** Massi e cespugli lontani: sagome semplici, tinta vicina a quella dei modelli fotografici. */
const TINT: Record<'rock' | 'bush', C3> = { rock: [0.95, 1.0, 0.85], bush: [1.15, 1.2, 0.85] };

/** Costruttore di mesh con orientamento automatico dei triangoli verso l'esterno e normali lisce. */
class Builder {
  pos: number[] = []; col: number[] = []; idx: number[] = []; nor: number[] = [];
  v(x: number, y: number, z: number, c: C3, k = 1): number {
    this.pos.push(x, y, z); this.col.push(c[0] * k, c[1] * k, c[2] * k, 1); this.nor.push(0, 0, 0);
    return this.pos.length / 3 - 1;
  }
  /** Triangolo rivolto in direzione opposta al punto di riferimento (rx, ry, rz). */
  tri(a: number, b: number, c: number, rx: number, ry: number, rz: number): void {
    const p = this.pos;
    const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
    const ux = p[b * 3] - ax, uy = p[b * 3 + 1] - ay, uz = p[b * 3 + 2] - az;
    const vx = p[c * 3] - ax, vy = p[c * 3 + 1] - ay, vz = p[c * 3 + 2] - az;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const ox = (ax + p[b * 3] + p[c * 3]) / 3 - rx, oy = (ay + p[b * 3 + 1] + p[c * 3 + 1]) / 3 - ry, oz = (az + p[b * 3 + 2] + p[c * 3 + 2]) / 3 - rz;
    // convenzione Babylon (left-handed): faccia frontale ⇔ (b-a)×(c-a) punta verso l'interno
    if (nx * ox + ny * oy + nz * oz > 0) { this.idx.push(a, c, b); } else { this.idx.push(a, b, c); nx = -nx; ny = -ny; nz = -nz; }
    for (const q of [a, b, c]) { this.nor[q * 3] += nx; this.nor[q * 3 + 1] += ny; this.nor[q * 3 + 2] += nz; }
  }
  data(upBias = 0, tint: C3 = [1, 1, 1]): VertexData {
    for (let i = 0; i < this.col.length; i++) if (i % 4 < 3) this.col[i] *= tint[i % 4];
    const n = this.nor;
    for (let i = 0; i < n.length; i += 3) {
      n[i + 1] += upBias * Math.hypot(n[i], n[i + 1], n[i + 2]);
      const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
      n[i] /= l; n[i + 1] /= l; n[i + 2] /= l;
    }
    const vd = new VertexData();
    vd.positions = new Float32Array(this.pos); vd.normals = new Float32Array(n); vd.colors = new Float32Array(this.col); vd.indices = new Uint32Array(this.idx);
    return vd;
  }
  get tris(): number { return this.idx.length / 3; }
}

function blob(b: Builder, r: Rng, cx: number, cy: number, cz: number, rx: number, ry: number, cLow: C3, cHigh: C3, seg = 6): void {
  const top = b.v(cx, cy + ry, cz, cHigh, 1 + 0.15 * r.next());
  const bot = b.v(cx, cy - ry * 0.8, cz, cLow, 0.5);
  const rings: number[][] = [];
  for (const lat of [0.42, -0.35]) {
    const ring: number[] = [];
    for (let i = 0; i < seg; i++) {
      const a = ((i + (lat > 0 ? 0 : 0.5)) / seg) * Math.PI * 2;
      const k = 0.82 + 0.36 * r.next(), cl = Math.cos(lat);
      ring.push(b.v(cx + Math.cos(a) * rx * cl * k, cy + Math.sin(lat) * ry * (0.85 + 0.3 * r.next()), cz + Math.sin(a) * rx * cl * k, lat > 0 ? cHigh : cLow, 0.7 + 0.4 * r.next()));
    }
    rings.push(ring);
  }
  for (let i = 0; i < seg; i++) {
    const j = (i + 1) % seg;
    b.tri(top, rings[0][i], rings[0][j], cx, cy, cz);
    b.tri(rings[0][i], rings[0][j], rings[1][i], cx, cy, cz);
    b.tri(rings[0][j], rings[1][j], rings[1][i], cx, cy, cz);
    b.tri(bot, rings[1][i], rings[1][j], cx, cy, cz);
  }
}

function buildRock(seed: number): VertexData {
  const b = new Builder(), r = new Rng('tds.rock.' + seed);
  const c: C3 = [0.27, 0.27, 0.26], d: C3 = [0.17, 0.18, 0.16];
  blob(b, r, 0, 0.28, 0, 0.95, 0.62, d, c, 6);
  return b.data(0.1, TINT.rock);
}

/** Cespuglio lontano (nocciolo, rovo, ginepro): foglie larghe disposte a spirale su una cupola. Altezza nominale ~1,2 m. */
function buildBush(kind: number): VertexData {
  const b = new Builder(), r = new Rng('tds.bush.' + kind);
  const c: C3 = kind === 0 ? [0.12, 0.2, 0.08] : kind === 1 ? [0.18, 0.18, 0.07] : [0.08, 0.16, 0.1];
  const n = 46, wide = kind === 2 ? 0.5 : 0.75, tall = kind === 2 ? 1.25 : 1.0;
  for (let i = 0; i < n; i++) {
    // dal ciuffo in cima (chiaro) ai rami bassi e larghi (scuri)
    const f = (i + 0.5) / n, a = i * 2.4 + r.next() * 0.5, ca = Math.cos(a), sa = Math.sin(a);
    const rad = wide * Math.sqrt(f) * (0.85 + 0.3 * r.next()), y = tall * (1 - f * f * 0.85) * (0.9 + 0.2 * r.next()), len = 0.26 + 0.14 * r.next(), w = 0.1 + 0.05 * r.next();
    const k = (0.6 + 0.6 * (1 - f)) * (0.85 + 0.3 * r.next()), x = ca * rad, z = sa * rad;
    const p0 = b.v(x * 0.55, y - 0.16, z * 0.55, c, 0.45 * k), p1 = b.v(x - sa * w, y, z + ca * w, c, 0.9 * k), p2 = b.v(x + sa * w, y, z - ca * w, c, 1.05 * k);
    const p3 = b.v(x + ca * len, y - 0.05 - 0.12 * f, z + sa * len, c, 1.45 * k);
    b.tri(p0, p1, p2, 0, -5, 0); b.tri(p1, p2, p3, 0, -5, 0);
  }
  for (let i = 0; i < 4; i++) {
    const a = i * 1.57 + r.next(), x = Math.cos(a) * 0.3, z = Math.sin(a) * 0.3, stem: C3 = [0.16, 0.12, 0.09];
    const p = b.v(-0.025, -0.05, 0, stem, 0.7), q = b.v(0.025, -0.05, 0, stem, 0.7), t = b.v(x, tall * 0.7, z, stem);
    b.tri(p, q, t, 0, 0.3, -5);
  }
  return b.data(0.8, TINT.bush);
}
const NBUSH = 3;
const BUSH_CELL = 6.5;

/** Matrice con rotazione attorno alla verticale e inclinazione (lx, lz = quanto la cima si sposta per unità di altezza). */
function writeMatrix(m: Float32Array, o: number, x: number, y: number, z: number, rot: number, sx: number, sy: number, sz: number, lx = 0, lz = 0): void {
  const c = Math.cos(rot), s = Math.sin(rot);
  m[o] = c * sx; m[o + 1] = 0; m[o + 2] = -s * sx; m[o + 3] = 0;
  m[o + 4] = lx * sy; m[o + 5] = sy; m[o + 6] = lz * sy; m[o + 7] = 0;
  m[o + 8] = s * sz; m[o + 9] = 0; m[o + 10] = c * sz; m[o + 11] = 0;
  m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
}

/** Vegetazione da vicino: le fronde a un passo dagli occhi si diradano, i bordi del sottobosco sfumano, le foglie tremano. */
class FoliagePlugin extends MaterialPluginBase {
  /** Distanza oltre cui sfuma (0 = mai). */
  end = 0;
  constructor(material: StandardMaterial, private leaves: boolean, private twoWay = true) { super(material, 'TdsFoliage', 200, { TDSFOL: false }, true, true); }
  override getClassName(): string { return 'TdsFoliage'; }
  override prepareDefines(d: object): void { (d as Record<string, boolean>).TDSFOL = true; }
  override getUniforms() { return { ubo: [{ name: 'tdsFade', size: 4, type: 'vec4' }], fragment: '#ifdef TDSFOL\nuniform vec4 tdsFade;\n#endif\n' }; }
  override bindForSubMesh(ubo: UniformBuffer): void { ubo.updateFloat4('tdsFade', this.end > 0 ? this.end : 1e6, this.leaves ? 1 : 0, 0, 0); }
  override getCustomCode(type: string): { [k: string]: string } | null {
    if (type !== 'fragment') return null;
    return {
      CUSTOM_FRAGMENT_MAIN_BEGIN: `
{
  float fd=distance(vEyePosition.xyz,vPositionW),fh=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(0.06711056,0.00583715))));
  if(fd>tdsFade.x*(0.72+0.28*fh))discard;
  ${this.leaves ? 'if(vDiffuseUV.x>0.5&&fd<0.9+1.3*fh)discard;' : ''}
}`,
      // le foglie lasciano passare un po' di luce: la normale non resta mai del tutto girata dall'altra parte
      CUSTOM_FRAGMENT_BEFORE_LIGHTS: this.twoWay ? `
{
  vec3 tl=normalize(vEyePosition.xyz-vPositionW);
  ${this.leaves ? 'if(vDiffuseUV.x>0.5)' : ''} normalW=normalize(normalW+tl*max(0.0,0.35-dot(normalW,tl)));
}` : '',
    };
  }
}

/** Gruppo di istanze che si riempie a ogni spostamento del giocatore. */
class Pool {
  readonly mesh: Mesh;
  private mats = new Float32Array(16 * 64); private cols = new Float32Array(4 * 64); private cap = 64; n = 0;
  constructor(scene: Scene, name: string, vd: VertexData, material: StandardMaterial, readonly shadow: boolean) {
    const m = this.mesh = new Mesh(name, scene);
    vd.applyToMesh(m, false);
    m.material = material; m.isPickable = false; m.alwaysSelectAsActiveMesh = true; m.receiveShadows = true; m.hasVertexAlpha = false;
    this.bind(); m.setEnabled(false);
  }
  private bind(): void { this.mesh.thinInstanceSetBuffer('matrix', this.mats, 16, false); this.mesh.thinInstanceSetBuffer('color', this.cols, 4, false); }
  add(src: Float32Array, i: number, col: Float32Array): void {
    if (this.n === this.cap) {
      const a = new Float32Array(this.cap * 32), b = new Float32Array(this.cap * 8);
      a.set(this.mats); b.set(this.cols); this.mats = a; this.cols = b; this.cap *= 2; this.bind();
    }
    const o = this.n * 16, s = i * 16, q = this.n * 4, t = i * 4;
    for (let k = 0; k < 16; k++) this.mats[o + k] = src[s + k];
    for (let k = 0; k < 4; k++) this.cols[q + k] = col[t + k];
    this.n++;
  }
  flush(): void {
    this.mesh.setEnabled(this.n > 0);
    this.mesh.thinInstanceCount = this.n;
    if (this.n) { this.mesh.thinInstanceBufferUpdated('matrix'); this.mesh.thinInstanceBufferUpdated('color'); }
  }
}

/** Sottobosco: un tipo di oggetto e dove cresce. */
interface Tile { mats: Float32Array[]; cols: Float32Array[] }
const TILE = 16;

export interface ForestChunk {
  index: number; x: number; y: number; z: number;
  near: Mesh[]; far: Mesh[]; rocks: Mesh | null; bushes: Mesh[];
  lod: number;
}

export class ForestRenderer {
  readonly chunks: ForestChunk[] = [];
  readonly treeMaterial: StandardMaterial;
  readonly rockMaterial: StandardMaterial;
  readonly bushMaterial: StandardMaterial;
  private farMaterial: StandardMaterial;
  private modelMats: StandardMaterial[] = [];
  private fades: { p: FoliagePlugin; reach: 'grassRadius' | 'plantRadius' | 'nearDist' }[] = [];
  bushCount = 0; treeCount = 0;
  /** Mesh vicine che proiettano ombra. */
  readonly nearActive: Mesh[] = [];
  /** Tutto ciò che si riempie attorno al giocatore (serve anche alla scomposizione dell'evento estremo). */
  readonly dynamic: Mesh[] = [];
  private near: Pool[] = []; private mid: Pool[] = []; private bushPools: Pool[] = []; private rockPools: Pool[] = [];
  private scatter: { pool: Pool; radius: number }[] = [];
  private treeMats: Float32Array; private treeCols: Float32Array; private treeKind: Uint8Array;
  private rockMats: Float32Array; private rockCols: Float32Array;
  private bushMats: Float32Array; private bushCols: Float32Array; private bushKind: Uint8Array;
  private tGroups: number[][]; private rGroups: number[][]; private bGroups: number[][];
  private tiles = new Map<number, Tile>();
  private cx = 1e9; private cz = 1e9; private dirty = true;

  constructor(private scene: Scene, private model: WorldModel, private fields: TerrainFields, private q: QualityParams, private groundColor: (x: number, z: number, out: C3) => void) {
    const A = realAssets(), kit = treeKit();
    // ---- materiali
    const tex = (m: StandardMaterial, name: string, alpha: boolean, bump = 1): StandardMaterial => {
      m.diffuseTexture = A.tex.get(name)!; m.diffuseTexture.hasAlpha = alpha;
      const n = A.tex.get(name + '_n'); if (n) { m.bumpTexture = n; n.level = bump; }
      if (alpha) { m.backFaceCulling = false; m.twoSidedLighting = false; m.alphaCutOff = 0.36; }
      return m;
    };
    this.treeMaterial = tex(makeEnvMaterial('tds.tree', scene, 0.35, 0.0085), 'tree', true);
    new FoliagePlugin(this.treeMaterial, true);
    this.bushMaterial = tex(makeEnvMaterial('tds.bush', scene, 0.5, 0.07), 'tree', true);
    this.fades.push({ p: new FoliagePlugin(this.bushMaterial, true), reach: 'nearDist' });
    this.rockMaterial = makeEnvMaterial('tds.rockFar', scene, 0.3);
    new CullPlugin(this.rockMaterial);
    const bushFarMat = makeEnvMaterial('tds.bushFar', scene, 0.4);
    bushFarMat.backFaceCulling = false; new CullPlugin(bushFarMat); this.modelMats.push(bushFarMat);
    this.farMaterial = makeEnvMaterial('tds.treeFar', scene, 0.45);
    this.farMaterial.diffuseTexture = kit.atlas; this.farMaterial.alphaCutOff = 0.3; this.farMaterial.backFaceCulling = false;
    new ImpostorPlugin(this.farMaterial);
    const modelMat = new Map<string, StandardMaterial>();
    const mat = (name: string, sway: number, reach: 'plantRadius' | 'nearDist' | null): StandardMaterial => {
      let m = modelMat.get(name);
      if (!m) {
        const alpha = A.mats[name].a === 'M';
        m = tex(makeEnvMaterial('tds.m.' + name, scene, alpha ? 0.6 : 0.35, sway), name, alpha);
        const f = new FoliagePlugin(m, false, alpha); if (reach) this.fades.push({ p: f, reach });
        modelMat.set(name, m); this.modelMats.push(m);
      }
      return m;
    };
    const pool = (name: string, vd: VertexData, m: StandardMaterial, shadow: boolean): Pool => { const p = new Pool(scene, name, vd, m, shadow); this.dynamic.push(p.mesh); return p; };

    // ---- alberi: posizione, taglia e tipo vengono dal modello; altezza, inclinazione, età e tinta dal numero dell'albero
    const trees = model.trees, nt = trees.length / 5;
    this.treeCount = nt;
    for (let k = 0; k < SPECIES * INDIVIDUALS; k++) { this.near.push(pool('tds.tree.a' + k, kit.near[k], this.treeMaterial, true)); this.mid.push(pool('tds.tree.b' + k, kit.mid[k], this.treeMaterial, true)); }
    this.treeMats = new Float32Array(nt * 16); this.treeCols = new Float32Array(nt * 4); this.treeKind = new Uint8Array(nt);
    const treeY = new Float32Array(nt);
    for (let k = 0; k < nt; k++) {
      const x = trees[k * 5], z = trees[k * 5 + 1], s = trees[k * 5 + 2], sp = trees[k * 5 + 3], y = treeY[k] = model.heightAt(x, z);
      const age = hash3(k, 7, 17), ind = age < 0.42 ? 0 : age < 0.72 ? 1 : 2;
      this.treeKind[k] = kindOf(sp, ind);
      const hs = s * (0.82 + 0.42 * hash3(k, 3, 17)), la = hash3(k, 8, 17) * 6.28, ll = Math.pow(hash3(k, 9, 17), 4) * (sp === 5 ? 0.22 : 0.11);
      writeMatrix(this.treeMats, k * 16, x, y, z, trees[k * 5 + 4], s, hs, s, Math.cos(la) * ll, Math.sin(la) * ll);
      const t = 0.78 + 0.42 * hash3(k, 1, 17), w = (hash3(k, 2, 17) - 0.45) * 0.26;
      this.treeCols[k * 4] = t * (1 + w); this.treeCols[k * 4 + 1] = t; this.treeCols[k * 4 + 2] = t * (1 - w); this.treeCols[k * 4 + 3] = 1;
    }
    // ---- massi
    const rocks = model.rocks, nr = rocks.length / 4;
    this.rockMats = new Float32Array(nr * 16); this.rockCols = new Float32Array(nr * 4).fill(1);
    const rockVars = [...A.models.get('rock_moss_set_01')!, ...A.models.get('rock_moss_set_02')!, ...A.models.get('namaqualand_boulder_02')!].filter((v) => v.dim[1] > 0.22 * v.size);
    rockVars.forEach((v, i) => this.rockPools.push(pool('tds.rock.' + i, v.prims[0].vd, mat(v.prims[0].mat, 0, null), true)));
    const slope = (x: number, z: number): [number, number] => [(model.heightAt(x + 1, z) - model.heightAt(x - 1, z)) / 2, (model.heightAt(x, z + 1) - model.heightAt(x, z - 1)) / 2];
    for (let k = 0; k < nr; k++) {
      const x = rocks[k * 4], z = rocks[k * 4 + 1], s = rocks[k * 4 + 2], v = rockVars[k % rockVars.length], c = (1.95 * s) / Math.max(v.dim[0], v.dim[2]);
      writeMatrix(this.rockMats, k * 16, x, model.heightAt(x, z) - 0.16 * s, z, rocks[k * 4 + 3], c, c * (0.85 + 0.5 * hash3(k, 6, 3)), c);
      const t = 0.85 + 0.3 * hash3(k, 5, 3); for (let q = 0; q < 3; q++) this.rockCols[k * 4 + q] = t;
    }
    // ---- cespugli alti: griglia deterministica su tutto il mondo, fuori da sentieri, acqua, radure curate e pendii ripidi
    this.bGroups = []; for (let i = 0; i < CHUNK_N * CHUNK_N; i++) this.bGroups.push([]);
    const bush: number[] = [], bKind: number[] = [];
    const salt = (model.spec.terrain.salt | 0) + 9100, bn = Math.floor((WORLD_HALF + 60) / BUSH_CELL);
    for (let j = -bn; j < bn; j++)
      for (let i = -bn; i < bn; i++) {
        const h = hash3(i, j, salt);
        if (h > 0.36) continue;
        const x = (i + 0.1 + 0.8 * hash3(i, j, salt + 1)) * BUSH_CELL, z = (j + 0.1 + 0.8 * hash3(i, j, salt + 2)) * BUSH_CELL;
        const fd = sampleField(fields.forest, x, z);
        if (fd < 0.12 || (fd > 0.8 && h > 0.2)) continue; // più fitti ai margini del bosco che nel folto
        if (sampleField(fields.slope, x, z) > 0.75 || model.pathMaskAt(x, z) > 0.02 || model.waterDepthAt(x, z) > 0 || model.nearBuildingAt(x, z, 2)) continue;
        this.bGroups[chunkIndex(x, z)].push(bKind.length);
        bush.push(x, model.heightAt(x, z), z, 0.7 + 0.9 * hash3(i, j, salt + 3), hash3(i, j, salt + 4) * 6.28);
        bKind.push(Math.floor(hash3(i, j, salt + 5) * NBUSH));
      }
    const nb = this.bushCount = bKind.length;
    this.bushKind = Uint8Array.from(bKind); this.bushMats = new Float32Array(nb * 16); this.bushCols = new Float32Array(nb * 4);
    for (let k = 0; k < nb; k++) {
      const sc = bush[k * 5 + 3];
      writeMatrix(this.bushMats, k * 16, bush[k * 5], bush[k * 5 + 1] - 0.05, bush[k * 5 + 2], bush[k * 5 + 4], sc * (0.85 + 0.3 * hash3(k, 4, 9)), sc, sc * (0.85 + 0.3 * hash3(k, 5, 9)));
      const t = 0.7 + 0.4 * hash3(k, 1, 9), w = (hash3(k, 2, 9) - 0.5) * 0.25;
      this.bushCols[k * 4] = t * (1 + w); this.bushCols[k * 4 + 1] = t; this.bushCols[k * 4 + 2] = t * (1 - w); this.bushCols[k * 4 + 3] = 1;
    }
    for (let k = 0; k < NBUSH; k++) this.bushPools.push(pool('tds.bush.' + k, toVertexData(growBush(k)), this.bushMaterial, true));
    // ---- sottobosco: l'ordine dei tipi è quello di `plant`
    const grassMat = tex(makeEnvMaterial('tds.grass', scene, 0.75, 0.16), 'grass', true);
    this.fades.push({ p: new FoliagePlugin(grassMat, false), reach: 'grassRadius' }); this.modelMats.push(grassMat);
    for (let k = 0; k < 2; k++) this.scatter.push({ pool: pool('tds.grass.' + k, toVertexData(growGrass(k)), grassMat, false), radius: 0 });
    const kinds: [string, number, boolean][] = [['fern_02', 0.16, false], ['shrub_03', 0.12, false], ['nettle_plant', 0.14, false], ['tree_stump_01', 0, true], ['tree_stump_02', 0, true], ['dead_tree_trunk', 0, true], ['dead_tree_trunk_02', 0, true], ['root_cluster_01', 0, true]];
    for (const [name, sway, solid] of kinds) for (const v of A.models.get(name)!.slice(0, name === 'nettle_plant' ? 3 : 4))
      this.scatter.push({ pool: pool(`tds.s.${name}.${this.scatter.length}`, v.prims[0].vd, mat(v.prims[0].mat, sway, solid ? 'nearDist' : 'plantRadius'), solid), radius: 0 });

    // ---- lontano: per ogni riquadro del mondo, un quadro per albero e sagome semplici per massi e cespugli
    const tGroups = this.tGroups = groupByChunk(trees, 5), rGroups = this.rGroups = groupByChunk(rocks, 4);
    const quad = new VertexData();
    quad.positions = [-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]; quad.normals = [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]; quad.uvs = [0, 0, 1, 0, 1, 1, 0, 1]; quad.indices = [0, 1, 2, 0, 2, 3];
    const rockFar = buildRock(1), bushFar = [0, 1, 2].map(buildBush);
    const instance = (name: string, vd: VertexData, material: StandardMaterial, mats: Float32Array, cols: Float32Array | null, ch: ForestChunk, ext: number, ymin: number, ymax: number): Mesh => {
      const m = new Mesh(name, scene);
      vd.applyToMesh(m, false);
      m.material = material; m.isPickable = false; m.hasVertexAlpha = false;
      m.thinInstanceSetBuffer('matrix', mats, 16, true);
      if (cols) m.thinInstanceSetBuffer('color', cols, 4, true);
      m.position.set(ch.x, ch.y, ch.z);
      const hs = CHUNK_SIZE / 2 + ext;
      m.setBoundingInfo(new BoundingInfo(new Vector3(-hs, ymin - ch.y - 1, -hs), new Vector3(hs, ymax - ch.y, hs)));
      m.freezeWorldMatrix();
      return m;
    };
    const local = (src: Float32Array, k: number, out: Float32Array, li: number, ch: ForestChunk): void => {
      for (let q = 0; q < 16; q++) out[li * 16 + q] = src[k * 16 + q];
      out[li * 16 + 12] -= ch.x; out[li * 16 + 13] -= ch.y; out[li * 16 + 14] -= ch.z;
    };
    for (let ci = 0; ci < CHUNK_N * CHUNK_N; ci++) {
      const tl = tGroups[ci], rl = rGroups[ci], bl = this.bGroups[ci];
      if (!tl.length && !rl.length && !bl.length) continue;
      const c = chunkCenter(ci);
      let ymin = Infinity, ymax = -Infinity;
      const see = (y: number) => { if (y < ymin) ymin = y; if (y > ymax) ymax = y; };
      for (const k of tl) see(treeY[k]);
      for (const k of rl) see(this.rockMats[k * 16 + 13]);
      for (const k of bl) see(this.bushMats[k * 16 + 13]);
      const ch: ForestChunk = { index: ci, x: c.x, y: (ymin + ymax) / 2, z: c.z, near: [], far: [], rocks: null, bushes: [], lod: 1 };
      if (tl.length) {
        const n = tl.length, mats = new Float32Array(n * 16), cols = new Float32Array(n * 4), imp = new Float32Array(n * 4), size = new Float32Array(n * 2);
        tl.forEach((k, li) => {
          writeMatrix(mats, li * 16, trees[k * 5] - ch.x, treeY[k] - ch.y, trees[k * 5 + 1] - ch.z, 0, 1, 1, 1);
          const e = kit.cells[this.treeKind[k]], s = trees[k * 5 + 2];
          imp.set([e.u, e.v, e.w, e.h], li * 4);
          size[li * 2] = e.half * s * (hash3(k, 4, 17) < 0.5 ? -1 : 1); size[li * 2 + 1] = e.tall * this.treeMats[k * 16 + 5];
          for (let q = 0; q < 4; q++) cols[li * 4 + q] = this.treeCols[k * 4 + q];
        });
        const m = instance('tds.far.' + ci, quad, this.farMaterial, mats, cols, ch, 5, ymin, ymax + 28);
        m.thinInstanceSetBuffer('imp', imp, 4, true); m.thinInstanceSetBuffer('impSize', size, 2, true);
        ch.far.push(m);
      }
      if (rl.length) {
        const mats = new Float32Array(rl.length * 16);
        rl.forEach((k, li) => { const s = rocks[k * 4 + 2]; writeMatrix(mats, li * 16, rocks[k * 4] - ch.x, this.rockMats[k * 16 + 13] + 0.1 * s - ch.y, rocks[k * 4 + 1] - ch.z, rocks[k * 4 + 3], s, s * 0.95, s); });
        ch.rocks = instance('tds.rocks.' + ci, rockFar, this.rockMaterial, mats, null, ch, 2, ymin, ymax + 3);
      }
      for (let t = 0; t < NBUSH; t++) {
        const sel = bl.filter((k) => this.bushKind[k] === t);
        if (!sel.length) continue;
        const mats = new Float32Array(sel.length * 16), cols = new Float32Array(sel.length * 4);
        sel.forEach((k, li) => { local(this.bushMats, k, mats, li, ch); for (let q = 0; q < 4; q++) cols[li * 4 + q] = this.bushCols[k * 4 + q]; });
        ch.bushes.push(instance(`tds.bush.${t}.${ci}`, bushFar[t], bushFarMat, mats, cols, ch, 2, ymin, ymax + 4));
      }
      this.chunks.push(ch);
    }
    this.slopeAt = slope;
    this.setQuality(q);
  }
  private slopeAt: (x: number, z: number) => [number, number];

  setQuality(q: QualityParams): void {
    this.q = q; this.dirty = true;
    this.scatter.forEach((s, i) => { s.radius = i < 2 ? q.grassRadius : s.pool.shadow ? q.nearDist : q.plantRadius; });
    for (const f of this.fades) f.p.end = q[f.reach];
  }

  /** Contenuto di un riquadro di sottobosco: dipende solo dalla mappa, mai da dove si arriva. */
  private tile(ti: number, tj: number): Tile {
    const key = (ti + 512) * 1024 + tj + 512, hit = this.tiles.get(key);
    if (hit) return hit;
    const model = this.model, mats: number[][] = this.scatter.map(() => []), cols: number[][] = this.scatter.map(() => []), tmp = new Float32Array(16), X0 = ti * TILE, Z0 = tj * TILE;
    const free = (x: number, z: number, pad: number) => Math.abs(x) < 760 && Math.abs(z) < 760 && model.pathMaskAt(x, z) <= 0.02 && model.waterDepthAt(x, z) <= 0 && !model.nearBuildingAt(x, z, pad);
    const put = (kind: number, x: number, z: number, rot: number, s: number, sink: number, t: C3, lie = false, sy = s) => {
      const g = lie ? this.slopeAt(x, z) : [0, 0], c = Math.cos(rot), q = Math.sin(rot);
      writeMatrix(tmp, 0, x, model.heightAt(x, z) - sink, z, rot, s, sy, s);
      // ciò che sta sdraiato segue il pendio
      if (lie) { tmp[1] = (c * g[0] - q * g[1]) * s; tmp[9] = (q * g[0] + c * g[1]) * s; }
      mats[kind].push(...tmp); cols[kind].push(t[0], t[1], t[2], 1);
    };
    const grid = (cell: number, salt: number, fn: (i: number, j: number, x: number, z: number, h: number, fd: number) => void) => {
      const n = Math.round(TILE / cell);
      for (let b = 0; b < n; b++) for (let a = 0; a < n; a++) {
        const i = ti * n + a, j = tj * n + b, x = X0 + (a + 0.1 + 0.8 * hash3(i, j, salt + 1)) * cell, z = Z0 + (b + 0.1 + 0.8 * hash3(i, j, salt + 2)) * cell;
        fn(i, j, x, z, hash3(i, j, salt), sampleField(this.fields.forest, x, z));
      }
    };
    const gc: C3 = [0, 0, 0];
    // erba: folta nelle radure e ai margini, a ciuffi radi nel folto
    grid(1, 7001, (i, j, x, z, h, fd) => {
      const patch = 0.5 + 0.5 * Math.sin(x * 0.19 + Math.sin(z * 0.13) * 2) * Math.sin(z * 0.17 + 1.3), want = fd < 0.1 ? 0.28 : mix(0.95, 0.2, sstep(0.3, 0.75, fd)) * (0.45 + 0.75 * patch);
      if (h > want || !free(x, z, 0.3) || sampleField(this.fields.slope, x, z) > 0.8) return;
      const s = (0.7 + 0.75 * hash3(i, j, 7004)) * (fd < 0.1 ? 0.6 : 1), t = (0.8 + 0.35 * hash3(i, j, 7006)) * 4.6, dry = 0.1 * hash3(i, j, 7007) - 0.12 * patch;
      put(h * 977 % 1 < 0.5 ? 0 : 1, x, z, hash3(i, j, 7005) * 6.28, s, 0.02, (this.groundColor(x, z, gc), [t * mix(gc[1] * 0.95, gc[0], 0.7) * (1 + dry), t * gc[1], t * mix(gc[1] * 0.8, gc[2], 0.6) * (1 - dry)]));
    });
    // felci e piante basse: a gruppi, più felci all'ombra
    grid(2, 7101, (i, j, x, z, h, fd) => {
      const patch = 0.5 + 0.5 * Math.sin(x * 0.11 + 2 + Math.sin(z * 0.09) * 2.4) * Math.sin(z * 0.12), want = fd < 0.12 ? 0.02 : 0.24 + 0.7 * patch * patch;
      if (h > want || !free(x, z, 0.6) || sampleField(this.fields.slope, x, z) > 0.85) return;
      const u = hash3(i, j, 7103), t = 0.75 + 0.35 * hash3(i, j, 7104), k = u < 0.35 + 0.4 * fd ? 2 + Math.floor(hash3(i, j, 7105) * 4) : u < 0.86 ? 6 + Math.floor(hash3(i, j, 7105) * 4) : 10 + Math.floor(hash3(i, j, 7105) * 3);
      put(k, x, z, hash3(i, j, 7106) * 6.28, (k < 6 ? 0.85 : k < 10 ? 1.5 : 2.6) * (0.75 + 0.7 * hash3(i, j, 7107)), 0.03, [t * 1.05, t, t * 0.9], true);
    });
    // legno morto: ceppi, tronchi a terra, radici scoperte
    grid(8, 7201, (i, j, x, z, h, fd) => {
      if (h > 0.17 * sstep(0.2, 0.6, fd) || !free(x, z, 2) || model.pathMaskAt(x + 2, z) + model.pathMaskAt(x - 2, z) + model.pathMaskAt(x, z + 2) + model.pathMaskAt(x, z - 2) > 0) return;
      const u = hash3(i, j, 7203), k = u < 0.2 ? 13 : u < 0.4 ? 14 : u < 0.66 ? 15 : u < 0.86 ? 16 : 17, t = 0.8 + 0.3 * hash3(i, j, 7204), s = 0.75 + 0.4 * hash3(i, j, 7205);
      put(k, x, z, hash3(i, j, 7206) * 6.28, k === 16 ? s * 0.62 : k === 17 ? s * 0.6 : s, k === 16 ? 0.12 : 0.05, [t, t, t * 0.95], true);
    });
    const tile = { mats: mats.map((m) => new Float32Array(m)), cols: cols.map((c) => new Float32Array(c)) };
    if (this.tiles.size > 900) this.tiles.delete(this.tiles.keys().next().value!);
    this.tiles.set(key, tile);
    return tile;
  }

  /** Riempie i gruppi vicini quando ci si sposta. Restituisce true se è cambiato chi proietta ombra. */
  update(_dt: number, cx: number, cz: number): boolean {
    swap.eyeX = cx; swap.eyeZ = cz;
    if (!this.dirty && Math.hypot(cx - this.cx, cz - this.cz) < 5) return false;
    this.dirty = false; this.cx = cx; this.cz = cz;
    const R0 = this.q.treeDist, R1 = this.q.nearDist;
    swap.x = cx; swap.z = cz; swap.r = R1;
    const pools = [...this.near, ...this.mid, ...this.bushPools, ...this.rockPools, ...this.scatter.map((s) => s.pool)];
    for (const p of pools) p.n = 0;
    const within = (m: Float32Array, k: number): number => Math.hypot(m[k * 16 + 12] - cx, m[k * 16 + 14] - cz);
    for (let ci = 0; ci < CHUNK_N * CHUNK_N; ci++) {
      if (chunkDistance(ci, cx, cz) > R1) continue;
      for (const k of this.tGroups[ci]) { const d = within(this.treeMats, k); if (d < R1) (d < R0 ? this.near : this.mid)[this.treeKind[k]].add(this.treeMats, k, this.treeCols); }
      for (const k of this.rGroups[ci]) if (within(this.rockMats, k) < R1) this.rockPools[k % this.rockPools.length].add(this.rockMats, k, this.rockCols);
      for (const k of this.bGroups[ci]) if (within(this.bushMats, k) < R1) this.bushPools[this.bushKind[k]].add(this.bushMats, k, this.bushCols);
    }
    const RM = Math.max(...this.scatter.map((s) => s.radius)) + TILE, t0 = Math.floor((cx - RM) / TILE), t1 = Math.floor((cx + RM) / TILE), u0 = Math.floor((cz - RM) / TILE), u1 = Math.floor((cz + RM) / TILE);
    for (let tj = u0; tj <= u1; tj++) for (let ti = t0; ti <= t1; ti++) {
      const d = Math.hypot((ti + 0.5) * TILE - cx, (tj + 0.5) * TILE - cz) - TILE * 0.72;
      if (d > RM - TILE) continue;
      const t = this.tile(ti, tj);
      this.scatter.forEach((s, k) => { if (d < s.radius + 5) for (let i = 0; i < t.mats[k].length / 16; i++) s.pool.add(t.mats[k], i, t.cols[k]); });
    }
    for (const p of pools) p.flush();
    this.nearActive.length = 0;
    for (const p of pools) if (p.shadow && p.n) this.nearActive.push(p.mesh);
    return true;
  }

  setWet(wet: number): void {
    const s = mix(0.02, 0.16, wet);
    for (const m of [this.treeMaterial, this.bushMaterial, this.farMaterial]) m.specularColor.set(s * 0.7, s * 0.7, s * 0.7);
    for (const m of this.modelMats) { m.specularColor.set(s * 1.4, s * 1.4, s * 1.5); m.specularPower = mix(20, 48, wet); }
    this.rockMaterial.specularColor.set(s, s, s);
  }

  dispose(): void {
    for (const ch of this.chunks) { for (const m of ch.far) m.dispose(); for (const m of ch.bushes) m.dispose(); ch.rocks?.dispose(); }
    for (const m of this.dynamic) m.dispose();
    this.chunks.length = 0; this.nearActive.length = 0; this.dynamic.length = 0; this.tiles.clear();
    for (const m of [this.treeMaterial, this.rockMaterial, this.bushMaterial, this.farMaterial, ...this.modelMats]) m.dispose();
  }
}

/** Sagome lontane: spariscono dove il modello vero ha già preso il loro posto. */
class CullPlugin extends MaterialPluginBase {
  constructor(material: StandardMaterial) { super(material, 'TdsCull', 205, { TDSCULL: false }, true, true); }
  override getClassName(): string { return 'TdsCull'; }
  override prepareDefines(d: object): void { (d as Record<string, boolean>).TDSCULL = true; }
  override getUniforms() { return { ubo: [{ name: 'tdsCull', size: 4, type: 'vec4' }], vertex: '#ifdef TDSCULL\nuniform vec4 tdsCull;\n#endif\n' }; }
  override bindForSubMesh(ubo: UniformBuffer): void { ubo.updateFloat4('tdsCull', swap.x, swap.z, swap.r, 0); }
  override getCustomCode(type: string): { [k: string]: string } | null {
    return type === 'vertex' ? { CUSTOM_VERTEX_UPDATE_WORLDPOS: 'if(distance(finalWorld[3].xz,tdsCull.xy)<tdsCull.z)worldPos=vec4(0.0,-1.0e6,0.0,1.0);\n' } : null;
  }
}
