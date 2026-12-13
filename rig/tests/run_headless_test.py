"""End-to-end headless verification of the Terrain Adaptive Rig toolkit.

Usage (Blender as a Python module, or Blender itself):
  python rig/tests/run_headless_test.py assets_src/Errant.glb [--addon-dir DIR] [--audit FILE] [--json OUT]
  blender -b -P rig/tests/run_headless_test.py -- assets_src/Errant.glb

Steps
  1. register the add-on from --addon-dir (default: the folder that holds tests/)
  2. build a test terrain (6 deg slope + bumps, dirt) and a rock step 20 cm high
  3. build a two-bone IK test rig with a 4-cycle walk authored on flat ground
  4. exercise every operator (detect, assign surface, bake, panel draw) and core.bake
  5. measure foot contact, penetration, foot slide while planted, IK reach, NaN,
     frame range, re-bake idempotency, determinism, surface sink
  6. import the GLB (the Errant), check that the add-on rejects it with a clear
     reason instead of tearing the mesh, and run rig_audit on both rigs

Prints PASS/FAIL per check and exits 1 if any check fails.
"""

import argparse
import importlib
import json
import math
import os
import sys
import time

import bpy
import bmesh
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
ap = argparse.ArgumentParser()
ap.add_argument("glb", nargs="?", default="")
ap.add_argument("--addon-dir", default=os.path.dirname(HERE))
ap.add_argument("--audit", default=os.path.join(os.path.dirname(HERE), "rig_audit.py"))
ap.add_argument("--json", default="")
args = ap.parse_args(argv)

RESULTS = []
METRICS = {}


def check(name, ok, detail=""):
    RESULTS.append((name, bool(ok), detail))
    print("%s  %-44s %s" % ("PASS" if ok else "FAIL", name, detail), flush=True)


def guarded(name, fn):
    try:
        return fn()
    except Exception as exc:  # a crash is a failed check, the run continues
        import traceback
        traceback.print_exc()
        check(name, False, "%s: %s" % (type(exc).__name__, exc))
        return None


# ------------------------------------------------------------------ setup
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps, scene.render.fps_base = 24, 1.0
# deliberately leave the scene range at 1..250: the bake must follow the action range

sys.path.insert(0, os.path.abspath(args.addon_dir))
spec_dir = os.path.abspath(os.path.dirname(args.audit))
sys.path.insert(0, spec_dir)
tar = importlib.import_module("terrain_adaptive_rig")
rig_audit = importlib.import_module(os.path.splitext(os.path.basename(args.audit))[0])
guarded("register", tar.register)
check("register", hasattr(scene, "tar"))


def link(ob, col):
    col.objects.link(ob)
    return ob


def terrain_z(x, y):
    return 0.10 * y + 0.06 * math.sin(1.9 * x) * math.cos(1.4 * y) + 0.03 * math.sin(4.1 * x + 2.3 * y)


STEP_Y = (1.55, 2.6)


def build_ground():
    col = bpy.data.collections.new("Ground")
    scene.collection.children.link(col)
    me = bpy.data.meshes.new("Terrain")
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=160, y_segments=160, size=6.0)
    for v in bm.verts:
        v.co.z = terrain_z(v.co.x, v.co.y)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(bpy.data.materials.new("Dirt_path"))
    terrain = link(bpy.data.objects.new("Terrain", me), col)
    # rock step: flat top 20 cm above the highest terrain point it covers
    top = max(terrain_z(x * 0.05, y) for x in range(-20, 21) for y in STEP_Y) + 0.20
    me = bpy.data.meshes.new("Step")
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(2.0, STEP_Y[1] - STEP_Y[0], 1.0), verts=bm.verts)
    bmesh.ops.translate(bm, vec=(0.0, sum(STEP_Y) / 2, top - 0.5), verts=bm.verts)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(bpy.data.materials.new("Rock_step"))
    step = link(bpy.data.objects.new("Step", me), col)
    return col, terrain, step


ground_col, terrain, step_ob = build_ground()

