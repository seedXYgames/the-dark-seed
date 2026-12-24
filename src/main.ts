// Punto d'ingresso: collega UI, sessione di gioco, rendering, audio e input.
import { makeSky, makeWeather } from './world/worldgen';
import { Engine } from '@babylonjs/core/Engines/engine';
import { Scene } from '@babylonjs/core/scene';
import { UniversalCamera } from '@babylonjs/core/Cameras/universalCamera';
import { PointLight } from '@babylonjs/core/Lights/pointLight';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { AudioEngine } from './audio/engine';
import { SilencePlanner, computeSoundscape } from './audio/soundscape';
import { Tts } from './audio/tts';
import { NeuralTts } from './audio/neuralTts';
import type { ExtremeRenderState, PhoneTab, UiCallbacks } from './core/api';
import type { Settings } from './core/contracts';
import { Rng, clamp } from './core/rng';
import { clockString } from './sim/environment';
import { EYE_HEIGHT, GameSession, type PlayerInput } from './game/session';
import { t } from './i18n/strings';
import { Sharpness } from './render/sharpness';
import { EnvironmentRenderer } from './render/environment';
import { RealAssets, setRealAssets } from './render/realAssets';
import { prepareTrees } from './render/impostors';
import { WorldObjectsRenderer } from './render/worldObjects';
import { seedMysteries } from './sim/mysteries';
import { createSimulation } from './sim/simulation';
import { loadSettings } from './ui/settingsStore';
import { Ui } from './ui/ui';
import { loadProgress, recordShift, saveProgress } from './game/achievements';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const root = document.getElementById('ui-root') as HTMLElement;
const engine = new Engine(canvas, false, { preserveDrawingBuffer: false, stencil: false, powerPreference: 'high-performance' }, false);
let lastNav = 0;
let settings: Settings = loadSettings();
const audio = new AudioEngine();
// voce neurale offline del narratore; la voce del browser resta come riserva
const tts = new NeuralTts(new Tts(), () => audio.voiceOutput());

interface View {
  scene: Scene; camera: UniversalCamera; env: EnvironmentRenderer; objs: WorldObjectsRenderer; session: GameSession; silence: SilencePlanner;
}
const sharpness = new Sharpness();
let view: View | null = null;
let mode: 'boot' | 'menu' | 'game' | 'summary' = 'boot';
let paused = false;
let yaw = 0, pitch = 0;
const keys = new Set<string>();
let menuAngle = 0;
let subtitleUntil = 0;
let lastPhoneUpdate = 0;
let focus: { id?: string; actorId?: string } = {};
let inspect: { mesh: TransformNode; light: PointLight; rx: number; ry: number; dist: number } | null = null;
let pendingPhoto = false;
const BASE_FOV = 1.15, ZOOM_FOV = 0.42;
let zooming = false;
let wantLock = false;
let frame = 0;
let devTimeScale = 1;
let noVoiceNoted = false;
const loopIds = new Set<string>();
const NO_EXTREME: ExtremeRenderState = { active: false, codeRain: 0, strip: 0, sky: 0, decompose: 0, stutter: 0, t: 0, seed: 0 };

const L = () => settings.lang;

function buildView(seed: number, playable: boolean): View {
  const scene = new Scene(engine);
  scene.clearColor = new Color4(0, 0, 0, 1);
  scene.skipPointerMovePicking = true;
  scene.ambientColor = new Color3(0, 0, 0);
  const camera = new UniversalCamera('cam', new Vector3(0, 2, 0), scene);
  camera.minZ = 0.1; camera.maxZ = 4000; camera.fov = BASE_FOV;
  camera.inputs.clear();
  scene.activeCamera = camera;
  const session = new GameSession({ seed, lang: settings.lang, simFactory: playable ? createSimulation : undefined, postProcess: seedMysteries });
  const env = new EnvironmentRenderer(scene, session.model, settings.gfx, sharpness);
  const objs = new WorldObjectsRenderer(scene, session.model, settings.gfx, (m: AbstractMesh) => env.addShadowCaster(m));
  return { scene, camera, env, objs, session, silence: new SilencePlanner(seed) };
}

