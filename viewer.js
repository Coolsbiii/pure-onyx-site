// Minimal three.js GLB viewer: one model, real game clips from a sidecar JSON,
// play / pause / speed / seek.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// Same rule as THREE.PropertyBinding.sanitizeNodeName (GLTFLoader applies it to node names).
const sanitizeNode = (s) => String(s).replace(/\s/g, '_').replace(/[\[\]\.:\/]/g, '');

function decodeInt16(b64, size) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const src = new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = src[i] / 32767;
  return out;
}

function decodeFloat32(b64, size) {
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
  for (const [node, b64] of rec.rot || []) add(node, 'quaternion', decodeInt16(b64, 4));
  for (const [node, b64] of rec.pos || []) add(node, 'position', decodeFloat32(b64, 3));
  for (const [node, b64] of rec.scale || []) add(node, 'scale', decodeFloat32(b64, 3));
  if (!tracks.length) return null;
  const clip = new THREE.AnimationClip(rec.name, dur, tracks);
  return { clip, bound, loop: !!rec.loop, dur };
}

export function mountViewer(el, { url, animFile = null, clip = null, onReady = null, onTick = null } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  el.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0b0e);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 5000);
  camera.position.set(0, 1.4, 3.6);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.target.set(0, 0.9, 0);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x333344, 2.2));
  const key = new THREE.DirectionalLight(0xffffff, 2.4);
  key.position.set(2.5, 4, 3);
  scene.add(key);
  const grid = new THREE.GridHelper(10, 20, 0x2a2a33, 0x1c1c22);
  scene.add(grid);

  const clock = new THREE.Clock();
  let mixer = null;
  let actions = new Map();
  let current = null;
  let currentLoop = true;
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
      currentLoop = next.loop !== THREE.LoopOnce;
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
      draco.dispose();
      if (mixer) mixer.stopAllAction();
      renderer.dispose();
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
      delete el.dataset.error;
      const model = gltf.scene;
      scene.add(model);
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const s = 1.8 / Math.max(size.x, size.y, size.z, 1e-4);
      model.scale.setScalar(s);
      model.position.sub(center.clone().multiplyScalar(s));
      model.position.y += (size.y * s) / 2;
      const top = size.y * s;
      controls.target.set(0, top / 2, 0);
      camera.position.set(0, Math.max(1.2, top * 0.9), Math.max(2.6, top * 1.8));

      // Clips baked into the GLB itself (none so far) plus the sidecar JSON.
      const inline = [];
      for (const c of gltf.animations) {
        inline.push({ name: c.name, dur: c.duration, n: 2, loop: true, rot: [], pos: [] });
      }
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
          if (res.ok) {
            const data = await res.json();
            const infos = [];
            for (const rec of data.clips || []) infos.push(rec);
            addClips(infos, model);
            el.dataset.clips = String(api.clips.length);
          }
        } catch (e) {
          // Sidecar missing or bad: the page says there are no playable clips.
        }
      } else if (api.clips.length) {
        api.play(clip && actions.has(clip) ? clip : api.clips[0]);
      }
      ready = true;
      el.dataset.ready = '1';
      if (onReady) onReady(api);
    },
    undefined,
    (err) => {
      const msg = String((err && err.message) || err || 'load failed');
      el.dataset.error = msg;
      // Visible error inside the viewer area; textContent keeps it injection-safe.
      const p = document.createElement('p');
      p.className = 'err';
      p.textContent = 'model failed to load: ' + msg;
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