# independent ground query (does not use the add-on's sampler)
_bvhs = []
for ob in (terrain, step_ob):
    m = ob.matrix_world
    ob.data.calc_loop_triangles()  # same triangulation as the sampler (quads on bumps are not planar)
    _bvhs.append(BVHTree.FromPolygons([m @ v.co for v in ob.data.vertices],
                                      [tuple(t.vertices) for t in ob.data.loop_triangles]))


def ground_at(x, y):
    best = None
    for b in _bvhs:
        loc = b.ray_cast(Vector((x, y, 50.0)), Vector((0, 0, -1)))[0]
        if loc is not None and (best is None or loc.z > best):
            best = loc.z
    return best


# ------------------------------------------------------------------ test rig
FPS, CYCLE, NCYC, SPEED = 24, 24, 4, 1.2
F0, F1 = 1, 1 + CYCLE * NCYC
ANKLE, DUTY, LIFT, HALF = 0.10, 0.6, 0.12, 0.36
HEEL, TOE, HALF_W = 0.06, 0.16, 0.045


def build_rig():
    arm = bpy.data.armatures.new("TestRig")
    ob = bpy.data.objects.new("TestRig", arm)
    scene.collection.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm.edit_bones

    def bone(name, head, tail, parent=None, deform=False, connect=False):
        b = eb.new(name)
        b.head, b.tail, b.roll = head, tail, 0.0
        b.parent = eb[parent] if parent else None
        b.use_connect = connect
        b.use_deform = deform
        return b

    bone("root", (0, 0, 0), (0, 0.4, 0))
    bone("torso", (0, 0, 1.0), (0, 0, 1.25), "root")
    bone("pelvis", (0, 0, 1.0), (0, 0, 1.15), "torso", deform=True)
    for s, x in (("L", 0.1), ("R", -0.1)):
        bone("thigh." + s, (x, 0, 1.0), (x, 0.07, 0.55), "pelvis", deform=True)
        bone("shin." + s, (x, 0.07, 0.55), (x, 0, ANKLE), "thigh." + s, deform=True, connect=True)
        bone("foot." + s, (x, 0, ANKLE), (x, 0.15, ANKLE), "shin." + s, deform=True, connect=True)
        bone("foot_ik." + s, (x, 0, ANKLE), (x, 0.15, ANKLE), "root")
        bone("knee_pole." + s, (x, 0.9, 0.55), (x, 1.0, 0.55), "torso")
    bpy.ops.object.mode_set(mode="POSE")
    pb = ob.pose.bones
    for s in "LR":
        rest_knee = (ob.matrix_world @ pb["shin." + s].head).copy()
        best = None
        for ang in (-90.0, 90.0, 0.0, 180.0):
            ik = pb["shin." + s].constraints.get("IK") or pb["shin." + s].constraints.new("IK")
            ik.target, ik.subtarget, ik.chain_count = ob, "foot_ik." + s, 2
            ik.pole_target, ik.pole_subtarget, ik.pole_angle = ob, "knee_pole." + s, math.radians(ang)
            bpy.context.view_layer.update()
            err = ((ob.matrix_world @ pb["shin." + s].head) - rest_knee).length
            if best is None or err < best[0]:
                best = (err, ang)
        pb["shin." + s].constraints["IK"].pole_angle = math.radians(best[1])
        cr = pb["foot." + s].constraints.new("COPY_ROTATION")
        cr.target, cr.subtarget = ob, "foot_ik." + s
    bpy.ops.object.mode_set(mode="OBJECT")
    return ob