function disposeView() {
  if (!view) return;
  endInspect(false);
  for (const id of loopIds) audio.setLoop(id, null);
  loopIds.clear();
  view.objs.dispose(); view.env.dispose(); view.scene.dispose();
  view = null;
}

// I browser non lasciano partire l'audio prima del primo gesto dell'utente: il primo clic o tasto
// qualsiasi (non solo sui pulsanti) accende subito il suono del menu.
const AUDIO_GESTURES = ['pointerdown', 'keydown', 'touchend'] as const;
function unlockAudio() {
  void audio.resume();
  for (const ev of AUDIO_GESTURES) window.removeEventListener(ev, unlockAudio, true);
}
for (const ev of AUDIO_GESTURES) window.addEventListener(ev, unlockAudio, true);
// alcuni browser lo permettono già senza gesto (sito usato spesso, o autoplay consentito): si prova subito
void audio.resume();

function later(fn: () => void) { requestAnimationFrame(() => setTimeout(fn, 30)); }

function showMenu() {
  mode = 'boot';
  ui.show('loading');
  ui.setLoadingProgress(0.2);
  if (document.pointerLockElement) document.exitPointerLock();
  later(() => {
    disposeView();
    // lo sfondo del menu usa un seed proprio, indipendente da quello di gioco
    // …scelto fra quelli che cominciano al tramonto, così il paesaggio si legge
    let menuSeed = Math.floor(Math.random() * 1_000_001);
    for (let i = 0; i < 200 && (makeSky(menuSeed).startHour > 19.9 || makeWeather(menuSeed).baseCloud > 0.4 || makeWeather(menuSeed).baseFog > 0.25); i++) menuSeed = Math.floor(Math.random() * 1_000_001);
    view = buildView(menuSeed, false);
    menuAngle = Math.random() * Math.PI * 2;
    ui.setLoadingProgress(1);
    mode = 'menu';
    ui.show('menu');
    audio.setAmbient({ wind: 0.25, rain: 0, insects: 0.2, frogs: 0, birds: 0.1, water: 0, leaves: 0.2, human: 0, room: 0, hush: 0 });
  });
}

function startGame(seed: number) {
  mode = 'boot';
  ui.show('loading');
  ui.setLoadingProgress(0.15);
  void audio.resume();
  tts.preload(L());
  later(() => {
    disposeView();
    ui.setLoadingProgress(0.5);
    later(() => {
      view = buildView(seed, true);
      const p = view.session.state.player;
      yaw = p.yaw; pitch = 0;
      paused = false;
      mode = 'game';
      ui.setPauseInfo(seed);
      ui.show('game');
      ui.setHints(['hint.move', 'hint.run', 'hint.interact', 'hint.zoom', 'hint.torch', 'hint.phone', 'hint.map', 'hint.photo', 'hint.pause'].map((k) => t(L(), k)));
      ui.setTorch(view.session.state.torch.charge, false, 0);
      lockPointer();
      if (import.meta.env.DEV) exposeDev();
    });
  });
}

function lockPointer() {
  wantLock = true;
  try { const r = canvas.requestPointerLock() as unknown; if (r && typeof (r as Promise<void>).catch === 'function') (r as Promise<void>).catch(() => {}); } catch { /* serve un gesto dell'utente */ }
}
function unlockPointer() { wantLock = false; zooming = false; if (document.pointerLockElement) document.exitPointerLock(); }

