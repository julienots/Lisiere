"""Ground sampling: ray casts, surface normals and surface profiles.

The sampler snapshots evaluated ground meshes once (modifiers, displacement and
geometry nodes included), so baking never depends on the viewport state.
"""

import math

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

from . import profiles

ATTR_FIELDS = ("tar_sink", "tar_friction", "tar_roughness", "tar_wetness")
DOWN = Vector((0.0, 0.0, -1.0))


class _Image:
    """Bilinear, wrapping image sampler over a cached float array."""

    def __init__(self, img):
        w, h = img.size
        if w == 0 or h == 0:
            raise ValueError("image %r has no pixels" % img.name)
        buf = np.empty(w * h * img.channels, dtype=np.float32)
        img.pixels.foreach_get(buf)
        self.px = buf.reshape(h, w, img.channels)
        self.w, self.h = w, h

    def sample(self, u, v, channel):
        x = (u % 1.0) * self.w - 0.5
        y = (v % 1.0) * self.h - 0.5
        x0, y0 = math.floor(x), math.floor(y)
        fx, fy = x - x0, y - y0
        x0 %= self.w
        y0 %= self.h
        x1, y1 = (x0 + 1) % self.w, (y0 + 1) % self.h
        c = min(channel, self.px.shape[2] - 1)
        a = self.px[y0, x0, c] * (1 - fx) + self.px[y0, x1, c] * fx
        b = self.px[y1, x0, c] * (1 - fx) + self.px[y1, x1, c] * fx
        return float(a * (1 - fy) + b * fy)


class _MaterialProfile:
    """Base profile plus an optional texture mask that blends to a second profile.

    Material custom properties:
      tar_mask_image    image name; the mask is read from it through the UVs
      tar_mask_channel  0..3 (default 0 = red)
      tar_mask_preset   profile reached where the mask is white (default mud)
      tar_mask_strength 0..1 (default 1)
      tar_mask_uv       UV map name (default: active render UV map)
    """

    def __init__(self, mat, images):
        self.base = profiles.from_material(mat)
        self.mask = None
        if mat is None:
            return
        name = mat.get("tar_mask_image")
        if not name or name not in bpy.data.images:
            return
        if name not in images:
            images[name] = _Image(bpy.data.images[name])
        self.mask = images[name]
        self.channel = int(mat.get("tar_mask_channel", 0))
        self.strength = float(mat.get("tar_mask_strength", 1.0))
        self.other = profiles.preset(mat.get("tar_mask_preset", "mud"))
        self.uv_name = mat.get("tar_mask_uv")