def author_walk(ob):
    """Flat-ground walk: planted feet are fixed in world space, swing arcs 12 cm."""
    act = bpy.data.actions.new("Walk")
    ob.animation_data_create()
    ob.animation_data.action = act
    pb = ob.pose.bones
    y0 = -1.6
    for f in range(F0, F1 + 1):
        t = (f - F0) / FPS
        yb = y0 + SPEED * t
        pb["root"].location = (0, 0, 0)
        pb["root"].keyframe_insert("location", frame=f)
        # torso: body travels along +Y (root stays at origin), bobs 1 cm
        rest = ob.data.bones["torso"].matrix_local
        z = 0.885 + 0.01 * math.cos(4 * math.pi * (f - F0) / CYCLE)
        pb["torso"].matrix = Matrix.Translation((0.0, yb, z)) @ rest.to_3x3().to_4x4()
        pb["torso"].keyframe_insert("location", frame=f)
        for s, phase in (("L", 0.0), ("R", 0.5)):
            c = ((f - F0) / CYCLE + phase)
            k, u = math.floor(c), c - math.floor(c)
            plant_t = lambda kk: (kk - phase) * CYCLE / FPS
            plant_y = lambda kk: y0 + SPEED * plant_t(kk) + HALF
            if u < DUTY:
                y, z = plant_y(k), ANKLE
            else:
                s_ = (u - DUTY) / (1 - DUTY)
                e = s_ * s_ * (3 - 2 * s_)
                y = plant_y(k) + (plant_y(k + 1) - plant_y(k)) * e
                z = ANKLE + LIFT * math.sin(math.pi * s_)
            # foot_ik rest: head (x,0,ANKLE) pointing +Y, roll 0, so local axes = world axes
            pb["foot_ik." + s].location = (0.0, y, z - ANKLE)
            pb["foot_ik." + s].keyframe_insert("location", frame=f)
            pb["foot_ik." + s].rotation_mode = "QUATERNION"
            pb["foot_ik." + s].rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
            pb["foot_ik." + s].keyframe_insert("rotation_quaternion", frame=f)
    return act


rig = build_rig()
walk = author_walk(rig)
scene.frame_set(F0)
# sanity of the fixture: torso world z and travel
_t0 = (rig.matrix_world @ rig.pose.bones["torso"].head)
scene.frame_set(F1)
_t1 = (rig.matrix_world @ rig.pose.bones["torso"].head)
print("fixture: torso %.3f,%.3f,%.3f -> %.3f,%.3f,%.3f" % (*_t0, *_t1))


def foot_samples(ob, side, frames):
    """Evaluated deform foot (after IK) per frame: head and orientation."""
    out = []
    for f in frames:
        scene.frame_set(f)
        m = ob.matrix_world @ ob.pose.bones["foot." + side].matrix
        ik = ob.matrix_world @ ob.pose.bones["foot_ik." + side].matrix
        out.append((m, ik))
    return out


def sole_points(m):
    up, fwd, side = m.col[2].xyz.normalized(), m.col[1].xyz.normalized(), m.col[0].xyz.normalized()
    sole = m.translation - up * ANKLE
    return [sole, sole - fwd * HEEL, sole + fwd * TOE, sole - side * HALF_W, sole + side * HALF_W]


def measure(ob, res, label):
    frames = res["frames"]
    tracks = {t.name: t for t in res["tracks"]}
    m = {"contact_err_mm": 0.0, "penetration_mm": 0.0, "slide_mm": 0.0, "ik_err_mm": 0.0,
         "planted_frames": 0, "tilt_err_deg": 0.0, "leg_stretch": 0.0}
    sinks = {}
    for s in "LR":
        t = tracks["foot_ik." + s]
        samp = foot_samples(ob, s, frames)
        leg = ob.data.bones["thigh." + s].length + ob.data.bones["shin." + s].length
        for f in frames:
            scene.frame_set(f)
            hip = ob.matrix_world @ ob.pose.bones["thigh." + s].head
            ank = ob.matrix_world @ ob.pose.bones["foot." + s].head
            m["leg_stretch"] = max(m["leg_stretch"], (ank - hip).length / leg)
        seg_start = None
        for i, (fm, ik) in enumerate(samp):
            m["ik_err_mm"] = max(m["ik_err_mm"], (fm.translation - ik.translation).length * 1000)
            clear = []
            for p in sole_points(fm):
                g = ground_at(p.x, p.y)
                if g is not None:
                    clear.append(p.z - (g - t.sink[i]))
            c = min(clear)
            m["penetration_mm"] = max(m["penetration_mm"], -c * 1000)
            planted = t.weight[i] > 0.9
            if planted:
                m["planted_frames"] += 1
                m["contact_err_mm"] = max(m["contact_err_mm"], abs(c) * 1000)
                pts = sole_points(fm)  # independent plane fit through heel, toe, inner, outer
                g = [Vector((p.x, p.y, ground_at(p.x, p.y))) for p in pts[1:]]
                nrm = (g[1] - g[0]).cross(g[3] - g[2]).normalized()
                nrm = -nrm if nrm.z < 0 else nrm
                m["tilt_err_deg"] = max(m["tilt_err_deg"], math.degrees(nrm.angle(fm.col[2].xyz.normalized())))
                sinks.setdefault(t.surface[i], []).append(t.sink[i])
                if seg_start is None:
                    seg_start = fm.translation.copy()
                m["slide_mm"] = max(m["slide_mm"], (fm.translation - seg_start).to_2d().length * 1000)
            else:
                seg_start = None
    m = {k: round(v, 3) for k, v in m.items()}
    for surf, v in sinks.items():
        m["sink_mm_" + surf] = round(1000 * sum(v) / len(v), 1)
    METRICS[label] = m
    print("metrics[%s] %s" % (label, json.dumps(m)))
    return m