const callbacks: UiCallbacks = {
  onStartGame: (seed) => startGame(seed),
  onSettingsChanged: (s) => {
    if (s.gfx.quality !== settings.gfx.quality) sharpness.reset();
    settings = s;
    view?.env.applySettings(s.gfx); view?.objs.applySettings(s.gfx);
    if (view && view.session.state.lang !== s.lang) view.session.setLang(s.lang);
  },
  onResume: () => { paused = false; ui.show('game'); lockPointer(); void audio.resume(); },
  onAbandon: () => { view?.session.abandon(); tts.cancel(); showMenu(); },
  onBackToMenu: () => showMenu(),
  onExit: () => { audio.suspend(); tts.cancel(); },
  onExitCancelled: () => { void audio.resume(); },
  onPhoneClosed: () => { if (mode === 'game' && !paused) lockPointer(); },
  onTakePhoto: () => { pendingPhoto = true; },
  onMessageRead: (id) => view?.session.markRead(id),
  getReportDraft: (id) => view?.session.reportDraft(id) ?? '',
  onSubmitReport: (id, photos) => { view?.session.submitReport(id, photos); refreshPhone(true); },
  onDeletePhoto: (id) => { view?.session.deletePhoto(id); refreshPhone(true); },
  onUiSound: (kind) => { void audio.resume(); audio.playOneShot(kind, { gain: kind === 'typing' ? 0.35 : 0.5 }); },
};
const ui = new Ui(root, callbacks, settings);

function refreshPhone(force = false) {
  if (!view || mode !== 'game') return;
  const now = performance.now();
  if (!force && now - lastPhoneUpdate < 400) return;
  lastPhoneUpdate = now;
  ui.setUnread(view.session.unread());
  if (ui.isPhoneOpen()) ui.updatePhone(view.session.phoneView());
}

/** Registra il turno nei progressi salvati nel browser e restituisce gli obiettivi nuovi. */
function unlockAchievements(s: GameSession): string[] {
  try {
    const prog = loadProgress();
    const fresh = recordShift(s.shiftRecord(), prog);
    saveProgress(prog);
    return fresh;
  } catch { return []; }
}

function phoneDead(): boolean {
  if (!view || view.session.state.body.phone > 0) return false;
  ui.notify(t(L(), 'notice.body.phoneOff'));
  return true;
}

function openPhone(tab?: PhoneTab) {
  if (!view || inspect || phoneDead()) return;
  unlockPointer();
  ui.openPhone(tab);
  refreshPhone(true);
}

// ---------------------------------------------------------------- ispezione 3D

function beginInspect(id: string) {
  if (!view) return;
  const mesh = view.objs.createInspectMesh(id) as TransformNode | null;
  const info = view.session.inspectInfo();
  if (!mesh || !info) { view.session.endInspect(); return; }
  mesh.parent = view.camera;
  mesh.position.set(0, -0.02, 0.62);
  const light = new PointLight('inspectLight', new Vector3(0.25, 0.3, 0.1), view.scene);
  light.parent = view.camera;
  light.intensity = 0.9; light.range = 3; light.diffuse = new Color3(1, 0.95, 0.85);
  const meshes = mesh.getChildMeshes(false);
  if ((mesh as unknown as AbstractMesh).getTotalVertices) meshes.push(mesh as unknown as AbstractMesh);
  for (const m of meshes) { m.renderingGroupId = 2; m.isPickable = false; }
  light.includedOnlyMeshes = meshes;
  inspect = { mesh, light, rx: 0.5, ry: 0.4, dist: 0.62 };
  ui.showInspect(info.title, info.note);
  ui.setPrompt(null);
}
function endInspect(notify = true) {
  if (!inspect) return;
  inspect.mesh.dispose(false, true);
  inspect.light.dispose();
  inspect = null;
  ui.hideInspect();
  if (notify) view?.session.endInspect();
}

// ---------------------------------------------------------------- input

function doInteract() {
  if (!view || mode !== 'game' || paused || ui.isPhoneOpen()) return;
  if (inspect) { endInspect(); return; }
  const s = view.session;
  if (focus.id) {
    const action = s.interact(focus.id);
    if (action === 'inspect_item') beginInspect(focus.id);
  } else if (focus.actorId) s.talk(focus.actorId);
}

