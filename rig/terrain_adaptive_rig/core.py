"""Terrain-adaptive bake.

Takes a locomotion animation authored on flat ground and rewrites it so that
every foot lands on the real terrain:

  * four probes per foot (heel, toe, inner, outer) fit the ground plane, so the
    sole matches slopes, steps and bumps instead of a single noisy normal
  * the planted ankle stays above its source contact point and rises until the
    tilted sole touches the fitted plane (no sideways drift while planted)
  * the foot sinks according to the surface profile under it (material,
    texture mask, mesh attributes), with settling and suction lag on lift
  * low friction slopes make a planted foot slip downhill, up to slide_max
  * rough surfaces add a deterministic micro-tilt per footprint
  * the swing foot follows the ground under it (smoothed) and never clips it
  * the body bone drops so both legs can reach, without exceeding leg length
  * footstep events (frame, foot, surface, intensity) are exported for audio

The source action is never modified: the result is written to a copy.
"""

import json
import math

import bpy
from mathutils import Matrix, Quaternion, Vector

from .sampler import GroundSampler

UP = Vector((0.0, 0.0, 1.0))

DEFAULTS = {
    "frame_start": None,        # None = first key of the source action (not the scene range)
    "frame_end": None,          # None = last key of the source action
    "reference_z": None,        # flat ground height of the source clip; None = armature origin
    "forward_axis": "Y",        # foot control local axis pointing to the toes: X, Y, Z, -X, -Y, -Z
    "heel_offset": 0.06,        # m behind the control
    "toe_offset": 0.16,         # m ahead of the control
    "half_width": 0.045,        # m to each side
    "contact_height": 0.02,     # m above rest height: fully planted below this
    "release_height": 0.09,     # m above rest height: fully free above this
    "contact_speed": 0.25,      # m/s horizontal: fully planted below this
    "release_speed": 1.0,       # m/s horizontal: fully free above this
    "max_tilt": 35.0,           # degrees the ankle may tilt to match the ground
    "tilt_strength": 1.0,
    "sink_scale": 1.0,
    "slip_scale": 1.0,
    "roughness_scale": 1.0,
    "body_smooth": 2.5,         # frames (gaussian sigma) for the body offset
    "swing_smooth": 3.0,        # frames (gaussian sigma) for ground under a swinging foot
    "leg_reach": 0.985,         # max fraction of leg length the IK chain may stretch to
    "max_step": 0.6,            # m a foot may climb between frames; higher surfaces are ignored
    "impact_sink": 0.6,         # extra sink fraction after a hard landing (>= 4 m/s down)
    "air_threshold": 0.05,      # all feet under this contact weight = airborne (jump, run flight)
    "action_suffix": "_terrain",
    "require_ik": True,         # refuse foot controls that drive no IK chain (the leg would not follow)
    "events_path": "",          # optional JSON file for footstep events
}


# ----------------------------------------------------------------- helpers

def smoothstep(e0, e1, x):
    if e1 == e0:
        return 1.0 if x >= e1 else 0.0
    t = min(max((x - e0) / (e1 - e0), 0.0), 1.0)
    return t * t * (3.0 - 2.0 * t)


def gaussian(values, sigma):
    """Zero-phase gaussian smoothing with mirrored edges (no lag, unlike a filter)."""
    n = len(values)
    if sigma <= 0.0 or n < 3:
        return list(values)
    r = max(1, int(math.ceil(sigma * 3.0)))
    kernel = [math.exp(-0.5 * (i / sigma) ** 2) for i in range(-r, r + 1)]
    out = []
    for i in range(n):
        acc = wsum = 0.0
        for k, w in zip(range(-r, r + 1), kernel):
            j = i + k
            if j < 0:
                j = -j
            if j >= n:
                j = 2 * n - 2 - j
            j = min(max(j, 0), n - 1)
            acc += values[j] * w
            wsum += w
        out.append(acc / wsum)
    return out


def hash01(x, y, seed):
    h = math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453
    return h - math.floor(h)


def axis_vector(name):
    sign = -1.0 if name.startswith("-") else 1.0
    v = {"X": (1, 0, 0), "Y": (0, 1, 0), "Z": (0, 0, 1)}[name.lstrip("-")]
    return Vector(v) * sign