def action_frames(act):
    lo, hi = None, None
    for fc in iter_fcurves(act):
        for kp in fc.keyframe_points:
            x = kp.co.x
            lo = x if lo is None else min(lo, x)
            hi = x if hi is None else max(hi, x)
    return lo, hi


def iter_fcurves(act):
    if hasattr(act, "fcurves"):  # Blender < 5.0 legacy actions
        yield from act.fcurves
        return
    for layer in act.layers:
        for strip in layer.strips:
            for bag in strip.channelbags:
                yield from bag.fcurves


def has_nan(act):
    return any(not math.isfinite(kp.co.y) for fc in iter_fcurves(act) for kp in fc.keyframe_points)


def foot_positions(ob, frames):
    out = []
    for f in frames:
        scene.frame_set(f)
        out.append([(ob.matrix_world @ ob.pose.bones["foot_ik." + s].matrix).translation.copy() for s in "LR"]
                   + [(ob.matrix_world @ ob.pose.bones["torso"].matrix).translation.copy()])
    return out


# ------------------------------------------------------------------ operators on the test rig
s = scene.tar
bpy.context.view_layer.objects.active = rig
s.armature = rig
r = guarded("op detect_bones", lambda: bpy.ops.tar.detect_bones())
check("op detect_bones (test rig)", r == {"FINISHED"} and s.foot_left == "foot_ik.L" and s.body == "torso",
      "feet=%r/%r body=%r" % (s.foot_left, s.foot_right, s.body))
s.ground = ground_col

bpy.context.view_layer.objects.active = step_ob
s.preset = "rock"
r = guarded("op assign_preset", lambda: bpy.ops.tar.assign_preset())
check("op assign_preset", r == {"FINISHED"} and step_ob.active_material.get("tar_preset") == "rock")


class _Layout:
    enabled = True

    def __getattr__(self, _name):
        return lambda *a, **k: _Layout()


class _Panel:
    layout = _Layout()


r = guarded("panel draw", lambda: (tar.TAR_PT_panel.draw(_Panel(), bpy.context), True)[1])
check("panel draw", r is True)

bpy.context.view_layer.objects.active = rig
t_start = time.time()
r = guarded("op bake", lambda: bpy.ops.tar.bake())
bake_s = time.time() - t_start
check("op bake (test rig)", r == {"FINISHED"}, "%.1f s" % bake_s)
rig.animation_data.action = walk
bpy.ops.object.mode_set(mode="POSE")
r = guarded("op bake from pose mode", lambda: bpy.ops.tar.bake())
check("op bake from pose mode (mode restored)", r == {"FINISHED"} and rig.mode == "POSE", "mode %s" % rig.mode)
bpy.ops.object.mode_set(mode="OBJECT")

# direct API bake from the source action, for the measurements
rig.animation_data.action = walk
res = guarded("core.bake", lambda: tar.core.bake(scene, rig, ["foot_ik.L", "foot_ik.R"], "torso",
                                                  [terrain, step_ob], events_path=os.path.join(
                                                      bpy.app.tempdir or "/tmp", "tar_events.json")))
