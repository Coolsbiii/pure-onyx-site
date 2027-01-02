// Model helpers for the three.js viewer: framing bounds, meshes the game never
// shows at once (outfit tiers, damage states, overlays, censor helpers) and
// sensible materials for parts whose Unity colour did not survive FBX export.
import * as THREE from 'three';

// Same rule as THREE.PropertyBinding.sanitizeNodeName (GLTFLoader applies it to node names).
export const sanitizeNode = (s) => String(s).replace(/\s/g, '_').replace(/[\[\]\.:\/]/g, '');

// The game exports EVERY mesh of a character in one FBX: default outfit, T2/T4/T6
// outfit tiers, _dmg damage states, H/D-scene clips (_H_Up, _H_Thigh, HBunny_*),
// liquid overlays, flat-foot alternates, hair/hat flip twins and *_CensorMesh
// helper boxes. The game enables only one set at a time; drawing them all at once
// is what made models look like a pile of white slabs. Keep the base look: the
// un-suffixed default mesh of every part.
// NOTE: GLTFLoader renames nodes with THREE.PropertyBinding.sanitizeNodeName, which
// turns "DKDoll:liquid_crotch_heavy" into "DKDollliquid_crotch_heavy" (the rig prefix
// and the part name get glued together, no colon).  So match on part-name tokens that
// cannot collide with a rig prefix, never with a leading ^.
const HIDE_NODE = [
  /_dmg(?:_lvl_\d+)?$/i,        // damage states (default look is undamaged)
  /liquid_/i,                   // fluid overlays (scene-only)
  /censor_?mesh/i,              // censor helper geometry (boxes)
  // /T[246](?:_|$)/i,         // DISABLED: T4/T6 are part of canonical mesh names, not variants
  /_H_Up$/i, /_H_Thigh$/i,      // H-scene clothing variants
  /HShorts/i, /HBunny_/i,       // bunny / H outfit variants
  /Flip$/i,                     // flipped hair / hat twins (HairFlip, Hair_Flip, Hat_Flip)
  /_Flat_?Feet$/i, /_FlatFoot$/i, // barefoot body/clothes twin
  /(?:FutaPanel|NormalPanel)$/i, // bodysuit panel twins
  /Gun_2_/i,                    // second (holstered) sidearm
  /Jacket_Open/i,
  /SuitTorn/i,                  // torn-suit (damage) variants
  /Debug/i, /Visualizer$/i,
  /^Glow$/i, /^_Glow$/i,
];
// Helper materials the game renders with its own shaders (outline hull, debug).
const HIDE_MAT = /outline|debug/i;
// Materials that carry no diffuse texture; Unity's colour was lost in FBX export.
const DARK_MAT = /black|dark|lash|brow|mouth/i;
const WHITE_MAT = /white|teeth|bone|tusk/i;
const METAL_MAT = /chain|dagger|gold|silver|metal|steel|iron|blade|knife|gun|weapon|rim/i;
const GRAY_MAT = /gray|grey|default|lambert/i;
const HAIR_MAT = /hair/i;

const isHiddenNode = (name) => HIDE_NODE.some((r) => r.test(name));
const isCensorMat = (name) => /censor/i.test(name);

// Colour for a CensorEffectMat primitive: the shader is shared by teeth, tongue,
// eyes/glow, blades, rings and piercings, so pick by the node it sits on.
function censorLook(node) {
  const n = node.toLowerCase();
  if (/teeth|tooth/.test(n)) return { color: 0xe9e4d6, metal: 0, rough: 0.6 };
  if (/tongue/.test(n)) return { color: 0xc06a72, metal: 0, rough: 0.55 };
  if (/eye_glow|glow|eye/.test(n)) return { color: 0xffb347, emissive: 0xff8c1a, metal: 0, rough: 0.4 };
  if (/blade|sheath|ring|piercing|earring|horn|gear|buckle|baton/.test(n)) return { color: 0x767c85, metal: 0.6, rough: 0.38 };
  return { color: 0x8a8f97, metal: 0.2, rough: 0.55 };
}

function flatLook(matName, node) {
  const nm = matName || '';
  if (DARK_MAT.test(nm)) return { color: 0x101014, metal: 0, rough: 0.7 };
  if (WHITE_MAT.test(nm)) return { color: 0xe8e2d4, metal: 0, rough: 0.65 };
  if (METAL_MAT.test(nm)) return { color: 0x9aa0ab, metal: 0.65, rough: 0.38 };
  if (GRAY_MAT.test(nm)) return { color: 0x6f747d, metal: 0.1, rough: 0.65 };
  if (HAIR_MAT.test(nm)) return { color: 0xd8d3cb, metal: 0, rough: 0.75 };
  return censorLook(node);
}

function colorFromFactor(mat) {
  // FBX2glTF fills baseColorFactor from the FBX diffuse colour (Unity's colour
  // when the material had no texture). [0.5,0.5,0.5] is the FBX grey default.
  const c = mat.color;
  if (!c) return null;
  const { r, g, b } = c;
  if (Math.abs(r - g) < 0.01 && Math.abs(g - b) < 0.01 && Math.abs(r - 0.5) < 0.02) return null;
  if (r > 0.95 && g > 0.95 && b > 0.95) return null;
  return { color: c.getHex(THREE.SRGBColorSpace), metal: null, rough: null };
}

