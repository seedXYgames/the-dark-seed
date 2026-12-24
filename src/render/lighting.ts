// Luci dell'ambiente: emisferica, luna/sole con ombre che seguono la camera, torcia con fascio volumetrico,
// bagliore del telefono, luci anomale, post-process finale (calibrazione display, resa dei colori, vignettatura, grana).
import type { Scene } from '@babylonjs/core/scene';
import type { Camera } from '@babylonjs/core/Cameras/camera';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { SpotLight } from '@babylonjs/core/Lights/spotLight';
import { PointLight } from '@babylonjs/core/Lights/pointLight';
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import '@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial';
import { Effect } from '@babylonjs/core/Materials/effect';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture';
import { PostProcess } from '@babylonjs/core/PostProcesses/postProcess';
import { Vector3, type Vector4 } from '@babylonjs/core/Maths/math.vector';
import type { LocalAlterations, TorchRender } from '../core/api';
import type { GraphicsSettings } from '../core/contracts';
import { calibration, clamp01, type QualityParams, type SkyPalette } from './envMath';
import { makeSpriteMesh, setSprite } from './distant';
const smoothstep01 = (x: number): number => { const t = x < 0 ? 0 : x > 1 ? 1 : x; return t * t * (3 - 2 * t); };
import { u3, u4 } from './sky';
import { envShared } from './terrainMesh';
import { TORCH_ANGLE, TORCH_POWER, TORCH_RANGE, TORCH_COLOR, torchProfile } from '../core/torch';

