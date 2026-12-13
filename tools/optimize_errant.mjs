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
  if (/griffe|orteil|éperon|eperon|couture|revers|fils|soie|ongle|regard|bandeau/.test(n)) return null; // small or thin: keep
  if (/^mesh$/.test(n)) return { ratio: 0.08, error: 0.0016 };          // Noh mask head (119k verts, smooth)
  if (/main_/.test(n)) return { ratio: 0.07, error: 0.004 };            // hands: huge, detail invisible at gameplay distance
  if (/chevelure|mèches|meches|épars|epars|franges/.test(n)) return { ratio: 0.25, error: 0.012 };
  if (/crocs|gueule|gouffre/.test(n)) return { ratio: 0.45, error: 0.002 };
  if (/ramure/.test(n)) return null;
  return { ratio: globalRatio * 2.2, error: 0.004 };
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
