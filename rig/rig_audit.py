"""Rig audit: finds the faults that break animation quality or game export.

Usage
  blender -b scene.blend -P rig_audit.py -- ArmatureName [--max-influences 4] [--json out.json]
  python rig_audit.py model.glb|scene.blend [ArmatureName] [...]   (Blender as a Python module)
  or, inside Blender: import rig_audit; rig_audit.report(rig_audit.audit(bpy.data.objects["Rig"]))

Severity: error (will break), warn (likely visible), info (worth knowing).
"""

import json
import os
import re
import sys

import bpy

# French side suffixes (Gauche / Droite) are not known to bpy.utils.flip_name
_FR_SIDE = re.compile(r"(?<=[._\- ])([GD])$|(Gauche|Droite)$")

def mirror_name(name):
    """Mirror bone name, or None when the name has no side (uses Blender's rules)."""
    prefix = ""
    if ":" in name:  # Mixamo style "mixamorig:LeftArm"
        prefix, name = name.rsplit(":", 1)
        prefix += ":"
    flipped = bpy.utils.flip_name(name)
    if flipped == name:
        m = _FR_SIDE.search(name)
        if m:
            swap = {"G": "D", "D": "G", "Gauche": "Droite", "Droite": "Gauche"}[m.group(0)]
            flipped = name[:m.start()] + swap
    return None if flipped == name else prefix + flipped


