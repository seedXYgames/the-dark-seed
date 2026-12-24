// Alberi lontani: ogni individuo è fotografato una volta in un atlante; da lontano resta un quadro che guarda sempre la camera.
import { Scene } from '@babylonjs/core/scene';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { Camera } from '@babylonjs/core/Cameras/camera';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { Effect } from '@babylonjs/core/Materials/effect';
import { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture';
import '@babylonjs/core/Engines/Extensions/engine.renderTarget';
import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase';
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import type { UniformBuffer } from '@babylonjs/core/Materials/uniformBuffer';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { RealAssets } from './realAssets';
import { growTree, INDIVIDUALS, SPECIES, type TreeArrays } from './treeGen';

const COLS = 6, ROWS = 3, CW = 340, CH = 680;
export interface ImpostorCell { u: number; v: number; w: number; h: number; half: number; tall: number }
export interface TreeKit { near: VertexData[]; mid: VertexData[]; cells: ImpostorCell[]; atlas: RenderTargetTexture }
export const kindOf = (species: number, individual: number): number => species * INDIVIDUALS + individual;

export function toVertexData(a: TreeArrays): VertexData {
  const vd = new VertexData();
  vd.positions = new Float32Array(a.pos); vd.normals = new Float32Array(a.nor); vd.uvs = new Float32Array(a.uv); vd.colors = new Float32Array(a.col); vd.indices = new Uint32Array(a.idx);
  return vd;
}

Effect.ShadersStore.tdsSnapVertexShader = `
precision highp float; attribute vec3 position; attribute vec2 uv; attribute vec4 color; uniform mat4 worldViewProjection; varying vec2 vUv; varying vec4 vC;
void main(){vUv=uv;vC=color;gl_Position=worldViewProjection*vec4(position,1.0);}`;
Effect.ShadersStore.tdsSnapFragmentShader = `
precision highp float; varying vec2 vUv; varying vec4 vC; uniform sampler2D tex;
void main(){vec4 c=texture2D(tex,vUv);if(c.a<0.32)discard;gl_FragColor=vec4(c.rgb*vC.rgb,1.0);}`;

let kit: Promise<TreeKit> | null = null;
let ready: TreeKit | null = null;
export const treeKit = (): TreeKit => { if (!ready) throw new Error('alberi non pronti'); return ready; };

/** Genera gli alberi e scatta le foto dell'atlante. Si fa una volta sola, durante il caricamento. */
export function prepareTrees(assets: RealAssets): Promise<TreeKit> {
  return kit ??= (async () => {
    const near: VertexData[] = [], mid: VertexData[] = [], cells: ImpostorCell[] = [], scene: Scene = assets.vault, meshes: Mesh[] = [];
    const mat = new ShaderMaterial('tds.snap', scene, { vertex: 'tdsSnap', fragment: 'tdsSnap' }, { attributes: ['position', 'uv', 'color'], uniforms: ['worldViewProjection'], samplers: ['tex'] });
    mat.setTexture('tex', assets.tex.get('tree')!); mat.backFaceCulling = false;
    for (let s = 0; s < SPECIES; s++) for (let i = 0; i < INDIVIDUALS; i++) {
      const a = growTree(s, i, 0);
      near.push(toVertexData(a)); mid.push(toVertexData(growTree(s, i, 1)));
      let half = 0, tall = 0;
      for (let k = 0; k < a.pos.length; k += 3) { half = Math.max(half, Math.abs(a.pos[k])); tall = Math.max(tall, a.pos[k + 1]); }
      half *= 1.03; tall *= 1.02;
      const n = kindOf(s, i), cx = n % COLS, cy = Math.floor(n / COLS);
      const m = new Mesh('tds.snap.' + n, scene);
      near[n].applyToMesh(m); m.material = mat; m.alwaysSelectAsActiveMesh = true;
      // ogni cella dell'atlante misura 1 x 2 unità
      m.scaling.set(0.485 / half, 1.96 / tall, 0.02); m.position.set(cx + 0.5, cy * 2 + 0.02, 5);
      meshes.push(m);
      cells.push({ u: (cx + 0.015) / COLS, v: (cy * 2 + 0.02) / (ROWS * 2), w: 0.97 / COLS, h: 1.96 / (ROWS * 2), half, tall });
    }
    const cam = new FreeCamera('tds.snapCam', new Vector3(COLS / 2, ROWS, 0), scene);
    cam.mode = Camera.ORTHOGRAPHIC_CAMERA; cam.minZ = 0.1; cam.maxZ = 20;
    cam.orthoLeft = -COLS / 2; cam.orthoRight = COLS / 2; cam.orthoBottom = -ROWS; cam.orthoTop = ROWS;
    scene.activeCamera = cam;
    const atlas = new RenderTargetTexture('tds.impostors', { width: COLS * CW, height: ROWS * CH }, scene, { generateMipMaps: true, samplingMode: 3 });
    atlas.activeCamera = cam; atlas.renderList = meshes; atlas.clearColor = new Color4(0.13, 0.15, 0.09, 0); atlas.anisotropicFilteringLevel = 4; atlas.hasAlpha = true;
    await mat.forceCompilationAsync(meshes[0]);
    scene.updateTransformMatrix(true);
    atlas.render(false);
    atlas.renderList = [];
    for (const m of meshes) m.dispose();
    ready = { near, mid, cells, atlas };
    return ready;
  })();
}

/** Centro e raggio entro cui l'albero vero sostituisce il quadro. */
export const swap = { x: 0, z: 0, r: 0, eyeX: 0, eyeZ: 0 };

export class ImpostorPlugin extends MaterialPluginBase {
  constructor(material: StandardMaterial) { super(material, 'TdsImpostor', 205, { TDSIMP: false }, true, true); }
  override getClassName(): string { return 'TdsImpostor'; }
  override prepareDefines(d: object): void { (d as Record<string, boolean>).TDSIMP = true; }
  override getAttributes(attributes: string[], _s: Scene, _m: AbstractMesh): void { attributes.push('imp', 'impSize'); }
  override getUniforms() { return { ubo: [{ name: 'tdsSwap', size: 4, type: 'vec4' }, { name: 'tdsEye', size: 4, type: 'vec4' }], vertex: '#ifdef TDSIMP\nuniform vec4 tdsSwap;\nuniform vec4 tdsEye;\n#endif\n' }; }
  override bindForSubMesh(ubo: UniformBuffer): void { ubo.updateFloat4('tdsSwap', swap.x, swap.z, swap.r, 0); ubo.updateFloat4('tdsEye', swap.eyeX, swap.eyeZ, 0, 0); }
  override getCustomCode(type: string): { [k: string]: string } | null {
    if (type !== 'vertex') return null;
    return {
      CUSTOM_VERTEX_DEFINITIONS: 'attribute vec4 imp;\nattribute vec2 impSize;\n',
      CUSTOM_VERTEX_UPDATE_POSITION: 'uvUpdated=vec2(imp.x+(position.x*sign(impSize.x)*0.5+0.5)*imp.z,imp.y+position.y*imp.w);\n',
      CUSTOM_VERTEX_UPDATE_WORLDPOS: `
{
  vec3 ib=finalWorld[3].xyz;
  vec2 tc=normalize(tdsEye.xy-ib.xz+vec2(1e-4,0.0));
  vec3 ir=vec3(tc.y,0.0,-tc.x);
  worldPos=vec4(ib+ir*position.x*abs(impSize.x)+vec3(0.0,position.y*impSize.y,0.0),1.0);
  vNormalW=normalize(ir*position.x*0.75+vec3(tc.x,0.0,tc.y)*0.55+vec3(0.0,0.62,0.0));
  if(distance(ib.xz,tdsSwap.xy)<tdsSwap.z)worldPos=vec4(0.0,-1.0e6,0.0,1.0);
}`,
    };
  }
}
