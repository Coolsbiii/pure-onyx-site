// Model helpers for the three.js viewer: node-name sanitize rule, framing bounds,
// helper-mesh filtering, material cleanup and the contact shadow.
import * as THREE from 'three';

// Same rule as THREE.PropertyBinding.sanitizeNodeName (GLTFLoader applies it to node names).

// Robust framing bounds: skinned meshes report real posed boxes only after
// updateMatrixWorld, and some exports carry a stray prop / far helper that
// blows up the box (character ends up tiny at the edge).  Take per-mesh boxes
// and keep the cluster around the median mesh (size + distance filter).
export function fitBounds(model) {
  model.updateMatrixWorld(true);
  const list = [];
  model.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    let b;
    try { b = new THREE.Box3().setFromObject(o); } catch (e) { return; }
    if (!b || b.isEmpty() || !isFinite(b.min.x) || !isFinite(b.max.x)) return;
    const sz = b.getSize(new THREE.Vector3());
    const diag = sz.length();
    const vol = sz.x * sz.y * sz.z;
    if (!(diag > 1e-6) || !(vol > 1e-10)) return; // skip zero-size / flat line helpers
    list.push({ b, c: b.getCenter(new THREE.Vector3()), diag, vol });
  });
  if (!list.length) return new THREE.Box3(new THREE.Vector3(-0.6, 0, -0.6), new THREE.Vector3(0.6, 1.8, 0.6));
  // Anchor on the chunkiest mesh (by volume, so a thin thread or long prop never wins),
  // then include the meshes near it.  Ignores stray far-away helpers and tiny debris.
  let anchor = list[0];
  for (const x of list) if (x.vol > anchor.vol) anchor = x;
  const keep = list.filter((x) => x.diag <= anchor.diag * 2.5 && x.c.distanceTo(anchor.c) <= anchor.diag * 1.8);
  const box = new THREE.Box3();
  for (const x of (keep.length ? keep : [anchor])) box.union(x.b);
  return box;
}

// Helper meshes the game carries for its own rendering (censor boxes, inverted-hull
// outlines, debug wireframes, the "Cube" spawn helper) look like solid white slabs in
// a plain viewer, so drop them.  Untextured materials lost their Unity colour in the
// FBX export and came out flat white; give them a sensible colour by name.
const HIDE_MAT = /censor|outline|debug/i;
const DARK_MAT = /black|dark|lash/i;
const LIGHT_MAT = /white|teeth|bone|tusk/i;
const METAL_MAT = /chain|dagger|gold|silver|metal|steel|iron|blade|knife|gun|weapon/i;
const GRAY_MAT = /gray|grey|default/i;

export function prepModel(model, renderer) {
  const aniso = renderer ? renderer.capabilities.getMaxAnisotropy() : 1;
  const hide = [];
  model.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const matNames = mats.map((m) => (m && m.name) || '');
    if (matNames.some((n) => HIDE_MAT.test(n)) || /censor/i.test(o.name) || o.name === 'Cube') {
      hide.push(o);
      return;
    }
    for (const m of mats) {
      if (!m || !m.isMeshStandardMaterial) continue;
      const nm = m.name || '';
      const metal = METAL_MAT.test(nm);
      if (m.map) {
        m.map.anisotropy = aniso;
      } else {
        if (DARK_MAT.test(nm)) m.color.setHex(0x1a1a1f);
        else if (LIGHT_MAT.test(nm)) m.color.setHex(0xe7e1d3);
        else if (metal) m.color.setHex(0x9aa0ab);
        else if (GRAY_MAT.test(nm)) m.color.setHex(0x757985);
        else m.color.setHex(0xb9b5ae);
      }
      m.metalness = metal ? 0.6 : 0.0;
      m.roughness = metal ? 0.4 : 0.62;
      m.envMapIntensity = 0.55;
      if (m.transparent) {
        m.depthWrite = false;
        m.alphaTest = Math.max(m.alphaTest || 0, 0.02);
      }
      if (m.name === 'Black_MAT') m.color.setHex(0x141418);
      m.needsUpdate = true;
    }
  });
  for (const o of hide) {
    if (o.parent) o.parent.remove(o);
  }
}

// Soft round contact shadow under the model (a mesh shadow map is overkill here).
export function shadowDisc() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 4, 64, 64, 62);
  grd.addColorStop(0, 'rgba(0,0,0,0.55)');
  grd.addColorStop(0.55, 'rgba(0,0,0,0.22)');
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(2.2, 2.2),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false })
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.002;
  return mesh;
}