// Helper meshes the game carries for its own rendering (censor boxes, outline
// hulls, debug wireframes, the "Cube" spawn helper) look like solid white slabs
// in a plain viewer, so drop them. Everything else gets the real game texture if
// the GLB has one; when it does not, use the FBX colour or a name-based colour.
export function prepModel(model, renderer, tints) {
  const aniso = renderer ? renderer.capabilities.getMaxAnisotropy() : 1;
  const hide = [];
  model.traverse((o) => {
    if (!o.isMesh && !o.isSkinnedMesh) return;
    const raw = String(o.name || '');
    const nm = raw.includes(':') ? raw.slice(raw.lastIndexOf(':') + 1) : raw;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const matNames = mats.map((m) => (m && m.name) || '');
    if (isHiddenNode(nm) || nm === 'Cube' || matNames.length && matNames.every((n) => HIDE_MAT.test(n) || /cum/i.test(n))) {
      hide.push(o);
      return;
    }
    for (const m of mats) {
      if (!m || !m.isMeshStandardMaterial) continue;
      const mn = m.name || '';
      const censored = isCensorMat(mn);
      const tint = tints && tints[mn];
      if (censored) {
        const look = censorLook(nm);
        m.map = null;
        m.color.setHex(look.color);
        m.metalness = look.metal;
        m.roughness = look.rough;
        if (look.emissive) {
          m.emissive.setHex(look.emissive);
          m.emissiveIntensity = 0.8;
        }
      } else if (tint) {
        // Unity material _MainColor: real albedo tint (Onyx hair atlas x 0.02 = black
        // hair, skin atlases x warm skin, bright boosters > 1).  Unity colours are
        // linear channel multipliers here; three.js Color works in linear space.
        m.color.setRGB(tint[0], tint[1], tint[2], THREE.LinearSRGBColorSpace);
        if (m.map) {
          m.map.anisotropy = aniso;
          const sx = tint[3], sy = tint[4], ox = tint[5], oy = tint[6];
          if (sx !== 1 || sy !== 1) m.map.repeat.set(sx, sy);
          if (ox || oy) m.map.offset.set(ox, oy);
          const metal = METAL_MAT.test(mn);
          m.metalness = metal ? 0.35 : 0.0;
          m.roughness = metal ? 0.45 : 0.82;
        } else {
          m.metalness = METAL_MAT.test(mn) ? 0.5 : 0.0;
          m.roughness = 0.7;
        }
      } else if (m.map) {
        // Real game diffuse atlas with no tint: flat ink-shaded look (the game
        // shades with a toon/rim shader, not glossy PBR).
        const metal = METAL_MAT.test(mn);
        m.color.setHex(0xffffff);
        m.map.anisotropy = aniso;
        m.metalness = metal ? 0.35 : 0.0;
        m.roughness = metal ? 0.45 : 0.82;
      } else {
        const fac = colorFromFactor(m);
        const look = fac || flatLook(mn, nm);
        m.map = null;
        m.color.setHex(look.color);
        const metal = look.metal != null ? look.metal : METAL_MAT.test(mn) ? 0.65 : 0;
        m.metalness = metal;
        m.roughness = look.rough != null ? look.rough : metal ? 0.4 : 0.7;
      }
      m.envMapIntensity = 0.3;
      if (m.transparent) {
        m.depthWrite = false;
        m.alphaTest = Math.max(m.alphaTest || 0, 0.02);
      }
      if (isCensorMat(mn)) m.depthWrite = true;
      m.needsUpdate = true;
    }
  });
  for (const o of hide) {
    if (o.parent) o.parent.remove(o);
  }
}

// Robust framing bounds: skinned meshes report real posed boxes only after
// updateMatrixWorld, and some exports carry a stray prop / far helper that
// blows up the box (character ends up tiny at the edge).  Take per-mesh boxes
// and keep the cluster around the chunkiest mesh (size + distance filter).
export function fitBounds(model) {
  model.updateMatrixWorld(true);
  const list = [];
  model.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    // Skinned meshes: compute bounding box accounting for skinning.
    if (o.isSkinnedMesh) { try { o.computeBoundingBox(); } catch (e) {} }
    let b;
    try {
      if (o.isSkinnedMesh && o.geometry.boundingBox) {
        b = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
      } else {
        b = new THREE.Box3().setFromObject(o);
      }
    } catch (e) { return; }
    if (!b || b.isEmpty() || !isFinite(b.min.x) || !isFinite(b.max.x)) return;
    const sz = b.getSize(new THREE.Vector3());
    const diag = sz.length();
    const vol = sz.x * sz.y * sz.z;
    if (!(diag > 1e-6) || !(vol > 1e-10)) return; // skip zero-size / flat line helpers
    list.push({ o, b, c: b.getCenter(new THREE.Vector3()), diag, vol });
  });
  if (!list.length) return new THREE.Box3(new THREE.Vector3(-0.6, 0, -0.6), new THREE.Vector3(0.6, 1.8, 0.6));
  // Anchor on the chunkiest mesh (by volume, so a thin thread or long prop never wins),
  // then include the meshes near it.  Ignores stray far-away helpers and tiny debris.
  let anchor = list[0];
  for (const x of list) if (x.vol > anchor.vol) anchor = x;
  const keep = list.filter((x) => x.diag <= anchor.diag * 2.5 && x.c.distanceTo(anchor.c) <= anchor.diag * 1.8);
  // Detached props (a loose sidearm, a floating prop bone far from the body) are
  // a big part of "misplaced parts" on model pages: drop meshes well outside the body.
  const far = list.filter((x) => !keep.includes(x) && x.c.distanceTo(anchor.c) > anchor.diag * 2.2);
  for (const x of far) {
    if (x.o.parent) x.o.parent.remove(x.o);
  }
  const box = new THREE.Box3();
  for (const x of (keep.length ? keep : [anchor])) box.union(x.b);
  return box;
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
