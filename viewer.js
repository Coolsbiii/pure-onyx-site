// Minimal three.js GLB viewer: one model, real game clips from a sidecar JSON,
// play / pause / speed / seek. Shows a spinner while the GLB downloads and a
// clear message naming the file if it fails.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { fitBounds, prepModel, shadowDisc } from './modelprep.js?v=7';
// Compute box from ALL visible meshes (no far-mesh filtering) for models like Helidrone.
function allVisibleBox(model) {
  model.updateMatrixWorld(true);
  const box = new THREE.Box3();
  let has = false;
  model.traverse((o) => {
    if (!o.isMesh || !o.geometry || !o.visible) return;
    if (!o.material) return;
    const nm = (o.name || '').toLowerCase();
    if (nm.includes('censormesh') || nm === 'glow' || nm === '_glow') return;
    let b;
    try { b = new THREE.Box3().setFromObject(o); } catch (e) { return; }
    if (!b || b.isEmpty() || !isFinite(b.min.x)) return;
    if (!has) { box.copy(b); has = true; } else { box.union(b); }
  });
  if (!has) return fitBounds(model);
  return box;
}

const baseName = (p) => String(p || '').split('/').pop();
const sanitizeNode = (s) => String(s).replace(/\s/g, '_').replace(/[\[\]\.:\/]/g, '');
// true when the model has a node from the given rig prefix (e.g. "Bio_Vioreaper")
function hasPrefixNode(model, rig) {
  let hit = false;
  model.traverse((o) => { if (!hit && o.name && o.name.startsWith(rig) && o.name.length > rig.length + 1) hit = true; });
  return hit;
}

function decodeInt16(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const src = new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = src[i] / 32767;
  return out;
}

function decodeFloat32(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Float32Array(bytes.buffer, 0, Math.floor(bytes.length / 4));
}

function makeClip(rec, model) {
  const n = rec.n;
  const dur = rec.dur;
  const times = new Float32Array(n);
  for (let k = 0; k < n; k++) times[k] = (k * dur) / (n - 1);
  const tracks = [];
  let bound = 0;
  const seen = new Set();
  const add = (node, prop, values) => {
    const nm = sanitizeNode(node);
    const key = nm + '|' + prop;
    if (!nm || seen.has(key)) return;
    // Several GLBs carry two rigs with the same node names (game + LOD copy);
    // getObjectByName returns the first, which may be the one nothing is skinned
    // to.  Drive the bones the visible SkinnedMeshes actually use.
    const pref = model.userData && model.userData.bones;
    const target = (pref && pref.get(nm)) || model.getObjectByName(nm);
    if (!target) return;
    seen.add(key);
    bound += 1;
    if (prop === 'quaternion') tracks.push(new THREE.QuaternionKeyframeTrack(nm + '.quaternion', times, values));
    else if (prop === 'position') tracks.push(new THREE.VectorKeyframeTrack(nm + '.position', times, values));
    else tracks.push(new THREE.VectorKeyframeTrack(nm + '.scale', times, values));
  };
  for (const [node, b64] of rec.rot || []) add(node, 'quaternion', decodeInt16(b64));
  for (const [node, b64] of rec.pos || []) add(node, 'position', decodeFloat32(b64));
  // scale curves are unreliable in the dumped clips (correction bones carry
  // multi-x scales) and explode the skin, so keep the bind scale.
  // for (const [node, b64] of rec.scale || []) add(node, 'scale', decodeFloat32(b64));
  if (!tracks.length || !bound) return null;
  const clip = new THREE.AnimationClip(rec.name, dur, tracks);
  return { clip, bound, loop: !!rec.loop, dur };
}