if res:
    act = res["action"]
    lo, hi = action_frames(act)
    check("frame range follows the action", (lo, hi) == (F0, F1) and res["frames"][0] == F0 and res["frames"][-1] == F1,
          "baked %s..%s, action %d..%d, scene %d..%d" % (lo, hi, F0, F1, scene.frame_start, scene.frame_end))
    check("no NaN in baked curves", not has_nan(act))
    src_lo, src_hi = action_frames(walk)
    check("source action kept", walk.users >= 0 and walk.name == "Walk" and (src_lo, src_hi) == (F0, F1)
          and walk.use_fake_user)
    mt = measure(rig, res, "walk_dirt")
    check("planted contact error < 2 mm", mt["contact_err_mm"] < 2.0, "%.2f mm" % mt["contact_err_mm"])
    check("penetration < 2 mm (all frames)", mt["penetration_mm"] < 2.0, "%.2f mm" % mt["penetration_mm"])
    check("planted foot slide < 2 mm (dirt, no slip)", mt["slide_mm"] < 2.0, "%.2f mm" % mt["slide_mm"])
    check("IK reaches the baked target < 1 mm", mt["ik_err_mm"] < 1.0, "%.2f mm" % mt["ik_err_mm"])
    check("leg stretch <= 0.985 of leg length", mt["leg_stretch"] <= 0.9855, "%.4f" % mt["leg_stretch"])
    check("planted foot tilt vs ground fit < 2.5 deg", mt["tilt_err_deg"] < 2.5,
          "%.2f deg (dirt roughness adds up to 1.5)" % mt["tilt_err_deg"])
    check("dirt sink ~8 mm while planted", 4.0 < mt.get("sink_mm_dirt", 0) <= 8.0, "%.1f mm" % mt.get("sink_mm_dirt", 0))
    check("rock sink ~0 mm while planted", mt.get("sink_mm_rock", 1) < 0.5, "%.1f mm" % mt.get("sink_mm_rock", 1))
    plants = [e for e in res["events"] if e["type"] == "plant"]
    surf = sorted({e["surface"] for e in plants})
    check("footstep events (plant count, surfaces)", len(plants) >= 2 * NCYC and "rock" in surf and "dirt" in surf,
          "%d plants, surfaces %s" % (len(plants), surf))
    ev_path = os.path.join(bpy.app.tempdir or "/tmp", "tar_events.json")
    check("events JSON file written", os.path.isfile(ev_path) and json.load(open(ev_path))["action"] == act.name)
    base = foot_positions(rig, res["frames"])

    # re-bake while the baked action is active: must restart from the source
    res2 = guarded("re-bake", lambda: tar.core.bake(scene, rig, ["foot_ik.L", "foot_ik.R"], "torso", [terrain, step_ob]))
    if res2:
        again = foot_positions(rig, res2["frames"])
        d = max((a - b).length for fa, fb in zip(base, again) for a, b in zip(fa, fb)) * 1000
        n_act = sum(a.name.startswith("Walk") for a in bpy.data.actions)
        check("re-bake restarts from the source", d < 0.01 and res2["source"] == walk,
              "max diff %.3f mm, %d Walk actions, source %s" % (d, n_act, res2["source"].name))
        check("bake is deterministic", d < 0.01)

    # mud everywhere (Assign Surface on the terrain): deeper sink, slip bounded
    rig.animation_data.action = walk
    bpy.context.view_layer.objects.active = terrain
    s.preset = "mud"
    bpy.ops.tar.assign_preset()
    bpy.context.view_layer.objects.active = rig
    res3 = guarded("mud bake", lambda: tar.core.bake(scene, rig, ["foot_ik.L", "foot_ik.R"], "torso", [terrain, step_ob]))
    if res3:
        mm = measure(rig, res3, "walk_mud")
        check("mud sink 30..60 mm while planted", 30.0 < mm.get("sink_mm_mud", 0) <= 60.0, "%.1f mm" % mm.get("sink_mm_mud", 0))
        check("mud contact error < 2 mm", mm["contact_err_mm"] < 2.0, "%.2f mm" % mm["contact_err_mm"])
        check("mud: no slip (friction 0.35 > 6 deg slope)", mm["slide_mm"] < 2.0, "%.2f mm" % mm["slide_mm"])
    # ice: friction 0.06 < tan(6 deg), the planted foot must slip downhill but stay under slide_max
    bpy.context.view_layer.objects.active = terrain
    s.preset = "ice"
    bpy.ops.tar.assign_preset()
    bpy.context.view_layer.objects.active = rig
    res4 = guarded("ice bake", lambda: tar.core.bake(scene, rig, ["foot_ik.L", "foot_ik.R"], "torso", [terrain, step_ob]))
    if res4:
        mi = measure(rig, res4, "walk_ice")
        check("ice: slip > 2 mm and <= slide_max 80 mm", 2.0 < mi["slide_mm"] <= 80.0, "%.2f mm" % mi["slide_mm"])