def audit(ob, max_influences=4, mobile_bones=120, tolerance=1e-3):
    out = []

    def add(sev, code, msg):
        out.append({"severity": sev, "code": code, "message": msg})

    if ob is None or ob.type != "ARMATURE":
        add("error", "not_armature", "object is not an armature")
        return out
    arm = ob.data
    bpy.context.view_layer.update()  # matrix_world is stale until the depsgraph runs
    loc, rot, s = ob.matrix_world.decompose()
    if max(abs(s.x - 1), abs(s.y - 1), abs(s.z - 1)) > 1e-4:
        add("error", "object_scale", "armature world scale is (%.4g, %.4g, %.4g) (object or parent): apply scale before animating or exporting" % tuple(s))
    if rot.angle > 1e-4:
        add("warn", "object_rotation", "armature is rotated %.1f deg in world space: apply rotation so +Z is up" % (rot.angle * 57.2958))

    bones = arm.bones
    deform = [b for b in bones if b.use_deform]
    pairs = sum(1 for b in bones if (mirror_name(b.name) or "") in bones and b.name < mirror_name(b.name))
    add("info", "counts", "%d bones, %d deform, %d mirror pairs" % (len(bones), len(deform), pairs))

    def depth(b):
        d = 0
        while b.parent is not None:
            b, d = b.parent, d + 1
        return d

    deepest = max((depth(b) for b in bones), default=0)
    if len(bones) >= 6 and deepest <= 2:
        add("warn", "flat_hierarchy", "no bone chain is deeper than %d below %s (point joints, e.g. a glTF skin "
            "without hierarchy): a leg needs pelvis > thigh > shin > foot, so IK and the terrain bake cannot work"
            % (deepest, ", ".join(sorted({b.name for b in bones if b.parent is None}))))
    if not any(c.type == "IK" for pb in ob.pose.bones for c in pb.constraints):
        add("info", "no_ik", "no IK constraint: feet and hands are FK only (the terrain bake needs foot IK)")
    ad = ob.animation_data
    if ad is not None and ad.action is not None:
        a0, a1 = ad.action.frame_range
        sc = bpy.context.scene
        if (round(a0), round(a1)) != (sc.frame_start, sc.frame_end):
            add("info", "frame_range", "action %s spans %g..%g but the scene range is %d..%d"
                % (ad.action.name, a0, a1, sc.frame_start, sc.frame_end))
    if len(deform) > mobile_bones:
        add("warn", "mobile_bones", "%d deform bones exceed the mobile budget of %d" % (len(deform), mobile_bones))

    for b in deform:
        p = b.parent
        while p is not None and not p.use_deform:
            p = p.parent
        if b.parent is not None and not b.parent.use_deform:
            add("warn", "deform_parent", "deform bone %s has non-deform parent %s: a deform-only export re-parents it to %s"
                % (b.name, b.parent.name, p.name if p else "nothing"))

    for b in bones:
        mname = mirror_name(b.name)
        if mname is None or mname == b.name:
            continue
        other = bones.get(mname)
        if other is not None and b.name > mname:
            continue  # each pair is checked once
        if other is None:
            add("warn", "mirror_missing", "%s has no mirror (%s)" % (b.name, mname))
            continue
        for attr in ("head_local", "tail_local"):
            a, c = getattr(b, attr), getattr(other, attr)
            if abs(a.x + c.x) > tolerance or abs(a.y - c.y) > tolerance or abs(a.z - c.z) > tolerance:
                add("warn", "mirror_position", "%s and %s are not symmetric (%s)" % (b.name, mname, attr))
                break
        za, zc = b.matrix_local.col[2].xyz, other.matrix_local.col[2].xyz
        if abs(za.x + zc.x) > 0.02 or abs(za.y - zc.y) > 0.02 or abs(za.z - zc.z) > 0.02:
            add("warn", "mirror_roll", "%s and %s have unmirrored roll: poses will not copy-flip cleanly" % (b.name, mname))

    for pb in ob.pose.bones:
        for con in pb.constraints:
            tgt = getattr(con, "target", None)
            sub = getattr(con, "subtarget", "")
            optional = {"IK", "PIVOT", "LIMIT_ROTATION", "LIMIT_LOCATION", "LIMIT_SCALE", "MAINTAIN_VOLUME"}
            if hasattr(con, "target") and tgt is None and con.type not in optional:
                add("error", "constraint_target", "%s: %s has no target" % (pb.name, con.name))
            elif tgt is not None and tgt.type == "ARMATURE" and sub and sub not in tgt.pose.bones:
                add("error", "constraint_subtarget", "%s: %s targets missing bone %s" % (pb.name, con.name, sub))
            if con.type == "IK":
                if con.chain_count == 0:
                    add("warn", "ik_chain", "%s: IK chain runs to the root, set chain length" % pb.name)
                if con.chain_count == 2 and con.pole_target is None:
                    add("warn", "ik_pole", "%s: two-bone IK without pole target, the knee or elbow can flip" % pb.name)
                par = pb.parent
                if par is not None and abs(par.bone.vector.angle(pb.bone.vector, 0.0)) < 0.01:
                    add("warn", "ik_straight", "%s: chain is perfectly straight in rest pose, IK cannot pick a bend direction" % pb.name)

    names = {b.name for b in deform}
    skinned = [c for c in bpy.data.objects if c.type == "MESH" and (
        (c.parent == ob and c.parent_type != "BONE")  # bone-parented props are rigid, not skinned
        or any(m.type == "ARMATURE" and m.object == ob for m in c.modifiers))]
    for child in skinned:
        if not any(m.type == "ARMATURE" and m.object == ob for m in child.modifiers):
            add("error", "no_modifier", "%s is parented but has no armature modifier" % child.name)
        groups = {g.index: g.name for g in child.vertex_groups}
        stray = sorted(n for n in groups.values() if n not in names and n in bones)
        if stray:
            add("warn", "nondeform_groups", "%s has weights on non-deform bones: %s" % (child.name, ", ".join(stray[:6])))
        over = unweighted = unnormal = 0
        for v in child.data.vertices:
            ws = [g.weight for g in v.groups if groups.get(g.group) in names and g.weight > 1e-4]
            if not ws:
                unweighted += 1
                continue
            if len(ws) > max_influences:
                over += 1
            if abs(sum(ws) - 1.0) > 0.01:
                unnormal += 1
        if unweighted:
            add("error", "unweighted", "%s: %d vertices have no deform weight and will stay behind" % (child.name, unweighted))
        if over:
            add("warn", "influences", "%s: %d vertices exceed %d influences (Godot mobile)" % (child.name, over, max_influences))
        if unnormal:
            add("info", "normalize", "%s: %d vertices are not normalized" % (child.name, unnormal))
    return out


def report(findings):
    order = {"error": 0, "warn": 1, "info": 2}
    for f in sorted(findings, key=lambda f: order[f["severity"]]):
        print("[%s] %s: %s" % (f["severity"].upper(), f["code"], f["message"]))
    errors = sum(f["severity"] == "error" for f in findings)
    print("%d error(s), %d warning(s)" % (errors, sum(f["severity"] == "warn" for f in findings)))
    return errors


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    if argv and os.path.splitext(argv[0])[1].lower() in {".glb", ".gltf", ".blend"}:
        path = os.path.abspath(argv.pop(0))
        if path.lower().endswith(".blend"):
            bpy.ops.wm.open_mainfile(filepath=path)
        else:
            bpy.ops.wm.read_factory_settings(use_empty=True)
            bpy.ops.import_scene.gltf(filepath=path)
    name = argv[0] if argv and not argv[0].startswith("--") else next(
        (o.name for o in bpy.data.objects if o.type == "ARMATURE"), None)
    inf = int(argv[argv.index("--max-influences") + 1]) if "--max-influences" in argv else 4
    res = audit(bpy.data.objects.get(name), max_influences=inf)
    if "--json" in argv:
        with open(argv[argv.index("--json") + 1], "w", encoding="utf-8") as fh:
            json.dump(res, fh, indent=2)
    sys.exit(1 if report(res) else 0)