// Shared framing helper: grounds, scales, sets camera + diagnostics.
// box: THREE.Box3 of visible meshes. scale: current model/cast scale.
function applyFrame(camera, controls, disc, box, scale, el) {
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const top = Math.max(size.y * scale, 0.01);
  const wide = Math.max(Math.max(size.x, size.z) * scale, 0.01);
  const tx = center.x * scale;
  const ty = center.y * scale;
  const tz = center.z * scale;
  if (disc) {
    disc.position.set(tx, Math.min(0, (center.y - size.y / 2) * scale), tz);
    disc.scale.setScalar(Math.max(0.55, wide / 2.2));
  }
  controls.target.set(tx, ty, tz);
  const aspect = (el.clientWidth || 640) / Math.max(1, el.clientHeight || 420);
  const tv = Math.tan(THREE.MathUtils.degToRad(19));
  const halfH = top / 2;
  const halfW = wide / 2;
  const dist = Math.max(halfH / tv, halfW / (tv * Math.max(0.35, aspect))) * 1.2 + 0.3;
  controls.minDistance = Math.max(0.35, dist * 0.2);
  controls.maxDistance = Math.max(60, dist * 4);
  camera.near = dist / 100;
  camera.far = dist * 10;
  camera.updateProjectionMatrix();
  camera.position.set(tx, ty, tz + dist);
  camera.lookAt(controls.target);
  controls.update();
  // Diagnostics
  el.dataset.camPos = camera.position.toArray().map((v) => v.toFixed(4)).join(',');
  el.dataset.camTarget = controls.target.toArray().map((v) => v.toFixed(4)).join(',');
  el.dataset.dist = dist.toFixed(4);
  el.dataset.near = camera.near.toFixed(4);
  el.dataset.far = camera.far.toFixed(4);
  el.dataset.bboxMin = box.min.toArray().map((v) => v.toFixed(6)).join(',');
  el.dataset.bboxMax = box.max.toArray().map((v) => v.toFixed(6)).join(',');
  el.dataset.bboxSize = size.toArray().map((v) => v.toFixed(6)).join(',');
  el.dataset.castScale = scale.toFixed(4);
}