# ------------------------------------------------------------------ hop: airborne phase, ballistic body
def author_hop(ob):
    act = bpy.data.actions.new("Hop")
    ob.animation_data.action = act
    pb = ob.pose.bones
    g, T, ta, y0, y1 = 9.81, 0.5, 10, -1.0, -0.2
    rest = ob.data.bones["torso"].matrix_local.to_3x3().to_4x4()
    for f in range(1, 35):
        t = (f - ta) / FPS
        if f <= ta:
            u, h = 0.0, 0.0
        elif t >= T:
            u, h = 1.0, 0.0
        else:
            u, h = t / T, g * T / 2 * t - g * t * t / 2
        y = y0 + (y1 - y0) * u
        pb["root"].location = (0, 0, 0)
        pb["root"].keyframe_insert("location", frame=f)
        pb["torso"].matrix = Matrix.Translation((0.0, y - 0.05, 0.86 + h)) @ rest
        pb["torso"].keyframe_insert("location", frame=f)
        for sd in "LR":
            pb["foot_ik." + sd].location = (0.0, y, h)
            pb["foot_ik." + sd].rotation_quaternion = (1.0, 0.0, 0.0, 0.0)  # earlier bakes left a pose here
            pb["foot_ik." + sd].keyframe_insert("location", frame=f)
            pb["foot_ik." + sd].keyframe_insert("rotation_quaternion", frame=f)
    return act


if res:
    bpy.context.view_layer.objects.active = terrain
    s.preset = "dirt"
    bpy.ops.tar.assign_preset()
    bpy.context.view_layer.objects.active = rig
    hop = author_hop(rig)
    res5 = guarded("hop bake", lambda: tar.core.bake(scene, rig, ["foot_ik.L", "foot_ik.R"], "torso", [terrain, step_ob]))
    if res5:
        types = [e["type"] for e in res5["events"]]
        mh = measure(rig, res5, "hop")
        zs = []
        a, b = res5["flights"][0] if res5["flights"] else (None, None)
        if a is not None and b is not None:
            for f in range(a, b + 1):
                scene.frame_set(f)
                zs.append((rig.matrix_world @ rig.pose.bones["torso"].matrix).translation.z)
        d2 = [zs[i + 1] - 2 * zs[i] + zs[i - 1] for i in range(1, len(zs) - 1)]
        gerr = max(abs(x + 9.81 / FPS ** 2) for x in d2[1:-1]) * 1000 if len(d2) > 2 else 1e9
        METRICS["hop"]["ballistic_err_mm_per_frame2"] = round(gerr, 3)
        check("hop: one flight, takeoff + land events", len(res5["flights"]) == 1 and "takeoff" in types and "land" in types,
              "flights %s" % res5["flights"])
        check("hop: body stays ballistic in flight", gerr < 1.0, "%.3f mm/frame^2 vs g" % gerr)
        check("hop: landing contact < 2 mm, no penetration", mh["contact_err_mm"] < 2 and mh["penetration_mm"] < 2,
              "%.2f / %.2f mm" % (mh["contact_err_mm"], mh["penetration_mm"]))

