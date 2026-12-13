// Mobile optimisation of the Errant model.
// usage: node tools/optimize_errant.mjs <in.glb> <out.glb> [ratio]
// Welds, simplifies each mesh with an error budget tuned per part (silhouette parts are protected),
// joins primitives sharing a material, prunes, and writes meshopt-compressed GLB.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { weld, simplify, dedup, prune, join, flatten, quantize, meshopt as meshoptCompress, getSceneVertexCount, VertexCountMethod } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptEncoder } from 'meshoptimizer';

const [, , input, output, ratioArg] = process.argv;
const globalRatio = parseFloat(ratioArg || '0.14');
await MeshoptSimplifier.ready;
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(input);

const tri = () => doc.getRoot().listMeshes().reduce((s, m) => s + m.listPrimitives().reduce((a, p) => a + (p.getIndices() ? p.getIndices().getCount() / 3 : 0), 0), 0);
console.log('triangles before', tri());

await doc.transform(dedup(), weld());

// per-part budgets: ratio of triangles to keep, error = max allowed deviation relative to mesh size
function budget(name) {
  const n = name.toLowerCase();
  // thin silhouette pieces that simplification would break: keep as is
  if (/griffe|orteil|éperon|eperon|couture|revers|fils|soie|ramure/.test(n)) return null;
  if (/^mesh$/.test(n)) return { ratio: 0.04, error: 0.003 };            // Noh mask (119k verts, smooth): normals carry it
  if (/regard/.test(n)) return { ratio: 0.12, error: 0.01 };             // glowing eyes: tiny emissive blobs
  if (/bandeau|ongle/.test(n)) return { ratio: 0.35, error: 0.006 };
  if (/main_/.test(n)) return { ratio: 0.035, error: 0.006 };            // hands
  if (/chevelure|mèches|meches|épars|epars|franges/.test(n)) return { ratio: 0.13, error: 0.02 };
  if (/crocs|gouffre/.test(n)) return { ratio: 0.45, error: 0.002 };     // teeth: seen in the jumpscare, keep
  if (/gueule/.test(n)) return { ratio: 0.25, error: 0.004 };
  return { ratio: globalRatio * 1.2, error: 0.006 };
}

for (const mesh of doc.getRoot().listMeshes()) {
  const b = budget(mesh.getName());
  if (!b) continue;
  // simplify() works on the whole document; apply per mesh by temporarily isolating through a filter-like approach:
  for (const prim of mesh.listPrimitives()) {
    const tmp = doc; // simplifyPrimitive is exported in v4
    const { simplifyPrimitive } = await import('@gltf-transform/functions');
    simplifyPrimitive(prim, { simplifier: MeshoptSimplifier, ratio: b.ratio, error: b.error, lockBorder: false });
  }
}
console.log('triangles after simplify', tri());

// a single shared skin (dedup/weld may have cloned it per mesh)
{
  const skins = doc.getRoot().listSkins();
  const keep = skins[0];
  for (const n of doc.getRoot().listNodes()) if (n.getSkin() && n.getSkin() !== keep) n.setSkin(keep);
}
await doc.transform(
  join({ keepNamed: false }),
  prune(),
  dedup(),
);
console.log('meshes', doc.getRoot().listMeshes().length, 'triangles final', tri());
// no meshopt/quantize: quantize clones the skin per mesh; meshes are merged by material at load time instead
await io.write(output, doc);
console.log('written', output);