class _Part:
    def __init__(self, ob, depsgraph, images):
        ev = ob.evaluated_get(depsgraph)
        me = ev.to_mesh()
        try:
            me.calc_loop_triangles()
            mw = ev.matrix_world.copy()
            nv, nt, nl = len(me.vertices), len(me.loop_triangles), len(me.loops)
            co = np.empty(nv * 3, dtype=np.float64)
            me.vertices.foreach_get("co", co)
            co = co.reshape(nv, 3)
            m = np.array(mw, dtype=np.float64)
            self.verts = co @ m[:3, :3].T + m[:3, 3]
            tv = np.empty(nt * 3, dtype=np.int64)
            me.loop_triangles.foreach_get("vertices", tv)
            self.tri_verts = tv.reshape(nt, 3)
            tl = np.empty(nt * 3, dtype=np.int64)
            me.loop_triangles.foreach_get("loops", tl)
            self.tri_loops = tl.reshape(nt, 3)
            tp = np.empty(nt, dtype=np.int64)
            me.loop_triangles.foreach_get("polygon_index", tp)
            self.tri_poly = tp
            pm = np.zeros(len(me.polygons), dtype=np.int64)
            if len(me.polygons):
                me.polygons.foreach_get("material_index", pm)
            self.poly_mat = pm

            self.uvs = {}
            for layer in me.uv_layers:
                buf = np.empty(nl * 2, dtype=np.float64)
                layer.data.foreach_get("uv", buf)
                self.uvs[layer.name] = buf.reshape(nl, 2)
            active = me.uv_layers.active
            self.uv_active = active.name if active else None

            self.attrs = {}
            for name in ATTR_FIELDS:
                a = me.attributes.get(name)
                if a is None or a.domain not in {"POINT", "CORNER", "FACE"}:
                    continue
                n = len(a.data)
                if a.data_type == "FLOAT":
                    buf = np.empty(n, dtype=np.float64)
                    a.data.foreach_get("value", buf)
                elif a.data_type in {"FLOAT_COLOR", "BYTE_COLOR"}:
                    tmp = np.empty(n * 4, dtype=np.float64)
                    a.data.foreach_get("color", tmp)
                    buf = tmp.reshape(n, 4)[:, 0]
                else:
                    continue
                self.attrs[name] = (a.domain, buf)

            # evaluated materials are copies that miss custom properties written
            # since the last depsgraph update (Assign Surface): read the originals
            mats = [s.material.original if s.material else None for s in ev.material_slots] or [None]
            self.mat_profiles = [_MaterialProfile(mt, images) for mt in mats]
        finally:
            ev.to_mesh_clear()
        self.bvh = BVHTree.FromPolygons(
            [tuple(v) for v in self.verts], [tuple(int(i) for i in t) for t in self.tri_verts]
        )
        self.top = float(self.verts[:, 2].max()) if len(self.verts) else 0.0
        self.name = ob.name

    def barycentric(self, tri, p):
        a, b, c = (Vector(self.verts[i]) for i in self.tri_verts[tri])
        v0, v1, v2 = b - a, c - a, p - a
        d00, d01, d11 = v0.dot(v0), v0.dot(v1), v1.dot(v1)
        d20, d21 = v2.dot(v0), v2.dot(v1)
        den = d00 * d11 - d01 * d01
        if abs(den) < 1e-18:
            return (1.0, 0.0, 0.0)
        v = (d11 * d20 - d01 * d21) / den
        w = (d00 * d21 - d01 * d20) / den
        return (1.0 - v - w, v, w)

    def interp(self, domain, data, tri, bary):
        if domain == "FACE":
            return float(data[self.tri_poly[tri]])
        idx = self.tri_verts[tri] if domain == "POINT" else self.tri_loops[tri]
        return float(sum(data[i] * w for i, w in zip(idx, bary)))

    def profile(self, tri, p):
        slot = int(self.poly_mat[self.tri_poly[tri]])
        mp = self.mat_profiles[min(slot, len(self.mat_profiles) - 1)]
        prof = dict(mp.base)
        bary = None
        if mp.mask is not None:
            bary = self.barycentric(tri, p)
            uvname = mp.uv_name if mp.uv_name in self.uvs else self.uv_active
            if uvname:
                uv = self.uvs[uvname][self.tri_loops[tri]]
                u = sum(uv[i][0] * bary[i] for i in range(3))
                v = sum(uv[i][1] * bary[i] for i in range(3))
                m = mp.mask.sample(u, v, mp.channel) * mp.strength
                prof = profiles.lerp(prof, mp.other, m)
        if self.attrs:
            if bary is None:
                bary = self.barycentric(tri, p)
            for name, (domain, data) in self.attrs.items():
                val = self.interp(domain, data, tri, bary)
                if name == "tar_wetness":
                    prof = profiles.apply_wetness(prof, val)
                else:
                    prof[name[4:]] = val
        return prof


class Hit:
    __slots__ = ("point", "normal", "profile", "part")

    def __init__(self, point, normal, profile, part):
        self.point, self.normal, self.profile, self.part = point, normal, profile, part


class GroundSampler:
    def __init__(self, objects, depsgraph):
        images = {}
        self.parts = [_Part(o, depsgraph, images) for o in objects if o.type == "MESH"]
        if not self.parts:
            raise ValueError("no ground mesh to sample")
        self.top = max(p.top for p in self.parts) + 5.0

    def cast(self, x, y, with_profile=True, ceiling=None):
        """Highest ground surface under (x, y) that is not above ``ceiling``.

        Surfaces above the ceiling (bridges, branches, roofs in the ground set)
        are skipped. If nothing lies under the ceiling, the highest surface is
        used so a foot that starts below the terrain still lands on it.
        Returns None over a hole.
        """
        best = None
        for part in self.parts:
            origin = Vector((x, y, self.top))
            for _ in range(32):
                loc, nor, tri, _d = part.bvh.ray_cast(origin, DOWN)
                if loc is None:
                    break
                cand = (loc, nor, tri, part)
                if ceiling is None or loc.z <= ceiling:
                    if best is None or loc.z > best[0].z:
                        best = cand
                    break
                origin = Vector((x, y, loc.z - 1e-4))
        if best is None and ceiling is not None:
            return self.cast(x, y, with_profile)
        if best is None:
            return None
        loc, nor, tri, part = best
        n = nor.normalized()
        if n.z < 0.0:
            n.negate()
        prof = part.profile(tri, loc) if with_profile else None
        return Hit(loc, n, prof, part.name)