export function mountViewer(el, { url, animFile = null, clip = null, onReady = null, onTick = null } = {}) {
  // Spinner overlay: a slow model must never look like a dead page.
  const spin = document.createElement('div');
  spin.className = 'vspin';
  const ring = document.createElement('i');
  const spinTxt = document.createElement('span');
  spinTxt.textContent = 'loading ' + baseName(url) + '…';
  spin.appendChild(ring);
  spin.appendChild(spinTxt);
  el.appendChild(spin);
  const setSpin = (t) => { spinTxt.textContent = t; };
  const hideSpin = () => { if (spin.parentNode) spin.remove(); };

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
  const __testCube = new THREE.Mesh(new THREE.BoxGeometry(1,1,1), new THREE.MeshBasicMaterial({color: 0x00ff00}));
  __testCube.position.set(0, 0.9, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // ACES tone mapping keeps bright textures (white hair, pale skin) from blowing out.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  el.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.add(__testCube);
  scene.background = null; // the page gradient shows through (alpha canvas)
  const camera = new THREE.PerspectiveCamera(38, 1, 0.01, 5000);
  camera.position.set(0, 1.4, 3.6);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.minDistance = 0.6;
  controls.maxDistance = 30;
  controls.target.set(0, 0.9, 0);
  controls.autoRotateSpeed = 1.6;

  // Studio light: soft sky fill, a warm key and a cool rim; plus a dim room
  // environment so metal / glossy parts read as material instead of flat paint.
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envMap = null;
  try {
    envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envMap;
    scene.environmentIntensity = 0.22;
  } catch (e) { /* no environment: the lights below still carry the scene */ }
  pmrem.dispose();
  // Flat, even ink-style light: enough to read every colour without blowing out
  // pale skin, white hair and white cloth (the game shades with a toon shader).
  scene.add(new THREE.HemisphereLight(0xfff6ec, 0x3a3b4a, 0.8));
  const key = new THREE.DirectionalLight(0xfff3e6, 1.15);
  key.position.set(2.6, 4.2, 3.4);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xd4dcff, 0.35);
  fill.position.set(-3.2, 1.8, 1.5);
  scene.add(fill);
  const rim = new THREE.DirectionalLight(0xffb3c4, 0.5);
  rim.position.set(-1.6, 3.0, -4.0);
  scene.add(rim);

  const clock = new THREE.Clock();
  let mixer = null;
  let actions = new Map();
  let current = null;
  let speed = 1;
  let ready = false;

  function resize() {
    const w = el.clientWidth || 640;
    const h = el.clientHeight || 420;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(el);
  resize();

  const api = {
    clips: [],
    clipInfo: [],
    play(name) {
      const next = actions.get(name);
      if (!next) return false;
      if (current && current !== next) current.stop();
      next.reset();
      next.timeScale = speed;
      next.play();
      current = next;
      return true;
    },
    toggle() {
      if (!current) return false;
      current.paused = !current.paused;
      return !current.paused;
    },
    get playing() {
      return !!(current && !current.paused);
    },
    setSpeed(x) {
      speed = x || 1;
      if (current) current.timeScale = speed;
    },
    seek(t) {
      if (current) current.time = Math.max(0, Math.min(t, current.getClip().duration));
    },
    get duration() {
      return current ? current.getClip().duration : 0;
    },
    get time() {
      return current ? current.time : 0;
    },
    get currentClip() {
      return current ? current.getClip().name : '';
    },
    get ready() {
      return ready;
    },
    dispose() {
      ro.disconnect();
      renderer.setAnimationLoop(null);
      controls.dispose();
      if (envMap) envMap.dispose();
      draco.dispose();
      if (mixer) mixer.stopAllAction();
      renderer.dispose();
      renderer.forceContextLoss();
      hideSpin();
      el.innerHTML = '';
    },
  };

  function addClips(list, model) {
    mixer = new THREE.AnimationMixer(model);
    actions = new Map();
    api.clips = [];
    api.clipInfo = [];
    for (const rec of list) {
      const made = makeClip(rec, model);
      if (!made) continue;
      const a = mixer.clipAction(made.clip);
      if (made.loop) {
        a.setLoop(THREE.LoopRepeat, Infinity);
        a.clampWhenFinished = false;
      } else {
        a.setLoop(THREE.LoopOnce, 1);
        a.clampWhenFinished = true;
      }
      actions.set(made.clip.name, a);
      api.clips.push(made.clip.name);
      api.clipInfo.push({ name: made.clip.name, dur: made.dur, loop: made.loop, tracks: made.clip.tracks.length });
    }
    // keep a stable, readable order: clip order in sidecar
    if (api.clips.length) api.play(clip && actions.has(clip) ? clip : api.clips[0]);
  }

  const draco = new DRACOLoader();
  draco.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/');
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);
  loader.load(
    url,
    async (gltf) => {
     try {
      delete el.dataset.error;
      const model = gltf.scene;
      // Unity material tints/tiling for this model (assets/mat/<glb>.json), if present.
      let tints = null;
      const matUrl = url.replace(/assets\/glb\//, 'assets/mat/').replace(/\.glb$/i, '.json');
      if (matUrl !== url) {
        try {
          const mr = await fetch(matUrl);
          if (mr.ok) tints = await mr.json();
        } catch (e) { /* no tint table: plain texture look */ }
      }
      // Count meshes before prep.
      let meshCountBefore = 0;
      const matNames = new Set();
      const hiddenNames = [];
      const hideReasons = {};
      model.traverse((o) => { if (o.isMesh) { meshCountBefore++; if (o.material) { const ms = Array.isArray(o.material) ? o.material : [o.material]; ms.forEach((m) => { if (m && m.name) matNames.add(m.name); }); } } if (o.name) { const HIDE_NODE = [/_dmg(?:_lvl_\d+)?$/i,/liquid_/i,/censor_?mesh/i,/_H_Up$/i,/_H_Thigh$/i,/HShorts/i,/HBunny_/i,/Flip$/i,/_Flat_?Feet$/i,/_FlatFoot$/i,/(?:FutaPanel|NormalPanel)$/i,/Gun_2_/i,/Jacket_Open/i,/SuitTorn/i,/Debug/i,/Visualizer$/i,/^Glow$/i,/^_Glow$/i]; const matched = HIDE_NODE.filter((r) => r.test(o.name)); if (matched.length) { hiddenNames.push(o.name); matched.forEach((r) => { const k = r.source; hideReasons[k] = (hideReasons[k] || 0) + 1; }); } } });
      // Track which T-matches are not simple T2/T4/T6
      const tMatches = [...new Set(hiddenNames.filter((n) => /T[246](?:_|$)/.test(n)))];
      el.dataset.tMatches = tMatches.slice(0, 20).join(' | ');
      // Track non-hidden mesh names (the ones that will be visible)
      const allMeshes = [];
      model.traverse((o) => { if (o.isMesh && o.name) allMeshes.push(o.name); });
      const nonHidden = allMeshes.filter((n) => !/T[246](?:_|$)/i.test(n) && !/_dmg(?:_lvl_\d+)?$/i.test(n) && !/liquid_/i.test(n) && !/censor_?mesh/i.test(n) && !/_H_Up$/i.test(n) && !/_H_Thigh$/i.test(n) && !/HShorts/i.test(n) && !/HBunny_/i.test(n) && !/Flip$/i.test(n) && !/_Flat_?Feet$/i.test(n) && !/_FlatFoot$/i.test(n) && !/(?:FutaPanel|NormalPanel)$/i.test(n) && !/Gun_2_/i.test(n) && !/Jacket_Open/i.test(n) && !/SuitTorn/i.test(n) && !/Debug/i.test(n) && !/Visualizer$/i.test(n) && !/^Glow$/i.test(n) && !/^_Glow$/i.test(n));
      el.dataset.nonHiddenSample = [...new Set(nonHidden)].slice(0, 15).join(' | ');
      el.dataset.hideReasons = JSON.stringify(hideReasons);
      el.dataset.hiddenSample = hiddenNames.slice(0, 10).join(' | ');
      console.log('HIDDEN:', hiddenNames.length, hiddenNames.slice(0, 10));
      el.dataset.hiddenCount = String(hiddenNames.length);
      // Optional: disable tints for testing (?notint in URL).
      const disableTint = /[?&]notint=1/.test(location.search + location.hash);
      if (disableTint) tints = null;
      prepModel(model, renderer, tints);
      scene.add(model);
      model.traverse((o) => { if (o.isMesh) { o.frustumCulled = false; if (o.material) { const ms = Array.isArray(o.material) ? o.material : [o.material]; ms.forEach((m) => { if (m) { m.color = new THREE.Color(0xff0000); m.map = null; m.emissive = new THREE.Color(0xff0000); m.emissiveIntensity = 1; } }); } } });
      // Count meshes after prep.
      let meshCountAfter = 0;
      let visibleMeshes = 0;
      const visibleNames = [];
      model.traverse((o) => { if (o.isMesh) { meshCountAfter++; if (o.visible) { visibleMeshes++; if (visibleNames.length < 15) visibleNames.push(o.name || '(unnamed)'); } } });
      console.log('VISIBLE:', visibleMeshes, visibleNames.slice(0, 10));
      el.dataset.visibleNames = visibleNames.join(',') || '(none)';
      el.dataset.meshCount = String(meshCountBefore);
      el.dataset.meshAfter = String(meshCountAfter);
      el.dataset.visibleMeshes = String(visibleMeshes);
      el.dataset.materials = [...matNames].join(',');
      const disc = shadowDisc();
      // scene.add(disc);
      const testCube = new THREE.Mesh(new THREE.BoxGeometry(0.5,0.5,0.5), new THREE.MeshBasicMaterial({color: 0x00ff00}));
      testCube.position.set(0, 0.9, 0);
      scene.add(testCube);
      // Clips baked into the GLB itself (none so far) plus the sidecar JSON.
      mixer = new THREE.AnimationMixer(model);
      actions = new Map();
      for (const c of gltf.animations) {
        const a = mixer.clipAction(c);
        a.clampWhenFinished = true;
        actions.set(c.name, a);
        api.clips.push(c.name);
        api.clipInfo.push({ name: c.name, dur: c.duration, loop: true, tracks: c.tracks.length });
      }
      if (animFile) {
        try {
          const res = await fetch(animFile, { cache: 'no-store' });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const data = await res.json();
          addClips(data.clips || [], model);
        } catch (e) {
          // Sidecar missing or bad: name the file so the page can say so.
          el.dataset.animError = baseName(animFile);
        }
        el.dataset.clips = String(api.clips.length);
      } else if (api.clips.length) {
        api.play(clip && actions.has(clip) ? clip : api.clips[0]);
      }
      // Frame the model AFTER the first clip is applied at t=0: some exports only
      // report real skinned bounds once posed (SplicerChain's bind boxes are 100x too small).
      if (mixer) mixer.update(0);
      // Scale to ~1.8 units tall first, then ground.
      const isHeli = /helicopter|drone|helidrone/i.test(url);
      // NO fitBounds: use a simple box from all meshes.
      model.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const s = 1.8 / Math.max(size.x, size.y, size.z, 1e-4);
      model.scale.setScalar(s);
      model.position.y -= box.min.y * s;
      // Recompute box after scaling+grounding for camera framing.
      model.updateMatrixWorld(true);
      const box2 = new THREE.Box3().setFromObject(model);
      const dsize = box2.getSize(new THREE.Vector3());
      disc.scale.setScalar(Math.max(0.55, (Math.max(dsize.x, dsize.z)) / 2.2));
      // Skip applyFrame for debugging: use default camera.
      controls.target.set(0, 0.9, 0);
      camera.position.set(0, 1.4, 3.6);
      camera.lookAt(controls.target);

      el.dataset.modelPos = model.position.toArray().map(v=>v.toFixed(4)).join(',');
      el.dataset.modelScale = model.scale.x.toFixed(4);
      let _mc = 0; model.traverse((o)=>{if(o.isMesh)_mc++;}); el.dataset.meshFinal = String(_mc);
      ready = true;
      hideSpin();
      el.dataset.ready = '1';
      if (onReady) onReady(api);
     } catch (e) {
      // Never leave the spinner hanging: report the file and the reason.
      const msg = String((e && e.message) || e || 'process failed');
      el.dataset.error = msg;
      hideSpin();
      const p = document.createElement('p');
      p.className = 'err';
      p.textContent = 'model failed to process: ' + baseName(url) + ' — ' + msg;
      el.appendChild(p);
      if (onReady) onReady(api);
     }
    },
    (ev) => {
      if (ev && ev.total) setSpin('loading ' + baseName(url) + ' ' + Math.round((ev.loaded / ev.total) * 100) + '%');
      else if (ev && ev.loaded) setSpin('loading ' + baseName(url) + ' ' + (ev.loaded / 1048576).toFixed(1) + ' MB');
    },
    (err) => {
      const msg = String((err && err.message) || err || 'load failed');
      el.dataset.error = msg;
      hideSpin();
      const p = document.createElement('p');
      p.className = 'err';
      p.textContent = 'model failed to load: ' + baseName(url) + ' — ' + msg;
      el.appendChild(p);
      if (onReady) onReady(api);
    }
  );

  console.log('STARTING RENDER LOOP');
  renderer.setAnimationLoop(() => {
    console.log('FRAME');
    const dt = clock.getDelta();
    if (mixer) mixer.update(dt);
    controls.update();
    renderer.render(scene, camera);
    if (Math.random() < 0.01) console.log('rendering, scene children:', scene.children.length);
    if (onTick && current) onTick(current.time, current.getClip().duration);
  });

  return api;
}

// ---- Multi-actor scene player -------------------------------------------------
// Loads every cast role's GLB into ONE world: the game's own scene clips carry
// the root placement, so the cast lines up like the game does. Plays the real
// scene steps (one AnimationClip per role per step, in sync) and advances
// through the sequence.
export function mountScene(el, { actors = [], clipsFile = null, steps = [], onReady = null, onTick = null } = {}) {
  const spin = document.createElement('div');
  spin.className = 'vspin';
  const ring = document.createElement('i');
  const spinTxt = document.createElement('span');
  spinTxt.textContent = 'loading scene cast…';
  spin.appendChild(ring);
  spin.appendChild(spinTxt);
  el.appendChild(spin);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  el.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = null;
  const camera = new THREE.PerspectiveCamera(38, 1, 0.01, 5000);
  camera.position.set(0, 1.4, 5.6);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.minDistance = 0.6;
  controls.maxDistance = 60;
  controls.target.set(0, 0.9, 0);

  const pmrem = new THREE.PMREMGenerator(renderer);
  let envMap = null;
  try {
    envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envMap;
    scene.environmentIntensity = 0.22;
  } catch (e) { /* lights still carry the scene */ }
  pmrem.dispose();
  scene.add(new THREE.HemisphereLight(0xfff6ec, 0x3a3b4a, 0.85));
  const key = new THREE.DirectionalLight(0xfff3e6, 1.15);
  key.position.set(2.6, 4.2, 3.4);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xd4dcff, 0.35);
  fill.position.set(-3.2, 1.8, 1.5);
  scene.add(fill);
  const rim = new THREE.DirectionalLight(0xffb3c4, 0.5);
  rim.position.set(-1.6, 3.0, -4.0);
  scene.add(rim);

  const castGroup = new THREE.Group();
  scene.add(castGroup);
  const disc = shadowDisc();
  scene.add(disc);
  const roles = actors.map(() => ({ model: null, mixer: null, actions: new Map(), current: null }));
  const clock = new THREE.Clock();
  let clips = {};
  let speed = 1;
  let step = -1;
  let stepDur = 1;
  let stepTime = 0;
  let playing = false;
  let ready = false;

  function resize() {
    const w = el.clientWidth || 640;
    const h = el.clientHeight || 420;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(el);
  resize();

  const api = {
    get clips() { return Object.keys(clips); },
    get step() { return step; },
    get stepCount() { return steps.length; },
    get playing() { return playing; },
    get ready() { return ready; },
    get duration() { return stepDur; },
    get time() { return stepTime; },
    get currentClip() {
      const st = steps[step];
      return st ? (st.a || []).filter(Boolean).join(' + ') : '';
    },
    playStep(i) {
      if (i < 0 || i >= steps.length) return false;
      step = i;
      stepTime = 0;
      stepDur = 0;
      playing = true;
      const st = steps[i];
      let any = false;
      roles.forEach((r, ri) => {
        const name = st && st.a ? st.a[ri] : null;
        if (!name) { if (r.current) r.current.paused = true; return; }
        let act = r.actions.get(name);
        if (!act && r.model && clips[name]) {
          const rec = clips[name];
          const made = makeClip(rec, r.model);
          if (made) {
            act = r.mixer.clipAction(made.clip);
            if (made.loop) { act.setLoop(THREE.LoopRepeat, Infinity); act.clampWhenFinished = false; }
            else { act.setLoop(THREE.LoopOnce, 1); act.clampWhenFinished = true; }
            act.__loop = made.loop;
            r.actions.set(name, act);
          }
        }
        if (!act) { if (r.current) r.current.paused = true; return; }
        if (r.current && r.current !== act) r.current.stop();
        act.reset();
        act.timeScale = speed;
        act.paused = false;
        act.play();
        r.current = act;
        const d = act.getClip().duration;
        stepDur = Math.max(stepDur, act.__loop ? d * 2 : d);
        any = true;
      });
      if (!any) { playing = false; if (stepDur <= 0) stepDur = 0.5; }
      return any;
    },
    next() { return api.playStep(Math.min(step + 1, steps.length - 1)); },
    prev() { return api.playStep(Math.max(step - 1, 0)); },
    toggle() {
      playing = !playing;
      roles.forEach((r) => { if (r.current) r.current.paused = !playing; });
      return playing;
    },
    setSpeed(x) {
      speed = x || 1;
      roles.forEach((r) => { if (r.current) r.current.timeScale = speed; });
    },
    seek(t) {
      stepTime = Math.max(0, Math.min(t, stepDur));
      roles.forEach((r) => {
        if (!r.current) return;
        r.current.time = Math.max(0, Math.min(t, r.current.getClip().duration));
      });
    },
    dispose() {
      ro.disconnect();
      renderer.setAnimationLoop(null);
      controls.dispose();
      if (envMap) envMap.dispose();
      draco.dispose();
      roles.forEach((r) => { if (r.mixer) r.mixer.stopAllAction(); });
      renderer.dispose();
      renderer.forceContextLoss();
      if (spin.parentNode) spin.remove();
      el.innerHTML = '';
    },
  };

  const draco = new DRACOLoader();
  draco.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/');
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);

  (async () => {
    try {
      if (clipsFile) {
        const res = await fetch(clipsFile, { cache: 'no-store' });
        if (res.ok) { const j = await res.json(); clips = j.clips || {}; window.__slots = j.slots || {}; }
      }
      const rootTracks = [];
      for (const rec of Object.values(clips)) {
        for (const k of ['rot', 'pos', 'scale']) {
          for (const [node] of rec[k] || []) {
            if (/:Root_M$/.test(node) && !/(Neck|Jaw|Hair|Dong|Bulge|Stomach|RootPart)/.test(node)) {
              const nm = sanitizeNode(node);
              if (!rootTracks.includes(nm)) rootTracks.push(nm);
            }
          }
        }
      }
      for (let i = 0; i < actors.length; i++) {
        const a = actors[i];
        if (!a || !a.glb) continue;
        spinTxt.textContent = 'loading ' + baseName(a.glb) + '…';
        let gltf;
        try { gltf = await loader.loadAsync(a.glb); } catch (e) { el.dataset.error = baseName(a.glb) + ': ' + (e.message || e); continue; }
        const model = gltf.scene;
        let tints = null;
        const matUrl = String(a.glb).replace(/assets\/glb\//, 'assets/mat/').replace(/\.glb$/i, '.json');
        if (matUrl !== a.glb) {
          try { const mr = await fetch(matUrl); if (mr.ok) tints = await mr.json(); } catch (e) { /* plain */ }
        }
        prepModel(model, renderer, tints);
        fitBounds(model); // drop detached props, keep the model's own world transform
        const boneMap = new Map();
        model.traverse((o) => {
          if (o.isSkinnedMesh && o.skeleton && o.skeleton.bones) {
            for (const b of o.skeleton.bones) if (b.name && !boneMap.has(b.name)) boneMap.set(b.name, b);
          }
        });
        model.userData.bones = boneMap;
        // Root motion: the clips carry an absolute scene transform on <Rig>:Root_M
        // (this is where the game places every actor).  A few rigs (Vioreaper) have
        // no Root_M bone in their GLB, so wrap the model in a node with that name
        // and let the track drive the whole actor.
        for (const rn of rootTracks) {
          const rig = rn.slice(0, -6); // strip "Root_M"
          let hasRig = false;
          for (const bn of boneMap.keys()) if (bn.startsWith(rig) && bn.length > rig.length + 1) { hasRig = true; break; }
          if (rig.length < 3 || !hasRig) continue;
          if (boneMap.get(rn) || model.getObjectByName(rn)) break;
          // No Root_M bone in this GLB (Vioreaper): its skeleton root plays that
          // role.  It is the branch node exported at the same rig unit scale (0.914).
          let skel = null;
          for (const b of boneMap.values()) {
            if (skel || !b.name.startsWith(rig) || !b.children || b.children.length < 2) continue;
            const sc = b.scale;
            if (Math.abs(sc.x - 0.914) < 0.05 && Math.abs(sc.x - sc.y) < 0.02 && Math.abs(sc.y - sc.z) < 0.02) skel = b;
          }
          if (skel) { boneMap.delete(skel.name); skel.name = rn; boneMap.set(rn, skel); }
          break;
        }
        // Apply real game slot transform from the sidecar (per-actor placement).
        try {
          const sl = window.__slots || {};
          for (const rn of rootTracks) {
            const rig = rn.slice(0, -6);
            if (!sl[rn]) continue;
            const hasRig = [...(model.userData.bones||new Map()).keys()].some(bn=>bn.startsWith(rig) && bn.length > rig.length + 1);
            if (!hasRig) continue;
            model.position.set(sl[rn].pos[0], sl[rn].pos[1], sl[rn].pos[2]);
            model.quaternion.set(sl[rn].rot[0], sl[rn].rot[1], sl[rn].rot[2], sl[rn].rot[3]);
            break;
          }
        } catch (e) { /* keep default placement */ }
        // Ground the actor: put feet on y=0 using visible meshes only.
        try {
          model.updateMatrixWorld(true);
          const gbb = fitBounds(model);
          if (gbb && !gbb.isEmpty() && isFinite(gbb.min.y)) {
            model.position.y -= gbb.min.y;
          }
        } catch (e) { /* keep */ }
        castGroup.add(model);
        const r = roles[i];
        r.model = model;
        r.mixer = new THREE.AnimationMixer(model);
        // register the clips this role can use right away
        for (const [name, rec] of Object.entries(clips)) {
          // a clip belongs to this role if its tracks bind to this model
          const probe = makeClip(rec, model);
          if (!probe) continue;
          const act = r.mixer.clipAction(probe.clip);
          if (probe.loop) { act.setLoop(THREE.LoopRepeat, Infinity); act.clampWhenFinished = false; }
          else { act.setLoop(THREE.LoopOnce, 1); act.clampWhenFinished = true; }
          act.__loop = probe.loop;
          r.actions.set(name, act);
        }
      }
      // Frame the whole cast from visible meshes only, at step 0 static pose.
      castGroup.updateMatrixWorld(true);
      const box = new THREE.Box3();
      let hasBox = false;
      roles.forEach((r) => {
        if (!r.model) return;
        r.model.updateMatrixWorld(true);
        const mb = fitBounds(r.model);
        if (!mb || mb.isEmpty() || !isFinite(mb.min.x)) return;
        if (!hasBox) { box.copy(mb); hasBox = true; } else { box.union(mb); }
      });
      if (!hasBox) {
        box.set(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1.8, 0.5));
      }
      // One global scale for the whole cast.
      const s = 100;
      castGroup.scale.setScalar(s);
      // Clamp: if resulting height is under 0.1 or over 100, rescale to ~1.8.
      const size = box.getSize(new THREE.Vector3());
      const scaledH = size.y * s;
      let finalScale = s;
      if (scaledH < 0.1 || scaledH > 100) {
        finalScale = 1.8 / Math.max(size.y, 1e-4);
        castGroup.scale.setScalar(finalScale);
      }
      // Shared camera framing.
      applyFrame(camera, controls, disc, box, finalScale, el);
      el.dataset.castScale = finalScale.toFixed(4);

      ready = true;
      if (spin.parentNode) spin.remove();
      el.dataset.ready = '1';
      if (onReady) onReady(api);
    } catch (e) {
      const msg = String((e && e.message) || e || 'scene failed');
      el.dataset.error = msg;
      if (spin.parentNode) spin.remove();
      const p = document.createElement('p');
      p.className = 'err';
      p.textContent = 'scene failed to load: ' + msg;
      el.appendChild(p);
      if (onReady) onReady(api);
    }
  })();

  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.1);
    if (ready) {
      if (playing) {
        stepTime += dt * speed;
        if (stepTime >= stepDur) {
          if (step < steps.length - 1) api.playStep(step + 1);
          else {
            playing = false;
            roles.forEach((r) => { if (r.current) r.current.paused = true; });
          }
        }
      }
      roles.forEach((r) => { if (r.mixer) r.mixer.update(playing ? dt * speed : 0); });
      if (onTick) onTick(stepTime, stepDur);
    }
    controls.update();
    renderer.render(scene, camera);
  });

  return api;
}