def clamp_tilt(n, max_deg, strength):
    ang = n.angle(UP, 0.0) * strength
    ang = min(ang, math.radians(max_deg))
    if ang < 1e-6:
        return UP.copy()
    axis = UP.cross(n)
    if axis.length < 1e-9:
        return UP.copy()
    return Quaternion(axis.normalized(), ang) @ UP


def find_chain(ob, foot):
    """Hip pose bone, IK target bone name and leg length for a foot control.

    Looks for an IK constraint whose target is the foot control or one of its
    descendants (Rigify and most rigs drive IK through an MCH child).
    """
    pose = ob.pose.bones
    family = {foot}
    stack = [foot]
    while stack:
        b = ob.data.bones[stack.pop()]
        for c in b.children:
            family.add(c.name)
            stack.append(c.name)
    for pb in pose:
        for con in pb.constraints:
            if con.type != "IK" or con.mute or con.target != ob or con.subtarget not in family:
                continue
            count = con.chain_count or 32
            chain = []
            cur = pb if con.use_tail else pb.parent
            while cur is not None and len(chain) < count:
                chain.append(cur)
                cur = cur.parent
            if not chain:
                continue
            length = sum(b.bone.length for b in chain)
            return chain[-1].name, con.subtarget, length
    return None, None, None


def _assign_slot(ad, action):
    """Slotted actions (Blender 4.4+): make sure the assigned action drives this object."""
    if not hasattr(ad, "action_slot") or ad.action_slot is not None:
        return
    slots = list(getattr(action, "slots", ()))
    want = getattr(ad, "last_slot_identifier", "")
    for s in slots:
        if s.identifier == want:
            ad.action_slot = s
            return
    if len(slots) == 1:
        ad.action_slot = slots[0]


# ----------------------------------------------------------------- bake

class FootTrack:
    def __init__(self, name):
        self.name = name
        self.mat = []       # original world matrices
        self.target = []    # original IK target world positions
        self.hip = []       # original hip world positions
        self.out = []       # baked world matrices
        self.weight = []
        self.normal = []
        self.sink = []
        self.surface = []
        self.ground = []


