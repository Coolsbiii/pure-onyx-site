// Minimal three.js GLB viewer: one model, clip playback, play / pause / seek.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function mountViewer(el, { url, clip = null, onReady = null, onTick = null } = {}) {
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
    play(name) {
      const next = actions.get(name);
      if (!next) return false;
      if (current && current !== next) current.stop();
      next.reset().play();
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
      if (current) current.timeScale = x;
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

  const draco = new DRACOLoader();
  draco.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/');
  const loader = new GLTFLoader();
  loader.setDRACOLoader(draco);
  loader.load(
    url,
    (gltf) => {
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

      mixer = new THREE.AnimationMixer(model);
      actions = new Map();
      for (const c of gltf.animations) {
        const a = mixer.clipAction(c);
        a.clampWhenFinished = true;
        actions.set(c.name, a);
        api.clips.push(c.name);
      }
      if (api.clips.length) api.play(clip && actions.has(clip) ? clip : api.clips[0]);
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
