// Minimal three.js GLB viewer: one model, real game clips from a sidecar JSON,
// play / pause / speed / seek. Shows a spinner while the GLB downloads and a
// clear message naming the file if it fails.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { fitBounds, prepModel, shadowDisc } from './modelprep.js?v=1';

const baseName = (p) => String(p || '').split('/').pop();
const sanitizeNode = (s) => String(s).replace(/\s/g, '_').replace(/[\[\]\.:\/]/g, '');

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
    if (!nm || seen.has(nm)) return;
    if (!model.getObjectByName(nm)) return;
    seen.add(nm);
    bound += 1;
    if (prop === 'quaternion') tracks.push(new THREE.QuaternionKeyframeTrack(nm + '.quaternion', times, values));
    else if (prop === 'position') tracks.push(new THREE.VectorKeyframeTrack(nm + '.position', times, values));
    else tracks.push(new THREE.VectorKeyframeTrack(nm + '.scale', times, values));
  };
  for (const [node, b64] of rec.rot || []) add(node, 'quaternion', decodeInt16(b64));
  for (const [node, b64] of rec.pos || []) add(node, 'position', decodeFloat32(b64));
  for (const [node, b64] of rec.scale || []) add(node, 'scale', decodeFloat32(b64));
  if (!tracks.length || !bound) return null;
  const clip = new THREE.AnimationClip(rec.name, dur, tracks);
  return { clip, bound, loop: !!rec.loop, dur };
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

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // ACES tone mapping keeps bright textures (white hair, pale skin) from blowing out.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  el.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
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
    scene.environmentIntensity = 0.45;
  } catch (e) { /* no environment: the lights below still carry the scene */ }
  pmrem.dispose();
  scene.add(new THREE.HemisphereLight(0xfff4e8, 0x2e2f45, 1.0));
  const key = new THREE.DirectionalLight(0xfff1e0, 2.4);
  key.position.set(2.6, 4.2, 3.4);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xbcd0ff, 1.0);
  fill.position.set(-3.2, 1.8, 1.5);
  scene.add(fill);
  const rim = new THREE.DirectionalLight(0xff9fb8, 1.5);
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
      prepModel(model, renderer);
      scene.add(model);
      const disc = shadowDisc();
      scene.add(disc);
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
      const box = fitBounds(model);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const s = 1.8 / Math.max(size.x, size.y, size.z, 1e-4);
      model.scale.setScalar(s);
      model.position.sub(center.clone().multiplyScalar(s));
      model.position.y += (size.y * s) / 2;
      const top = size.y * s;
      const wide = (Math.max(size.x, size.z) * s) * 0.95;
      disc.scale.setScalar(Math.max(0.55, wide / 2.2));
      controls.target.set(0, top / 2, 0);
      const aspect = (el.clientWidth || 640) / Math.max(1, el.clientHeight || 420);
      const tv = Math.tan(THREE.MathUtils.degToRad(19));
      const halfH = top / 2;
      const halfW = wide / 2;
      const dist = Math.max(halfH / tv, halfW / (tv * Math.max(0.35, aspect))) * 1.28 + 0.2;
      controls.minDistance = Math.max(0.35, dist * 0.28);
      controls.maxDistance = Math.max(30, dist * 3);
      // 3/4 view from slightly above reads better than dead-on and shows depth.
      camera.position.set(dist * 0.26, top / 2 + dist * 0.24, dist * 0.96);
      camera.lookAt(controls.target);
      controls.update();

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

  renderer.setAnimationLoop(() => {
    const dt = clock.getDelta();
    if (mixer) mixer.update(dt);
    controls.update();
    renderer.render(scene, camera);
    if (onTick && current) onTick(current.time, current.getClip().duration);
  });

  return api;
}