def bake(scene, armature, feet, body, ground, **opts):
    """Bake terrain adaptation. Returns a result dict (also used by the tests)."""
    o = dict(DEFAULTS)
    unknown = set(opts) - set(o)
    if unknown:
        raise TypeError("unknown option(s): %s" % ", ".join(sorted(unknown)))
    o.update(opts)
    ob = armature
    if ob is None or ob.type != "ARMATURE":
        raise ValueError("an armature object is required")
    ad = ob.animation_data
    if ad is None or ad.action is None:
        raise ValueError("the armature has no action to adapt")
    # re-baking while a baked action is active restarts from its flat-ground source,
    # otherwise the terrain offsets would be applied twice
    src = ad.action
    src_name = src.get("tar_source")
    if src_name and src_name in bpy.data.actions:
        src = bpy.data.actions[src_name]
    for name in list(feet) + ([body] if body else []):
        if name not in ob.pose.bones:
            raise ValueError("bone %r not found in %s" % (name, ob.name))
    if not feet:
        raise ValueError("at least one foot control is required")

    ar = src.frame_range
    f0 = int(o["frame_start"] if o["frame_start"] is not None else math.floor(ar[0] + 1e-6))
    f1 = int(o["frame_end"] if o["frame_end"] is not None else math.ceil(ar[1] - 1e-6))
    if f1 < f0:
        raise ValueError("empty frame range %d..%d" % (f0, f1))
    frames = list(range(f0, f1 + 1))
    n = len(frames)
    fps = scene.render.fps / scene.render.fps_base
    dt = 1.0 / fps
    keep = scene.frame_current

    depsgraph = bpy.context.evaluated_depsgraph_get()
    sampler = GroundSampler(ground, depsgraph)

    scale = ob.matrix_world.to_scale()
    uniform = (scale.x + scale.y + scale.z) / 3.0
    if max(abs(scale.x - uniform), abs(scale.y - uniform), abs(scale.z - uniform)) > 1e-4:
        raise ValueError("armature object scale must be uniform (apply scale first)")

    tracks = [FootTrack(f) for f in feet]
    chains = {}
    for t in tracks:
        hip, target, length = find_chain(ob, t.name)
        chains[t.name] = (hip, target, length * uniform if length else None)

    missing = [t.name for t in tracks if not chains[t.name][2]]
    if missing and o["require_ik"]:
        raise ValueError(
            "no IK constraint targets %s (or a child of it): moving this bone alone would not move the leg. "
            "The bake needs a leg chain (thigh > shin > foot) with an IK constraint whose target is the foot control"
            % ", ".join(missing))
    if not body and any(c[2] for c in chains.values()):
        raise ValueError("a body control is required: without it the legs cannot stay within reach")

    # ---- pass 1: read the source animation (the source action, never a baked copy)
    if ad.action != src:
        ad.action = src
        _assign_slot(ad, src)
    body_mats = []
    for f in frames:
        scene.frame_set(f)
        mw = ob.matrix_world
        if body:
            body_mats.append(mw @ ob.pose.bones[body].matrix)
        for t in tracks:
            t.mat.append(mw @ ob.pose.bones[t.name].matrix)
            hip, target, _ = chains[t.name]
            t.hip.append(mw @ ob.pose.bones[hip].head if hip else None)
            t.target.append(mw @ ob.pose.bones[target].head if target else None)
    scene.frame_set(f0)
    z0 = o["reference_z"] if o["reference_z"] is not None else ob.matrix_world.translation.z

    fwd_local = axis_vector(o["forward_axis"])

    # ---- pass 2a: contact weights of every foot, then airborne phases
    # (jumps, run flight, falls): frames where no foot touches the ground
    weights, rests = {}, {}
    for t in tracks:
        locs = [m.translation for m in t.mat]
        rest = min(l.z - z0 for l in locs)
        speeds = []
        for i in range(n):
            a, b = locs[max(i - 1, 0)], locs[min(i + 1, n - 1)]
            span = (min(i + 1, n - 1) - max(i - 1, 0)) * dt or dt
            speeds.append(((b - a).to_2d().length) / span)
        w = []
        for i in range(n):
            h = locs[i].z - z0 - rest
            wh = 1.0 - smoothstep(o["contact_height"], o["release_height"], h)
            wv = 1.0 - smoothstep(o["contact_speed"], o["release_speed"], speeds[i])
            w.append(wh * wv)
        weights[t.name] = [min(max(x, 0.0), 1.0) for x in gaussian(w, 1.0)]
        rests[t.name] = rest
    airborne = [all(weights[t.name][i] < o["air_threshold"] for t in tracks) for i in range(n)]
    flights = []  # (last contact index, next contact index) around each airborne run
    i = 0
    while i < n:
        if airborne[i]:
            j = i
            while j + 1 < n and airborne[j + 1]:
                j += 1
            flights.append((i - 1 if i > 0 else None, j + 1 if j + 1 < n else None))
            i = j + 1
        else:
            i += 1

    # ---- pass 2b: compute per foot
    for t in tracks:
        locs = [m.translation for m in t.mat]
        rots = [m.to_quaternion() for m in t.mat]
        rest = rests[t.name]
        w = weights[t.name]

        # ground plane per frame from four probes
        planes = []
        fwds = []
        last_ground = None
        for i in range(n):
            p = locs[i]
            # a foot reaches surfaces up to a step above the last ground, plus
            # however high the clip lifts it (jumps onto ledges)
            lift = max(p.z - z0 - rest, 0.0)
            top = (last_ground if last_ground is not None else p.z) + o["max_step"] + lift
            fwd = (rots[i] @ fwd_local)
            fwd.z = 0.0
            fwd = fwd.normalized() if fwd.length > 1e-6 else Vector((0.0, 1.0, 0.0))
            fwds.append(fwd)
            side = fwd.cross(UP).normalized()
            center = sampler.cast(p.x, p.y, ceiling=top)
            pts = []
            for off in (-fwd * o["heel_offset"], fwd * o["toe_offset"],
                        -side * o["half_width"], side * o["half_width"]):
                q = p + off
                hit = sampler.cast(q.x, q.y, with_profile=False, ceiling=top)
                pts.append(hit.point if hit else None)
            if center is None and not any(pts):
                planes.append(None)
                continue
            if center is None:
                ref = [x for x in pts if x is not None][0]
                center = sampler.cast(ref.x, ref.y, ceiling=top)
            pts = [x if x is not None else center.point for x in pts]
            heel, toe, inner, outer = pts
            nrm = (toe - heel).cross(outer - inner)
            if nrm.length < 1e-9:
                nrm = center.normal.copy()
            nrm.normalize()
            if nrm.z < 0.0:
                nrm.negate()
            mean = (heel + toe + inner + outer) / 4.0
            zc = mean.z - (nrm.x * (p.x - mean.x) + nrm.y * (p.y - mean.y)) / max(nrm.z, 1e-3)
            planes.append((zc, nrm, center.profile, top))
            last_ground = zc

        # holes: reuse the closest valid sample so the bake never breaks
        valid = [i for i in range(n) if planes[i] is not None]
        if not valid:
            raise ValueError("foot %s never passes over the ground" % t.name)
        for i in range(n):
            if planes[i] is None:
                planes[i] = planes[min(valid, key=lambda j: abs(j - i))]

        zc = [pl[0] for pl in planes]
        zc_s = gaussian(zc, o["swing_smooth"])
        # In flight the body follows a parabola that ignores the ground under it:
        # the ground reference becomes a straight ramp from take-off to landing.
        # Parabola + linear ramp is still a parabola, so the jump stays ballistic.
        for a, b in flights:
            ga = zc_s[a] if a is not None else (zc_s[b] if b is not None else None)
            gb = zc_s[b] if b is not None else ga
            if ga is None:
                continue
            ia = a if a is not None else 0
            ib = b if b is not None else n - 1
            for k in range(max(ia, 0), ib + 1):
                u = (k - ia) / max(ib - ia, 1)
                zc_s[k] = ga + (gb - ga) * u

        # contact segments, for slip resets and per-footprint roughness
        segment = [-1] * n
        seg_id, inside = -1, False
        for i in range(n):
            if w[i] > 0.01:
                if not inside:
                    seg_id += 1
                    inside = True
                segment[i] = seg_id
            else:
                inside = False
        anchors = {}
        for i in range(n):
            s = segment[i]
            if s >= 0 and (s not in anchors or w[i] > w[anchors[s]] + 1e-6):
                anchors[s] = i
        # landing impact: a foot that comes down fast (jump, drop) packs soft
        # ground deeper for the whole contact that follows
        impact = {}
        for i in range(n):
            s = segment[i]
            if s >= 0 and s not in impact:
                j = max(i - 3, 0)
                vz = (locs[j].z - locs[i].z) / max((i - j) * dt, dt)
                impact[s] = 1.0 + o["impact_sink"] * min(max((vz - 1.0) / 3.0, 0.0), 1.0)

        sink = 0.0
        slip, slip_v, last_seg = 0.0, 0.0, -1
        for i in range(n):
            zc_i, n_raw, prof, top_i = planes[i]
            wi = w[i]
            n_t = clamp_tilt(n_raw, o["max_tilt"], o["tilt_strength"])
            s = segment[i]
            if s >= 0 and prof["roughness"] > 0.0:
                a = locs[anchors[s]]
                qx, qy = round(a.x, 2), round(a.y, 2)
                ang = math.radians(prof["roughness"] * o["roughness_scale"]) * (0.4 + 0.6 * hash01(qx, qy, 1.0))
                theta = hash01(qx, qy, 2.0) * math.tau
                axis = Vector((math.cos(theta), math.sin(theta), 0.0))
                n_t = Quaternion(axis, ang) @ n_t

            target_sink = prof["sink"] * o["sink_scale"] * wi * (impact[s] if s >= 0 else 1.0)
            tau = max(prof["settle"], 1e-3)
            sink += (target_sink - sink) * (1.0 - math.exp(-dt / tau))

            if s != last_seg and s >= 0:
                slip, slip_v, last_seg = 0.0, 0.0, s
            downhill = Vector((n_raw.x, n_raw.y, 0.0))
            if wi > 0.5 and downhill.length > 1e-6 and o["slip_scale"] > 0.0:
                theta_s = n_raw.angle(UP, 0.0)
                acc = 9.81 * (math.sin(theta_s) - prof["friction"] * math.cos(theta_s))
                if acc > 0.0:
                    slip_v += acc * dt * 0.15 * o["slip_scale"]
                    slip = min(slip + slip_v * dt, prof["slide_max"] * o["slip_scale"])
                else:
                    slip_v = 0.0
            slip_vec = downhill.normalized() * slip * wi if downhill.length > 1e-6 else Vector()

            p = locs[i]
            h_rel = p.z - z0 - rest
            ground_i = wi * zc_i + (1.0 - wi) * zc_s[i]
            swing = Vector((p.x, p.y, ground_i + rest + h_rel))
            # the ankle stays above the source contact point and is raised so the
            # sole plane (offset by rest along the normal) touches: shifting it
            # along the normal would move a planted foot sideways as w ramps
            planted = Vector((p.x, p.y, zc_i + rest / max(n_t.z, 0.2)))
            pos = swing.lerp(planted, wi) + slip_vec
            pos.z -= sink

            q_tilt = Quaternion().slerp(UP.rotation_difference(n_t), wi)
            rot = q_tilt @ rots[i]

            # rigid sole: no sole point may enter the ground (minus the sink);
            # when planted, the lowest clearance is closed so one point touches,
            # like a real shoe on a bump (heel floats) or in a hollow (arch floats)
            fwd_t = q_tilt @ fwds[i]
            side_t = q_tilt @ fwds[i].cross(UP).normalized()
            sole = pos - (q_tilt @ UP) * rest
            gap = None
            for off in (Vector(), -fwd_t * o["heel_offset"], fwd_t * o["toe_offset"],
                        -side_t * o["half_width"], side_t * o["half_width"]):
                q = sole + off
                hit = sampler.cast(q.x, q.y, with_profile=False, ceiling=top_i)
                if hit is not None:
                    g = hit.point.z - sink - q.z
                    gap = g if gap is None else max(gap, g)
            if gap is not None:
                pos.z += wi * gap + (1.0 - wi) * max(gap, 0.0)
            t.out.append(Matrix.LocRotScale(pos, rot, t.mat[i].to_scale()))
            t.weight.append(wi)
            t.normal.append(n_t.copy())
            t.sink.append(sink)
            t.surface.append(prof["sound"])
            t.ground.append(zc_i)

    # ---- body offset: lowest foot offset, smoothed, then leg reach guard
    def reach_limit(i, dz):
        lim = dz
        for t in tracks:
            hip, target, length = chains[t.name]
            if not hip or not length:
                continue
            rel = t.mat[i].inverted() @ t.target[i] if t.target[i] is not None else Vector()
            tgt = t.out[i] @ rel
            h = t.hip[i] + Vector((0.0, 0.0, lim))
            reach = length * o["leg_reach"]
            dh = (h - tgt).to_2d().length
            if (h - tgt).length > reach:
                vert = math.sqrt(max(reach * reach - dh * dh, 0.0))
                lim = min(lim, tgt.z + vert - t.hip[i].z)
        return lim

    # Only the correction a leg needs (limit - wanted height, <= 0) is eroded
    # over the radius the gaussian reads. Then want + smooth(correction) never
    # exceeds the reach limit, stays smooth, and the body dips just enough,
    # a few frames ahead, instead of staying crouched.
    sigma = max(o["body_smooth"], 0.0)
    raw = [min(t.out[i].translation.z - t.mat[i].translation.z for t in tracks) for i in range(n)]
    want = gaussian(raw, sigma)
    corr = [min(0.0, reach_limit(i, 1e3) - want[i]) for i in range(n)]
    sc = max(1.0, sigma * 0.6)
    r = int(math.ceil(sc * 3.0))
    eroded = [min(corr[max(i - r, 0):i + r + 1]) for i in range(n)]
    dz = [a + c for a, c in zip(want, gaussian(eroded, sc))]

    # ---- pass 3: write into a copy of the action
    src.use_fake_user = True  # the source loses its only user below; keep it on save
    dst = src.copy()
    dst["tar_source"] = src.name
    ad.action = dst
    _assign_slot(ad, dst)
    # a previous bake of the same source is replaced instead of piling up .001 copies
    name = src.name + o["action_suffix"]
    old = bpy.data.actions.get(name)
    if old is not None and old != dst and old.get("tar_source") == src.name and old.users == 0:
        bpy.data.actions.remove(old)
    dst.name = name

    def key(pb, f, prev):
        pb.keyframe_insert("location", frame=f, group=pb.name)
        mode = pb.rotation_mode
        if mode == "QUATERNION":
            if prev.get(pb.name) is not None and pb.rotation_quaternion.dot(prev[pb.name]) < 0.0:
                pb.rotation_quaternion = -pb.rotation_quaternion
            prev[pb.name] = pb.rotation_quaternion.copy()
            pb.keyframe_insert("rotation_quaternion", frame=f, group=pb.name)
        elif mode == "AXIS_ANGLE":
            pb.keyframe_insert("rotation_axis_angle", frame=f, group=pb.name)
        else:
            e = pb.matrix_basis.to_euler(mode, prev[pb.name]) if prev.get(pb.name) else pb.matrix_basis.to_euler(mode)
            pb.rotation_euler = e
            prev[pb.name] = e.copy()
            pb.keyframe_insert("rotation_euler", frame=f, group=pb.name)

    if body:
        pb = ob.pose.bones[body]
        for i, f in enumerate(frames):
            scene.frame_set(f)
            m = Matrix.Translation((0.0, 0.0, dz[i])) @ body_mats[i]
            pb.matrix = ob.matrix_world.inverted() @ m
            pb.keyframe_insert("location", frame=f, group=pb.name)

    # seed rotation continuity from the frame just before the range, which keeps
    # the source keys, so a partial bake never spins at its boundaries
    prev = {}
    scene.frame_set(f0 - 1)
    for t in tracks:
        pb = ob.pose.bones[t.name]
        if pb.rotation_mode == "QUATERNION":
            prev[t.name] = pb.rotation_quaternion.copy()
        elif pb.rotation_mode != "AXIS_ANGLE":
            prev[t.name] = pb.rotation_euler.copy()
    for i, f in enumerate(frames):
        scene.frame_set(f)  # re-evaluates the new body keys, so children use fresh parents
        inv = ob.matrix_world.inverted()
        for t in tracks:
            pb = ob.pose.bones[t.name]
            pb.matrix = inv @ t.out[i]
        for t in tracks:
            key(ob.pose.bones[t.name], f, prev)

    # ---- footstep events
    events = []
    for t in tracks:
        prev_w = 0.0
        for i, f in enumerate(frames):
            wi = t.weight[i]
            if wi >= 0.6 > prev_w:
                j = max(i - 3, 0)
                vz = (t.mat[j].translation.z - t.mat[i].translation.z) / max((i - j) * dt, dt)
                p = t.out[i].translation
                events.append({
                    "frame": f, "time": round((f - f0) * dt, 4), "foot": t.name, "type": "plant",
                    "surface": t.surface[i], "intensity": round(min(max(vz / 1.5, 0.15), 1.0), 3),
                    "position": [round(p.x, 4), round(p.y, 4), round(p.z, 4)],
                })
            elif wi < 0.3 <= prev_w:
                events.append({"frame": f, "time": round((f - f0) * dt, 4), "foot": t.name,
                               "type": "lift", "surface": t.surface[i]})
            prev_w = wi
    for a, b in flights:
        if a is not None:
            events.append({"frame": frames[a], "time": round((frames[a] - f0) * dt, 4), "foot": "*",
                           "type": "takeoff", "surface": tracks[0].surface[a]})
        if b is not None:
            air = (b - (a if a is not None else 0)) * dt
            events.append({"frame": frames[b], "time": round((frames[b] - f0) * dt, 4), "foot": "*",
                           "type": "land", "airtime": round(air, 4),
                           "surface": min(tracks, key=lambda t: t.out[b].translation.z).surface[b]})
    events.sort(key=lambda e: (e["frame"], e["foot"]))
    payload = {"action": dst.name, "fps": fps, "frame_start": f0, "events": events}
    txt = bpy.data.texts.get("TAR_footsteps.json") or bpy.data.texts.new("TAR_footsteps.json")
    txt.from_string(json.dumps(payload, indent=2))
    if o["events_path"]:
        with open(bpy.path.abspath(o["events_path"]), "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2)

    scene.frame_set(keep)
    return {
        "source": src, "action": dst, "frames": frames, "body_offset": dz,
        "tracks": tracks, "events": events, "reference_z": z0, "chains": chains,
        "flights": [(frames[a] if a is not None else None, frames[b] if b is not None else None) for a, b in flights],
    }