# ------------------------------------------------------------------ profiles and sampler details
def sampler_checks():
    P = tar.profiles
    ok = P.guess_from_name("Boue_chemin") == "mud" and P.guess_from_name("Neige") == "snow"
    me = bpy.data.meshes.new("Patch")
    bm = bmesh.new()
    bm.loops.layers.uv.new()  # calc_uvs only fills an existing UV layer
    bmesh.ops.create_grid(bm, x_segments=4, y_segments=4, size=1.0, calc_uvs=True)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new("Patch", me)
    ob.location = (20.0, 0.0, 0.0)
    scene.collection.objects.link(ob)
    mat = bpy.data.materials.new("Pierre")
    me.materials.append(mat)
    img = bpy.data.images.new("mask", 8, 8)
    px = [1.0, 1.0, 1.0, 1.0] * 64
    for y in range(8):
        for x in range(4):  # left half black: rock, right half white: mud
            px[(y * 8 + x) * 4: (y * 8 + x) * 4 + 3] = [0.0, 0.0, 0.0]
    img.pixels.foreach_set(px)
    mat["tar_mask_image"] = img.name
    bpy.context.view_layer.update()
    smp = tar.sampler.GroundSampler([ob], bpy.context.evaluated_depsgraph_get())
    left, right = smp.cast(19.6, 0.0), smp.cast(20.4, 0.0)
    ok_mask = left.profile["sound"] == "rock" and abs(right.profile["sink"] - 0.06) < 1e-6
    at = me.attributes.new("tar_wetness", "FLOAT", "POINT")
    at.data.foreach_set("value", [1.0] * len(me.vertices))
    me.update()
    smp = tar.sampler.GroundSampler([ob], bpy.context.evaluated_depsgraph_get())
    wet = smp.cast(19.6, 0.0).profile
    ok_wet = abs(wet["sink"] - 0.004) < 1e-6 and wet["friction"] < 0.9 * 0.5
    check("profiles: French names, texture mask, wetness attribute", ok and ok_mask and ok_wet,
          "mask L=%s R sink=%.3f, wet rock sink=%.3f grip=%.2f" % (left.profile["sound"], right.profile["sink"],
                                                                 wet["sink"], wet["friction"]))


guarded("profiles: French names, texture mask, wetness attribute", sampler_checks)

# ------------------------------------------------------------------ audit on the test rig
findings = guarded("audit test rig", lambda: rig_audit.audit(rig))
if findings is not None:
    rig_audit.report(findings)
    codes = {f["code"] for f in findings}
    errs = [f for f in findings if f["severity"] == "error"]
    check("audit test rig: no error, symmetric", not errs and "mirror_missing" not in codes and "mirror_position" not in codes,
          "codes %s" % sorted(codes))

# ------------------------------------------------------------------ the Errant GLB
if args.glb:
    before = set(bpy.data.objects)
    r = guarded("import GLB", lambda: bpy.ops.import_scene.gltf(filepath=os.path.abspath(args.glb)))
    check("import GLB", r == {"FINISHED"})
    errant = next((o for o in bpy.data.objects if o not in before and o.type == "ARMATURE"), None)
    if errant is not None:
        bpy.context.view_layer.objects.active = errant
        s.armature = errant
        s.foot_left = s.foot_right = s.body = ""
        bpy.ops.tar.detect_bones()
        print("Errant detect: feet=%r/%r body=%r" % (s.foot_left, s.foot_right, s.body))
        feet = [b for b in ("Pied_G", "Pied_D") if b in errant.pose.bones]
        err = None
        try:
            tar.core.bake(scene, errant, feet, "Bassin" if "Bassin" in errant.pose.bones else None, [terrain])
        except (ValueError, TypeError) as exc:
            err = str(exc)
        check("Errant: bake refuses flat point joints", err is not None and "IK" in err, repr(err))
        findings = guarded("audit Errant", lambda: rig_audit.audit(errant))
        if findings is not None:
            rig_audit.report(findings)
            codes = {f["code"] for f in findings}
            check("audit Errant flags flat hierarchy / no IK", "flat_hierarchy" in codes, "codes %s" % sorted(codes))
            check("audit Errant pairs _G/_D bones", "mirror_missing" not in codes and any(
                f["code"] == "counts" and "mirror pairs" in f["message"] for f in findings), "")

guarded("unregister", tar.unregister)

failed = [r for r in RESULTS if not r[1]]
print("\n%d checks, %d passed, %d failed" % (len(RESULTS), len(RESULTS) - len(failed), len(failed)))
if args.json:
    with open(args.json, "w", encoding="utf-8") as fh:
        json.dump({"checks": RESULTS, "metrics": METRICS}, fh, indent=2)
sys.exit(1 if failed else 0)