window.addEventListener('keydown', (e) => {
  if (mode !== 'game' || !view || e.repeat) { keys.add(e.code); return; }
  keys.add(e.code);
  if (paused) return;
  if (ui.isPhoneOpen()) return; // T/Esc sono gestiti dall'interfaccia
  switch (e.code) {
    case 'KeyE': doInteract(); break;
    case 'KeyF': if (!inspect) view.session.toggleTorch(); break;
    case 'KeyT': openPhone(); break;
    case 'KeyM': if (!inspect && (ui.isNavigatorOn() || !phoneDead())) { ui.setNavigator(!ui.isNavigatorOn()); lastNav = 0; } break;
    case 'KeyC': if (!inspect && !phoneDead()) pendingPhoto = true; break;
    case 'KeyR': if (!view.session.answerRadio()) ui.notify(t(L(), 'notice.radioSilent')); break;
    default: break;
  }
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => { keys.clear(); zooming = false; });
// telefono aperto: si guarda intorno trascinando col mouse sulla scena (il puntatore serve al telefono)
let dragLook = false;
// fotocamera del telefono: il mouse gira lo sguardo come nel gioco normale (puntatore bloccato), clic = scatto
let camLook = false;
let camLookDeclined = false;
const onPhoneUi = (t: EventTarget | null): boolean => t instanceof Element && !!t.closest('.tds-phone, button, input, textarea, a');
window.addEventListener('mousedown', (e) => {
  if (mode !== 'game' || paused || !ui.isPhoneOpen() || onPhoneUi(e.target)) return;
  if (ui.phoneViewfinder()) {
    if (document.pointerLockElement === canvas) { if (e.button === 0) pendingPhoto = true; }
    else { camLookDeclined = false; camLook = true; lockPointer(); }
    return;
  }
  if (e.button === 0 || e.button === 2) { dragLook = true; canvas.style.cursor = 'grabbing'; }
});
canvas.addEventListener('mousedown', (e) => {
  if (mode !== 'game' || paused || ui.isPhoneOpen()) return;
  void audio.resume();
  if (document.pointerLockElement !== canvas) { lockPointer(); return; }
  if (e.button === 0) doInteract();
  if (e.button === 2 && !inspect) zooming = true;
});
// tasto destro: zoom per guardare lontano (come stringere gli occhi o un binocolo tascabile)
window.addEventListener('mouseup', (e) => { if (e.button === 2) zooming = false; if (dragLook) { dragLook = false; canvas.style.cursor = ''; } });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('mousemove', (e) => {
  if (dragLook && mode === 'game' && !paused && ui.isPhoneOpen()) {
    const s = 0.0032 * (view ? view.camera.fov / BASE_FOV : 1);
    yaw += e.movementX * s;
    pitch = clamp(pitch + e.movementY * s, -1.45, 1.45);
    return;
  }
  if (mode !== 'game' || document.pointerLockElement !== canvas) return;
  if (inspect) { inspect.rx += e.movementX * 0.008; inspect.ry = clamp(inspect.ry + e.movementY * 0.008, -1.5, 1.5); return; }
  const sens = 0.0022 * (view ? view.camera.fov / BASE_FOV : 1); // più lento quando si zooma
  yaw += e.movementX * sens;
  pitch = clamp(pitch + e.movementY * sens, -1.45, 1.45);
});
canvas.addEventListener('wheel', (e) => { if (inspect) { inspect.dist = clamp(inspect.dist + e.deltaY * 0.0006, 0.3, 0.95); e.preventDefault(); } }, { passive: false });
document.addEventListener('pointerlockchange', () => {
  if (mode !== 'game' || !view) return;
  if (document.pointerLockElement === canvas) return;
  if (camLook) { camLook = false; camLookDeclined = true; } // Esc in fotocamera: torna il cursore, il telefono resta aperto
  // blocco perso senza che lo volessimo (Esc o cambio finestra): pausa
  if (wantLock && !ui.isPhoneOpen() && !view.session.state.ended) { paused = true; wantLock = false; endInspect(); ui.show('pause'); tts.cancel(); }
});
document.addEventListener('visibilitychange', () => { if (document.hidden && mode === 'game' && !paused && view && !ui.isPhoneOpen()) { paused = true; unlockPointer(); ui.show('pause'); } });
window.addEventListener('resize', () => engine.resize());

// ---------------------------------------------------------------- foto

function capturePhoto(v: View) {
  const { subjects, hiddenActorIds } = v.session.photoSubjects();
  for (const id of hiddenActorIds) v.objs.setActorHidden(id, true);
  v.scene.onAfterRenderObservable.addOnce(() => {
    try {
      const c = document.createElement('canvas');
      const f = ui.phoneViewfinder();
      if (f && f.width > 0 && f.height > 0) {
        // dal telefono: la foto è esattamente l'inquadratura del mirino, in verticale come una fotocamera vera
        const cr = finderCrop(f.width / f.height);
        c.height = 480; c.width = Math.round((480 * f.width) / f.height);
        c.getContext('2d')!.drawImage(canvas, cr.sx, cr.sy, cr.sw, cr.sh, 0, 0, c.width, c.height);
      } else {
        c.width = 480; c.height = Math.round((480 * canvas.height) / Math.max(1, canvas.width));
        c.getContext('2d')!.drawImage(canvas, 0, 0, c.width, c.height);
      }
      maybeGhost(c, v);
      v.session.addPhoto(c.toDataURL('image/jpeg', 0.72), subjects);
      ui.setScreenEffect('flash', 0.6);
    } finally {
      for (const id of hiddenActorIds) v.objs.setActorHidden(id, false);
      refreshPhone(true);
    }
  });
}

/**
 * A volte nella foto c'è qualcosa che dal vivo non c'era: una sagoma scura e sfocata vicino al bordo,
 * mezza fuori dall'inquadratura. Più probabile quando succedono cose strane. Deterministico per seed e foto.
 */
function maybeGhost(c: HTMLCanvasElement, v: View) {
  const st = v.session.state;
  const n = st.photos.length + 1;
  const r = new Rng(`ghost/${v.session.spec.seed}/${n}`);
  const mood = v.session.sim.mysteryMood();
  const chance = 0.1 + 0.25 * mood.intensity + (mood.watched ? 0.15 : 0);
  if (n < 2 || r.next() > chance) return;
  const g = c.getContext('2d');
  if (!g) return;
  const W = c.width, H = c.height;
  const hgt = H * (0.22 + 0.25 * r.next());
  const left = r.next() < 0.5;
  // vicino a un bordo, a volte tagliata fuori
  const cx = left ? W * (0.02 + 0.12 * r.next()) : W * (0.86 + 0.12 * r.next());
  const base = H * (0.55 + 0.3 * r.next());
  const w = hgt * 0.28;
  g.save();
  g.filter = `blur(${(2 + 3 * r.next()).toFixed(1)}px)`;
  g.globalAlpha = 0.35 + 0.25 * r.next();
  g.fillStyle = '#050505';
  g.beginPath();
  // testa
  g.ellipse(cx, base - hgt * 0.9, w * 0.32, w * 0.4, 0, 0, Math.PI * 2);
  // spalle e corpo: si assottigliano verso il basso e sfumano
  g.moveTo(cx - w * 0.55, base - hgt * 0.74);
  g.quadraticCurveTo(cx, base - hgt * 0.82, cx + w * 0.55, base - hgt * 0.74);
  g.lineTo(cx + w * 0.4, base);
  g.lineTo(cx - w * 0.4, base);
  g.closePath();
  g.fill();
  g.restore();
}

// ---------------------------------------------------------------- ciclo

function gameFrame(v: View, dt: number) {
  const s = v.session;
  const st = s.state;
  const phoneOpen = ui.isPhoneOpen();
  if (!paused) {
    const active = document.activeElement;
    const typing = active instanceof HTMLElement && (active.isContentEditable || active.tagName === 'TEXTAREA' || active.tagName === 'INPUT');
    const moving = !inspect && !typing && (phoneOpen || document.pointerLockElement === canvas);
    const input: PlayerInput = {
      forward: moving ? (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) : 0,
      strafe: moving ? (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) : 0,
      run: keys.has('ShiftLeft') || keys.has('ShiftRight'), yaw, pitch,
    };
    for (let i = 0; i < devTimeScale; i++) s.update(dt, input);
  }
  const p = st.player;
  v.camera.position.set(p.pos.x, p.y + EYE_HEIGHT, p.pos.z);
  // freddo intenso: un tremore leggero dello sguardo
  const shiver = paused ? 0 : s.body.shiver(), tt = performance.now() / 1000;
  const shY = shiver * 0.006 * (Math.sin(tt * 37) + 0.6 * Math.sin(tt * 53 + 1.3)), shP = shiver * 0.005 * (Math.sin(tt * 41 + 0.7) + 0.5 * Math.sin(tt * 61));
  v.camera.rotation.set(pitch + shP, yaw + shY, 0);
  s.setPhoneUse(!phoneOpen ? 'off' : ui.phoneViewfinder() ? 'camera' : 'open');
  if (phoneOpen && st.body.phone <= 0) { ui.closePhone(); ui.notify(t(L(), 'notice.body.phoneOff')); }
  if (ui.isNavigatorOn() && st.body.phone <= 0) ui.setNavigator(false);
  if (frame % 4 === 0) ui.setBody(st.body.stamina, st.body.exhausted, st.body.warmth, s.radio.pending() && !st.ended);
  const wantFov = zooming && !paused && !phoneOpen && !inspect ? ZOOM_FOV : BASE_FOV;
  v.camera.fov += (wantFov - v.camera.fov) * Math.min(1, dt * 9);
  if (inspect) { inspect.mesh.rotation.set(inspect.ry, inspect.rx, 0); inspect.mesh.position.z += (inspect.dist - inspect.mesh.position.z) * 0.2; }

  const sky = s.sky(), weather = s.weather();
  const ex = s.sim.extremeState();
  const inter = s.sim.interference();
  v.env.setExtreme(ex); v.objs.setExtreme(ex);
  v.env.update(dt, v.camera.position, sky, weather, s.sim.localAlterations(), s.torchRender(phoneOpen));
  v.objs.sync(st, s.sim.actorViews(), v.camera.position, dt, sky);
  if (ex.active && ex.codeRain > 0.02) ui.setScreenEffect('code_rain', ex.codeRain);
  else if (inter.phone > 0.35 && phoneOpen) ui.setScreenEffect('static', inter.phone * 0.6);
  else if (frame % 10 === 0) ui.setScreenEffect('none', 0);

  // messa a fuoco dell'interazione
  if (frame % 3 === 0 && !paused && !phoneOpen && !inspect) {
    const f = v.camera.getDirection(Vector3.Forward());
    const hit = v.objs.pickObject(v.camera.position, f, 4.6);
    focus = {};
    let prompt: string | null = null;
    if (hit) {
      const action = s.actionFor(hit.objectId);
      if (action && s.canReach(hit.objectId)) { focus.id = hit.objectId; prompt = `[E]  ${t(L(), `action.${action}`)}`; }
    }
    if (!focus.id) { const a = s.talkTarget(); if (a) { focus.actorId = a.id; prompt = `[E]  ${t(L(), 'action.talk')}`; } }
    ui.setPrompt(prompt);
  }

  // audio
  const fwd = v.camera.getDirection(Vector3.Forward());
  audio.setListener(v.camera.position, fwd);
  if (frame % 6 === 0) {
    const mood = s.sim.mysteryMood();
    const scoreOn = mood.active && !paused && !st.ended && mode === 'game';
    ui.setMystery(st.ended ? { active: false, intensity: 0, watched: false } : mood);
    const ctx = s.soundscapeContext();
    ctx.hushSources = ctx.hushSources.concat(v.silence.sourcesAt(st.time, p.pos));
    audio.setAmbient(computeSoundscape(ctx));
    audio.setDistortion(clamp((ex.active ? 0.35 + 0.5 * Math.max(ex.strip, ex.decompose, ex.sky) : 0) + inter.phone * 0.25, 0, 1));
    const loops = s.loops();
    const seen = new Set<string>();
    if (scoreOn) {
      seen.add('mystery-score'); loopIds.add('mystery-score');
      audio.setLoop('mystery-score', 'mystery_music', undefined, 0.2 + mood.intensity * 0.65);
    }
    for (const l of loops) { seen.add(l.id); loopIds.add(l.id); audio.setLoop(l.id, l.kind, l.pos, l.gain); }
    const wd = ctx.waterDistance;
    if (wd < 80) { seen.add('water'); loopIds.add('water'); audio.setLoop('water', 'water', { x: p.pos.x, y: p.y, z: p.pos.z }, clamp(1 - wd / 80, 0, 1) * 0.6); }
    // respiro: si sente nel silenzio, quando qualcosa ti osserva e dopo una corsa
    const walking = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].some((k) => keys.has(k));
    const running = walking && (keys.has('ShiftLeft') || keys.has('ShiftRight')) && !paused && !inspect;
    const step = Math.min(0.5, dt * 6);
    exert = Math.max(clamp(exert + (running ? step / 9 : -step / 14), 0, 1), st.body.exhausted ? 1 : (1 - st.body.stamina) * 0.8);
    let quiet = 0;
    for (const hs of ctx.hushSources) if (Math.hypot(hs.pos.x - p.pos.x, hs.pos.z - p.pos.z) < hs.radius) quiet = Math.max(quiet, hs.strength);
    const fear = Math.max(mood.watched ? 0.8 : 0, mood.intensity * 0.7, quiet);
    const live = !paused && !st.ended && mode === 'game';
    const fast = live ? Math.max(exert, fear > 0.75 ? (fear - 0.75) * 2.4 : 0) : 0;
    const calm = live ? Math.max(0, Math.max(0.6 * fear, exert * 0.4) - fast) : 0;
    for (const [id, kind, g] of [['breath-calm', 'breath_calm', calm], ['breath-fast', 'breath_fast', fast]] as const) {
      if (g > 0.02) { seen.add(id); loopIds.add(id); audio.setLoop(id, kind, undefined, g); }
    }
    for (const id of [...loopIds]) if (!seen.has(id)) { audio.setLoop(id, null); loopIds.delete(id); }
  }
  const out = s.drain();
  for (const sd of out.sounds) audio.playOneShot(sd.kind, { pos: sd.pos, gain: sd.gain });
  for (const fs of out.footsteps) audio.footstep(fs.surface, fs.running);
  for (const n of out.notices) ui.notify(t(L(), n.key, n.params));
  for (const line of out.lines) {
    ui.setSubtitle(line.text, line.speaker);
    subtitleUntil = performance.now() + 2600 + line.text.length * 55;
    if (line.tts) {
      const spoken = tts.speak(line.text, L(), s.composer.voiceStyle());
      if (!spoken && !noVoiceNoted && tts.status().supported && !tts.status().voice[L()]) { noVoiceNoted = true; ui.notify(t(L(), 'notice.noVoice')); }
    }
  }
  if (subtitleUntil && performance.now() > subtitleUntil) { subtitleUntil = 0; ui.setSubtitle(null); }
  if (frame % 15 === 0) ui.setTorch(st.torch.charge, st.torch.on, st.torch.spares);
  refreshPhone();
  if (ui.isNavigatorOn() && !ui.isPhoneOpen() && performance.now() - lastNav > 66) { lastNav = performance.now(); ui.updateNavigator(s.mapView(), clockString(s.sky().hour)); }

  if (pendingPhoto) { pendingPhoto = false; capturePhoto(v); }

  if (st.ended && mode === 'game') {
    mode = 'summary';
    unlockPointer();
    endInspect(false);
    ui.closePhone();
    ui.setPrompt(null); ui.setSubtitle(null); ui.setScreenEffect('none', 0);
    tts.cancel();
    const sum = s.summary(location.href);
    sum.achievements = unlockAchievements(s);
    ui.showSummary(sum);
  }
}

