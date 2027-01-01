// Drop duplicate copies from a character GLB (the split-object export repeats the
// whole rig + every outfit mesh per LOD/prefab: Onyx had 9 copies, DKDoll 6, most 3).
// Keeps the first mesh node per unique mesh name.
// Needs: npm i @gltf-transform/core@4 @gltf-transform/extensions@4 draco3dgltf
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';

if (process.argv.length < 4) {
  console.error('usage: node glb_dedupe.mjs <in.glb> <out.glb>');
  process.exit(2);
}
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'draco3d.decoder': await draco3d.createDecoderModule(),
  'draco3d.encoder': await draco3d.createEncoderModule(),
});
const doc = await io.read(process.argv[2]);
const root = doc.getRoot();
const scene = root.listScenes()[0];

// Drop only duplicate MESH nodes (same mesh name appears N times per character).
// Bone/joint nodes are never removed here: a skin joint can share its name with
// another bone, and dropping it leaves JOINTS_0 indices pointing past
// skeleton.bones -> three.js SkinnedMesh.applyBoneTransform crash on bounds.
// gltf-transform prune removes unused skeleton copies safely afterwards.
const seenMesh = new Set();
let dropMesh = 0;
for (const n of [...root.listNodes()]) {
  const name = n.getName() || '';
  if (n.getMesh()) {
    if (seenMesh.has(name)) { n.dispose(); dropMesh++; continue; }
    seenMesh.add(name);
  }
}
for (const n of root.listNodes()) {
  if (!n.getParentNode() && n.getMesh() && !scene.listChildren().includes(n)) scene.addChild(n);
}
console.log(`dedupe: kept ${seenMesh.size} meshes, dropped ${dropMesh} mesh copies`);
await io.write(process.argv[3], doc);