Effect.ShadersStore['tdsBeamVertexShader'] = `
precision highp float;
attribute vec3 position;
uniform mat4 world,view,projection;
varying vec3 vP;
void main(void){
  vec4 p=view*world*vec4(position,1.0);
  vP=p.xyz;
  gl_Position=projection*p;
}`;
// Diffusione analitica: per ogni raggio di vista, distanza minima dall'asse del fascio (costante nello spazio camera).
Effect.ShadersStore['tdsBeamFragmentShader'] = `
precision highp float;
varying vec3 vP;
uniform vec4 uBeam; // rgb, intensity
void main(void){
  vec3 r=normalize(vP);
  vec3 A=vec3(0.22,-0.2,0.12);
  vec3 D=normalize(vec3(-0.035,0.03,1.0));
  vec3 w0=-A;
  float b=dot(r,D),d=dot(r,w0),e=dot(D,w0);
  float den=max(1.0-b*b,1e-4);
  float tr=(b*e-d)/den,sa=(e-b*d)/den;
  sa=max(sa,0.0);tr=max(tr,0.0);
  float dist=length(r*tr-(A+D*sa));
  float rad=sa*0.18+0.015;
  float g=exp(-2.2*dist*dist/(rad*rad))*exp(-sa/9.0)*smoothstep(0.05,1.2,sa);
  g+=0.35*exp(-0.6*dist*dist/(rad*rad))*exp(-sa/5.0)*smoothstep(0.05,1.2,sa);
  float a=g*uBeam.a;
  gl_FragColor=vec4(uBeam.rgb*a,a);
}`;
// Bagliore selettivo: solo ciò che è davvero luminoso (lampade, cielo al tramonto, riflessi) sborda, a un quarto di risoluzione.
Effect.ShadersStore['tdsBrightFragmentShader'] = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform vec2 uTexel;
vec3 b(vec2 o){vec3 c=min(texture2D(textureSampler,vUV+o*uTexel).rgb,vec3(4.0));float l=max(c.r,max(c.g,c.b));return c*smoothstep(0.62,1.15,l)/(1.0+0.25*l);}
void main(void){gl_FragColor=vec4((b(vec2(-1.0,-1.0))+b(vec2(1.0,-1.0))+b(vec2(-1.0,1.0))+b(vec2(1.0,1.0)))*0.25,1.0);}`;
Effect.ShadersStore['tdsBlurFragmentShader'] = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform vec2 uStep;
void main(void){
  vec3 c=texture2D(textureSampler,vUV).rgb*0.16;
  for(int i=1;i<=6;i++){float f=float(i),w=0.14*exp(-f*f*0.085);c+=(texture2D(textureSampler,vUV+uStep*(f*1.5-0.5)).rgb+texture2D(textureSampler,vUV-uStep*(f*1.5-0.5)).rgb)*w;}
  gl_FragColor=vec4(c,1.0);
}`;
Effect.ShadersStore['tdsFinalFragmentShader'] = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler; // bagliore
uniform sampler2D uScene;
uniform vec4 uCal; // gain, 1/gamma, vignette, grain
uniform vec2 uTime; // tempo, intensità del bagliore
float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
vec3 aces(vec3 x){return clamp((x*(2.51*x+0.03))/(x*(2.43*x+0.59)+0.14),0.0,1.0);}
void main(void){
  vec3 c=max(texture2D(uScene,vUV).rgb,vec3(0.0));
  c+=texture2D(textureSampler,vUV).rgb*uTime.y;
  c=pow(c,vec3(uCal.y))*uCal.x;
  // curva ACES in luce lineare: alte luci che si piegano invece di tagliarsi. Il buio resta leggibile: sotto una soglia vince l'originale
  vec3 lin=pow(c,vec3(2.2)),t=pow(aces(lin*0.86),vec3(1.0/2.2));
  float l=dot(c,vec3(0.3,0.59,0.11));
  c=mix(c,t,0.35+0.65*smoothstep(0.02,0.3,l));
  // resa: ombre fredde, luci calde, colore appena trattenuto
  l=dot(c,vec3(0.3,0.59,0.11));
  c=max(mix(vec3(l),c,mix(0.86,1.04,smoothstep(0.03,0.4,l))),vec3(0.0));
  c*=mix(vec3(0.95,1.0,1.07),vec3(1.03,1.0,0.965),smoothstep(0.05,0.55,l));
  vec2 q=vUV-0.5;
  c*=1.0-uCal.z*dot(q,q)*1.5;
  c+=(h21(vUV*917.0+fract(uTime.x)*31.0)-0.5)*uCal.w*(0.35+c);
  gl_FragColor=vec4(c,1.0);
}`;

const MAX_ANOM = 8;

/** Profilo radiale della torcia (0 = asse, 1 = bordo del cono): punto caldo, corona, alone e penombra morbida. */
export { torchProfile } from '../core/torch';

function makeTorchTexture(scene: Scene): RawTexture {
  const N = 256, data = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const x = ((i + 0.5) / N) * 2 - 1, y = ((j + 0.5) / N) * 2 - 1, r = Math.hypot(x, y);
      const v = torchProfile(r);
      const k = (j * N + i) * 4, b = Math.max(0, Math.min(255, Math.round(v * 255)));
      data[k] = b; data[k + 1] = b; data[k + 2] = b; data[k + 3] = 255;
    }
  const t = RawTexture.CreateRGBATexture(data, N, N, scene, false, false, Texture.BILINEAR_SAMPLINGMODE);
  t.wrapU = Texture.CLAMP_ADDRESSMODE; t.wrapV = Texture.CLAMP_ADDRESSMODE;
  return t;
}
const SHADOW_DIST = 260;

export class LightingRig {
  readonly hemi: HemisphericLight;
  readonly moonLight: DirectionalLight;
  readonly torch: SpotLight;
  readonly phone: PointLight;
  shadowGenerator: ShadowGenerator | null = null;
  /** Ombre proiettate dalla torcia (stessi proiettori della luna). */
  torchShadow: ShadowGenerator | null = null;
  private torchTex: RawTexture;
  private nearTrees: Mesh[] | null = null;
  private smooth = new Map<string, { x: number; y: number; z: number; seen: number; sx: number; sz: number; age: number }>();
  private frame = 0;
  /** Posizione e direzione mondo della torcia (per acqua e precipitazioni). */
  /** 0 all'aperto, 1 dentro un edificio (cambia piano, come l'occhio). */
  indoor = 0;
  readonly torchPos = new Vector3();
  readonly torchDir = new Vector3(0, 0, 1);
  torchLevel = 0;
  private anomLight: PointLight | null = null;
  private beam: Mesh; private beamMat: ShaderMaterial; private uBeam: Vector4;
  private anom: ReturnType<typeof makeSpriteMesh>;
  /** Luci forti, sfocatura in due passate, resa finale. */
  private chain: PostProcess[] = [];
  private casters: AbstractMesh[] = [];
  private shadowRange = 75;
  private right = new Vector3(); private up = new Vector3(); private dir = new Vector3();
  private cal = { gain: 1, gamma: 1 };
  private time = 0; private torchWarm = 0;

  constructor(private scene: Scene, private camera: Camera) {
    this.anom = makeSpriteMesh(scene, 'tds.anomLights', MAX_ANOM, true);
    this.hemi = new HemisphericLight('tds.hemi', new Vector3(0, 1, 0), scene);
    this.hemi.specular.set(0, 0, 0);
    this.moonLight = new DirectionalLight('tds.moon', new Vector3(-0.4, -0.8, 0.3), scene);
    this.moonLight.autoUpdateExtends = false;
    this.moonLight.shadowMinZ = 1; this.moonLight.shadowMaxZ = SHADOW_DIST * 2;
    // tan(angle/2) dimezzata: metà raggio del fascio alla stessa distanza.
    this.torch = new SpotLight('tds.torch', new Vector3(0.22, -0.2, 0.12), new Vector3(-0.035, 0.03, 1), TORCH_ANGLE, 0, scene);
    // come una torcia vera: punto caldo al centro, alone più debole e bordo in penombra (profilo in una texture proiettata)
    this.torch.parent = camera;
    this.torch.range = TORCH_RANGE;
    this.torch.shadowMinZ = 0.35; this.torch.shadowMaxZ = TORCH_RANGE * 0.85;
    this.torchTex = makeTorchTexture(scene);
    this.torch.projectionTexture = this.torchTex;
    this.torch.projectionTextureLightNear = 0.05; this.torch.projectionTextureLightFar = TORCH_RANGE + 10;
    this.torch.diffuse.set(...TORCH_COLOR); this.torch.specular.set(0.35, 0.338, 0.315);
    this.torch.intensity = 0;
    this.phone = new PointLight('tds.phone', new Vector3(0, -0.28, 0.32), scene);
    this.phone.parent = camera;
    this.phone.range = 6.5;
    this.phone.diffuse.set(0.55, 0.7, 1); this.phone.specular.set(0, 0, 0);
    this.phone.intensity = 0;

    // fascio volumetrico: quad additivo davanti alla camera, diffusione calcolata nel fragment shader
    const pos = [-0.6, -0.4, 0.25, 0.6, -0.4, 0.25, 0.6, 0.4, 0.25, -0.6, 0.4, 0.25], idx = [0, 1, 2, 0, 2, 3];
    this.beam = new Mesh('tds.torchBeam', scene);
    const vd = new VertexData();
    vd.positions = pos; vd.indices = idx;
    vd.applyToMesh(this.beam, false);
    this.beamMat = new ShaderMaterial('tds.torchBeam', scene, { vertex: 'tdsBeam', fragment: 'tdsBeam' }, {
      attributes: ['position'], uniforms: ['world', 'view', 'projection', 'uBeam'], needAlphaBlending: true,
    });
    this.beamMat.alphaMode = 6; this.beamMat.backFaceCulling = false; this.beamMat.disableDepthWrite = true;
    this.uBeam = u4(this.beamMat, 'uBeam');
    this.beam.material = this.beamMat; this.beam.isPickable = false; this.beam.applyFog = false; this.beam.alwaysSelectAsActiveMesh = true;
    this.beam.parent = camera;
    this.beam.setEnabled(false);
    this.anom.mesh.setEnabled(false);
    this.anom.mesh.applyFog = false;
  }

  // ------------------------------------------------------------ impostazioni

  applySettings(gfx: GraphicsSettings, q: QualityParams): void {
    this.cal = calibration(gfx.brightness);
    this.shadowRange = q.shadowRange;
    const engine = this.scene.getEngine();
    // post-process unico: i bordi li leviga il multicampionamento, che non sfoca l'immagine come il vecchio FXAA
    const samples = gfx.antialias ? 4 : 1;
    if (this.chain.length) this.chain[0].samples = samples;
    else {
      const mk = (name: string, frag: string, uniforms: string[], samplers: string[] | null, ratio: number, type: number) =>
        new PostProcess(name, frag, uniforms, samplers, ratio, this.camera, Texture.BILINEAR_SAMPLINGMODE, engine, false, null, type);
      // la scena si disegna in mezza precisione: le luci oltre il bianco conservano la loro forza
      const half = engine.getCaps().textureHalfFloatRender ? 2 : 0;
      const bright = mk('tds.bright', 'tdsBright', ['uTexel'], null, 1, half), h = mk('tds.blurH', 'tdsBlur', ['uStep'], null, 0.25, half), v = mk('tds.blurV', 'tdsBlur', ['uStep'], null, 0.25, half);
      const final = mk('tds.final', 'tdsFinal', ['uCal', 'uTime'], ['uScene'], 0.25, half);
      bright.samples = samples;
      bright.onApply = (e) => { e.setFloat2('uTexel', 1 / bright.width, 1 / bright.height); };
      h.onApply = (e) => { e.setFloat2('uStep', 1 / h.width, 0); };
      v.onApply = (e) => { e.setFloat2('uStep', 0, 1 / v.height); };
      final.onApply = (e) => {
        e.setTextureFromPostProcess('uScene', bright);
        e.setFloat4('uCal', this.cal.gain, 1 / this.cal.gamma, 0.42, 0.014);
        e.setFloat2('uTime', this.time, 0.55);
      };
      this.chain = [bright, h, v, final];
    }
    // ombre
    const size = q.shadowMap;
    if (!gfx.shadows) { this.shadowGenerator?.dispose(); this.shadowGenerator = null; this.torchShadow?.dispose(); this.torchShadow = null; }
    else if (!this.shadowGenerator || this.shadowGenerator.getShadowMap()?.getSize().width !== size) {
      this.shadowGenerator?.dispose();
      const sg = new ShadowGenerator(size, this.moonLight);
      sg.usePercentageCloserFiltering = true;
      sg.filteringQuality = ShadowGenerator.QUALITY_MEDIUM;
      sg.bias = 0.004; sg.normalBias = 0.05;
      sg.setDarkness(0.3);
      this.shadowGenerator = sg;
      this.torchShadow?.dispose();
      const ts = new ShadowGenerator(Math.min(1024, size), this.torch);
      ts.usePercentageCloserFiltering = true;
      ts.filteringQuality = ShadowGenerator.QUALITY_MEDIUM;
      ts.bias = 0.0006; ts.normalBias = 0.03;
      ts.setDarkness(0);
      this.torchShadow = ts; this.torchWarm = 0;
      this.syncCasters(this.nearTrees);
    }
  }

  addShadowCaster(mesh: AbstractMesh): void {
    if (this.casters.indexOf(mesh) < 0) this.casters.push(mesh);
    for (const g of [this.shadowGenerator, this.torchShadow]) {
      const list = g?.getShadowMap()?.renderList;
      if (list && list.indexOf(mesh) < 0) list.push(mesh);
    }
  }

  /** Ricompone la lista dei proiettori: chunk di alberi vicini + mesh registrate (ancora vive). */
  syncCasters(nearTrees: Mesh[] | null): void {
    this.nearTrees = nearTrees;
    for (let i = this.casters.length - 1; i >= 0; i--) if (this.casters[i].isDisposed()) this.casters.splice(i, 1);
    for (const g of [this.shadowGenerator, this.torchShadow]) {
      const list = g?.getShadowMap()?.renderList;
      if (!list) continue;
      list.length = 0;
      if (nearTrees) for (const m of nearTrees) list.push(m);
      for (const m of this.casters) list.push(m);
    }
  }

  // ------------------------------------------------------------ per frame

  update(dt: number, cam: { x: number; y: number; z: number }, pal: SkyPalette, alter: LocalAlterations, torch: TorchRender, fogAmount: number, precip: number, flash: number, strip: number): void {
    this.time += dt;
    // di notte l'occhio si abitua: un chiarore diffuso lascia leggere le sagome anche senza luna
    const ai = pal.ambientIntensity + (0.2 - 0.13 * envShared.snow) * (1 - 0.9 * this.indoor) * pal.night + flash;
    this.hemi.intensity = ai;
    const gr = 0.5 * pal.night, ac = pal.ambientColor; // di notte i colori si spengono
    this.hemi.diffuse.set(ac[0] + (0.8 - ac[0]) * gr, ac[1] + (0.92 - ac[1]) * gr, ac[2] + (1.15 - ac[2]) * gr);
    this.hemi.groundColor.set(pal.groundColor[0], pal.groundColor[1], pal.groundColor[2]);
    // luna / sole, con deviazione locale delle ombre
    const sk = alter.shadowSkew, c = Math.cos(sk), s = Math.sin(sk);
    const lx = pal.lightDir[0] * c + pal.lightDir[2] * s, lz = -pal.lightDir[0] * s + pal.lightDir[2] * c, ly = pal.lightDir[1];
    this.dir.set(-lx, -ly, -lz).normalize();
    this.moonLight.direction.copyFrom(this.dir);
    this.moonLight.intensity = pal.lightIntensity;
    this.moonLight.diffuse.set(pal.lightColor[0], pal.lightColor[1], pal.lightColor[2]);
    this.moonLight.specular.set(pal.lightColor[0] * 0.6, pal.lightColor[1] * 0.6, pal.lightColor[2] * 0.6);
    // frustum ortografico centrato sulla camera, agganciato ai texel per ombre stabili
    const R = this.shadowRange;
    Vector3.CrossToRef(Vector3.UpReadOnly, this.dir, this.right); this.right.normalize();
    Vector3.CrossToRef(this.dir, this.right, this.up);
    const texel = (2 * R) / (this.shadowGenerator?.getShadowMap()?.getSize().width ?? 2048);
    const pr = Math.round((cam.x * this.right.x + cam.y * this.right.y + cam.z * this.right.z) / texel) * texel;
    const pu = Math.round((cam.x * this.up.x + cam.y * this.up.y + cam.z * this.up.z) / texel) * texel;
    const pd = Math.round((cam.x * this.dir.x + cam.y * this.dir.y + cam.z * this.dir.z) / 4) * 4 - SHADOW_DIST;
    this.moonLight.position.set(
      this.right.x * pr + this.up.x * pu + this.dir.x * pd,
      this.right.y * pr + this.up.y * pu + this.dir.y * pd,
      this.right.z * pr + this.up.z * pu + this.dir.z * pd);
    this.moonLight.orthoLeft = -R; this.moonLight.orthoRight = R; this.moonLight.orthoBottom = -R; this.moonLight.orthoTop = R;
    const wantShadow = pal.lightIntensity > 0.02;
    if (this.moonLight.shadowEnabled !== wantShadow) this.moonLight.shadowEnabled = wantShadow;

    // torcia e telefono
    const ti = torch.on ? clamp01(torch.intensity) : 0;
    this.torchLevel = ti;
    this.torch.intensity = ti * TORCH_POWER * (3.2 - 2.1 * Math.max(envShared.snow, 0.85 * this.indoor)); // le chiome scure assorbono la luce, la neve la rimanda
    // la matrice della texture proiettata non segue da sola il genitore: va rinfrescata a ogni frame
    this.torch.projectionTextureUpDirection = this.camera.getDirection(Vector3.UpReadOnly);
    const tOn = ti > 0.01;
    // la mappa d'ombra si disegna anche nei primi fotogrammi, a torcia spenta: accenderla poi non costa un'immagine vuota
    const tsm = this.torchShadow?.getShadowMap(), warm = this.torchWarm < 20;
    if (tsm) {
      const extra = this.scene.customRenderTargets, at = extra.indexOf(tsm);
      if (warm && at < 0) extra.push(tsm); else if (!warm && at >= 0) extra.splice(at, 1);
      tsm.refreshRate = tOn || warm ? 1 : 0;
    }
    if (warm) this.torchWarm++;
    const tShadow = tOn && !warm;
    if (this.torch.shadowEnabled !== tShadow) this.torch.shadowEnabled = tShadow;
    this.phone.intensity = clamp01(torch.phoneGlow) * 0.3;
    const wm = this.camera.getWorldMatrix();
    Vector3.TransformCoordinatesFromFloatsToRef(0.22, -0.2, 0.12, wm, this.torchPos);
    Vector3.TransformNormalFromFloatsToRef(-0.035, 0.03, 1, wm, this.torchDir);
    this.torchDir.normalize();
    // diffusione visibile solo con nebbia o precipitazioni vere: in aria limpida il fascio non si vede
    const beamI = ti * (0.045 * smoothstep01((fogAmount - 0.35) / 0.65) + 0.012 * precip) * (1 - strip);
    const beamOn = beamI > 0.002;
    if (beamOn !== this.beam.isEnabled()) this.beam.setEnabled(beamOn);
    this.uBeam.set(...TORCH_COLOR, beamI);

    // luci anomale
    const n = Math.min(MAX_ANOM, alter.lights.length);
    if (n > 0 !== this.anom.mesh.isEnabled()) this.anom.mesh.setEnabled(n > 0);
    this.frame++;
    if (n > 0) {
      let best = -1, bd = Infinity;
      const ks = 1 - Math.exp(-dt * 14);
      for (let i = 0; i < MAX_ANOM; i++) {
        if (i < n) {
          const src = alter.lights[i];
          // la simulazione aggiorna le posizioni a passo fisso: qui si interpola per un moto continuo
          let sm = this.smooth.get(src.id);
          if (!sm || this.frame - sm.seen > 2 || Math.hypot(src.pos.x - sm.x, src.pos.z - sm.z) > 90) { sm = { x: src.pos.x, y: src.pos.y, z: src.pos.z, seen: this.frame, sx: src.pos.x, sz: src.pos.z, age: 0 }; this.smooth.set(src.id, sm); }
          if (src.pos.x !== sm.sx || src.pos.z !== sm.sz) { sm.sx = src.pos.x; sm.sz = src.pos.z; sm.age = 0; } else sm.age = Math.min(0.25, sm.age + dt);
          const vx = src.vel ? src.vel.x * sm.age : 0, vy = src.vel ? src.vel.y * sm.age : 0, vz = src.vel ? src.vel.z * sm.age : 0;
          sm.x += (src.pos.x + vx - sm.x) * ks; sm.y += (src.pos.y + vy - sm.y) * ks; sm.z += (src.pos.z + vz - sm.z) * ks; sm.seen = this.frame;
          const l = { pos: sm, color: src.color, intensity: src.intensity, radius: src.radius };
          let k = clamp01(l.intensity);
          const d = Math.hypot(l.pos.x - cam.x, l.pos.y - cam.y, l.pos.z - cam.z);
          // le luci alte stanno sopra la foschia del suolo: si compensa l'attenuazione che lo shader applicherebbe
          if (src.sky) k *= Math.min(200, Math.exp(Math.pow(d * this.scene.fogDensity * 0.6, 2)));
          setSprite(this.anom.pos, this.anom.col, i, l.pos.x, l.pos.y, l.pos.z, l.color[0] * k, l.color[1] * k, l.color[2] * k, Math.max(0.2, l.radius));
          if (d < bd && k > 0.01) { bd = d; best = i; }
        } else setSprite(this.anom.pos, this.anom.col, i, 0, -9999, 0, 0, 0, 0, 0);
      }
      this.anom.mesh.updateVerticesData('position', this.anom.pos);
      this.anom.mesh.updateVerticesData('color', this.anom.col);
      this.anom.uS.set(1.6 * (1 - strip), this.time, this.scene.fogDensity * 0.6, 0.3);
      if (best >= 0 && bd < 120) {
        const l = alter.lights[best];
        if (!this.anomLight) { this.anomLight = new PointLight('tds.anomLight', new Vector3(), this.scene); this.anomLight.specular.set(0, 0, 0); }
        this.anomLight.setEnabled(true);
        this.anomLight.position.set(l.pos.x, l.pos.y, l.pos.z);
        this.anomLight.diffuse.set(l.color[0], l.color[1], l.color[2]);
        this.anomLight.intensity = clamp01(l.intensity) * 0.9;
        this.anomLight.range = Math.max(6, l.radius * 14);
      } else if (this.anomLight?.isEnabled()) this.anomLight.setEnabled(false);
    } else if (this.anomLight?.isEnabled()) this.anomLight.setEnabled(false);
  }

  dispose(): void {
    for (const p of this.chain) p.dispose(this.camera);
    this.chain = [];
    this.shadowGenerator?.dispose(); this.shadowGenerator = null;
    const tm = this.torchShadow?.getShadowMap(), ti = tm ? this.scene.customRenderTargets.indexOf(tm) : -1; if (ti >= 0) this.scene.customRenderTargets.splice(ti, 1);
    this.torchShadow?.dispose(); this.torchShadow = null;
    this.torchTex.dispose(); this.smooth.clear();
    this.beam.dispose(); this.beamMat.dispose();
    this.anom.mesh.dispose(); this.anom.mat.dispose();
    this.anomLight?.dispose();
    this.torch.dispose(); this.phone.dispose(); this.moonLight.dispose(); this.hemi.dispose();
    this.casters.length = 0;
  }
}