function menuFrame(v: View, dt: number) {
  const s = v.session;
  menuAngle += dt * 0.02;
  const c = s.spec.scenic[0]?.pos ?? s.spec.carSpawn.pos;
  const r = 26;
  const x = clamp(c.x + Math.cos(menuAngle) * r, -660, 660), z = clamp(c.z + Math.sin(menuAngle) * r, -660, 660);
  v.camera.position.set(x, Math.max(s.model.heightAt(x, z), s.model.heightAt(c.x, c.z)) + 23, z); // sopra le cime: nessuna fronda davanti
  v.camera.rotation.set(0.12, menuAngle + Math.PI * 0.6, 0);
  v.env.setExtreme(NO_EXTREME);
  v.env.update(dt, v.camera.position, s.sky(), s.weather(), s.sim.localAlterations(), { on: false, intensity: 0, phoneGlow: 0 });
  v.objs.sync(s.state, [], v.camera.position, dt, s.sky());
}

let last = performance.now();
engine.runRenderLoop(() => {
  const now = performance.now();
  const dt = Math.min(0.1, (now - last) / 1000), prev = last;
  last = now;
  frame++;
  if (!view || mode === 'boot') return;
  // schermate nere (intro) non hanno bisogno del 3D
  if (mode === 'menu' && ui.current() === 'intro') return;
  if (mode === 'menu') menuFrame(view, dt);
  else gameFrame(view, dt);
  view.scene.render();
  if (sharpness.frame((now - prev) / 1000)) view.env.applySettings(settings.gfx);
  if (mode === 'game') { syncCameraLook(); drawViewfinder(); }
});

/** Ritaglio centrale della scena con le proporzioni del mirino: è anche ciò che finisce nella foto. */
function finderCrop(aspect: number): { sx: number; sy: number; sw: number; sh: number } {
  const W = canvas.width, H = canvas.height;
  let sw = W, sh = W / aspect;
  if (sh > H) { sh = H; sw = H * aspect; }
  return { sx: (W - sw) / 2, sy: (H - sh) / 2, sw, sh };
}

/** Entrando nella fotocamera il puntatore si blocca (sguardo libero); uscendone torna il cursore. */
function syncCameraLook() {
  const inCam = !paused && ui.isPhoneOpen() && ui.phoneViewfinder() !== null;
  if (inCam && !camLook && !camLookDeclined) { camLook = true; lockPointer(); }
  else if (!inCam && camLook) {
    camLook = false;
    if (ui.isPhoneOpen()) unlockPointer();
  }
  if (!ui.isPhoneOpen()) camLookDeclined = false;
}

let lastFinder = 0;
/** Affanno del personaggio 0..1: sale correndo, scende piano da fermo. */
let exert = 0;
function drawViewfinder() {
  const f = ui.phoneViewfinder();
  if (!f) return;
  const now = performance.now();
  if (now - lastFinder < 40) return; // ~25 fotogrammi al secondo bastano al mirino
  lastFinder = now;
  const r = f.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return;
  const w = Math.round(Math.min(480, r.width * Math.min(2, window.devicePixelRatio || 1)));
  const h = Math.round((w * r.height) / r.width);
  if (f.width !== w || f.height !== h) { f.width = w; f.height = h; }
  const c = finderCrop(w / h);
  try { f.getContext('2d')?.drawImage(canvas, c.sx, c.sy, c.sw, c.sh, 0, 0, w, h); } catch { /* contesto perso: si riprova al prossimo fotogramma */ }
}

function exposeDev() {
  // Strumenti di sviluppo: esistono solo con `npm run dev`, mai nella build di produzione.
  (window as unknown as Record<string, unknown>).__tds = {
    get session() { return view?.session; },
    get view() { return view; },
    forceExtreme: () => view?.session.sim.devForceExtreme(),
    setTimeScale: (n: number) => { devTimeScale = Math.max(1, Math.min(40, Math.round(n))); },
    look: (y: number, p: number) => { yaw = y; pitch = p; },
    teleport: (x: number, z: number) => { if (view) { view.session.state.player.pos = { x, z }; view.session.state.player.y = view.session.model.groundAt(x, z); } },
    photo: () => { pendingPhoto = true; },
    zoom: (on: boolean) => { zooming = on; },
    ttsStatus: () => tts.status(),
  };
}

// materiali e modelli si caricano una volta sola, poi si apre il menu
ui.show('loading');
ui.setLoadingProgress(0.02);
void RealAssets.load(engine, (f) => ui.setLoadingProgress(0.02 + 0.6 * f))
  .then((a) => { setRealAssets(a); return prepareTrees(a); })
  .then(() => showMenu());
