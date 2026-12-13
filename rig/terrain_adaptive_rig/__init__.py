"""Terrain Adaptive Rig: feet that read the ground.

3D Viewport > Sidebar (N) > Terrain Rig.
"""

import bpy
from bpy.props import BoolProperty, EnumProperty, FloatProperty, PointerProperty, StringProperty

from . import core, profiles

bl_info = {
    "name": "Terrain Adaptive Rig",
    "author": "Blender Rig Master",
    "version": (1, 0, 1),
    "blender": (4, 2, 0),
    "location": "3D Viewport > Sidebar > Terrain Rig",
    "description": "Bakes locomotion onto real terrain: slope, sink, slip and footsteps per surface",
    "category": "Animation",
}

FOOT_PATTERNS = (
    ("foot_ik.L", "foot_ik.R"), ("foot.ik.L", "foot.ik.R"), ("IK_Foot_L", "IK_Foot_R"),
    ("ik_foot_l", "ik_foot_r"), ("Foot_IK_L", "Foot_IK_R"), ("CTRL_foot.L", "CTRL_foot.R"),
    ("foot_ctrl.L", "foot_ctrl.R"), ("foot_ik_L", "foot_ik_R"),
)
BODY_NAMES = ("torso", "root_body", "COG", "cog", "hips_ctrl", "CTRL_hips", "pelvis_ctrl", "Hips", "hips")


def _poll_armature(_self, ob):
    return ob.type == "ARMATURE"


class TAR_Settings(bpy.types.PropertyGroup):
    armature: PointerProperty(name="Armature", type=bpy.types.Object, poll=_poll_armature)
    foot_left: StringProperty(name="Left foot control")
    foot_right: StringProperty(name="Right foot control")
    body: StringProperty(name="Body control", description="Bone that carries the pelvis (torso, COG)")
    ground: PointerProperty(name="Ground", type=bpy.types.Collection,
                            description="Collection holding every walkable mesh")
    forward_axis: EnumProperty(name="Toe axis", default="Y", items=[
        (a, a, "Local axis of the foot control that points to the toes")
        for a in ("Y", "-Y", "X", "-X", "Z", "-Z")])
    heel_offset: FloatProperty(name="Heel", default=0.06, min=0.0, unit="LENGTH")
    toe_offset: FloatProperty(name="Toe", default=0.16, min=0.0, unit="LENGTH")
    half_width: FloatProperty(name="Half width", default=0.045, min=0.0, unit="LENGTH")
    contact_height: FloatProperty(name="Contact height", default=0.02, min=0.0, unit="LENGTH")
    release_height: FloatProperty(name="Release height", default=0.09, min=0.0, unit="LENGTH")
    max_tilt: FloatProperty(name="Max ankle tilt", default=35.0, min=0.0, max=80.0)
    tilt_strength: FloatProperty(name="Tilt", default=1.0, min=0.0, max=1.5)
    sink_scale: FloatProperty(name="Sink", default=1.0, min=0.0, max=4.0)
    slip_scale: FloatProperty(name="Slip", default=1.0, min=0.0, max=4.0)
    roughness_scale: FloatProperty(name="Roughness", default=1.0, min=0.0, max=4.0)
    body_smooth: FloatProperty(name="Body smoothing", default=2.5, min=0.0, max=12.0)
    leg_reach: FloatProperty(name="Leg reach", default=0.985, min=0.8, max=1.0)
    use_reference: BoolProperty(name="Custom flat height", default=False)
    reference_z: FloatProperty(name="Flat height", default=0.0, unit="LENGTH")
    events_path: StringProperty(name="Footstep JSON", subtype="FILE_PATH")
    preset: EnumProperty(name="Surface", items=[(k, k.capitalize(), "") for k in profiles.PRESETS])


class TAR_OT_detect(bpy.types.Operator):
    bl_idname = "tar.detect_bones"
    bl_label = "Detect Controls"
    bl_description = "Guess foot and body controls from common rig naming"

    def execute(self, context):
        s = context.scene.tar
        ob = s.armature or context.object
        if ob is None or ob.type != "ARMATURE":
            self.report({"ERROR"}, "Select an armature")
            return {"CANCELLED"}
        s.armature = ob
        bones = ob.pose.bones
        for left, right in FOOT_PATTERNS:
            if left in bones and right in bones:
                s.foot_left, s.foot_right = left, right
                break
        for name in BODY_NAMES:
            if name in bones:
                s.body = name
                break
        self.report({"INFO"}, "Feet: %s / %s, body: %s" % (s.foot_left or "?", s.foot_right or "?", s.body or "?"))
        return {"FINISHED"}


class TAR_OT_bake(bpy.types.Operator):
    bl_idname = "tar.bake"
    bl_label = "Bake On Terrain"
    bl_description = "Write a terrain-adapted copy of the active action"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        s = context.scene.tar
        feet = [b for b in (s.foot_left, s.foot_right) if b]
        if s.armature is None or not feet or s.ground is None:
            self.report({"ERROR"}, "Set armature, foot controls and ground collection")
            return {"CANCELLED"}
        ground = [o for o in s.ground.all_objects if o.type == "MESH"]
        mode = context.object.mode if context.object else "OBJECT"
        if mode != "OBJECT":
            bpy.ops.object.mode_set(mode="OBJECT")
        try:
            res = core.bake(
                context.scene, s.armature, feet, s.body or None, ground,
                forward_axis=s.forward_axis, heel_offset=s.heel_offset, toe_offset=s.toe_offset,
                half_width=s.half_width, contact_height=s.contact_height,
                release_height=s.release_height, max_tilt=s.max_tilt, tilt_strength=s.tilt_strength,
                sink_scale=s.sink_scale, slip_scale=s.slip_scale, roughness_scale=s.roughness_scale,
                body_smooth=s.body_smooth, leg_reach=s.leg_reach,
                reference_z=s.reference_z if s.use_reference else None,
                events_path=s.events_path,
            )
        except (ValueError, TypeError) as exc:
            self.report({"ERROR"}, str(exc))
            return {"CANCELLED"}
        finally:
            if mode != "OBJECT" and context.object:
                bpy.ops.object.mode_set(mode=mode)
        self.report({"INFO"}, "Baked %s: %d frames, %d footsteps" % (
            res["action"].name, len(res["frames"]), sum(e["type"] == "plant" for e in res["events"])))
        return {"FINISHED"}


class TAR_OT_assign(bpy.types.Operator):
    bl_idname = "tar.assign_preset"
    bl_label = "Assign Surface"
    bl_description = "Store the chosen surface profile on the active material"
    bl_options = {"REGISTER", "UNDO"}

    def execute(self, context):
        ob = context.object
        mat = ob.active_material if ob else None
        if mat is None:
            self.report({"ERROR"}, "Active object has no material")
            return {"CANCELLED"}
        key = context.scene.tar.preset
        mat["tar_preset"] = key
        for f, v in profiles.PRESETS[key].items():
            mat["tar_" + f] = v
        mat.update_tag()
        self.report({"INFO"}, "%s is now %s" % (mat.name, key))
        return {"FINISHED"}


class TAR_PT_panel(bpy.types.Panel):
    bl_label = "Terrain Adaptive Rig"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Terrain Rig"

    def draw(self, context):
        s = context.scene.tar
        lay = self.layout
        col = lay.column(align=True)
        col.prop(s, "armature")
        if s.armature:
            col.prop_search(s, "foot_left", s.armature.pose, "bones")
            col.prop_search(s, "foot_right", s.armature.pose, "bones")
            col.prop_search(s, "body", s.armature.pose, "bones")
        col.operator("tar.detect_bones", icon="VIEWZOOM")
        lay.prop(s, "ground")

        box = lay.box()
        box.label(text="Foot", icon="MOD_DYNAMICPAINT")
        box.prop(s, "forward_axis")
        row = box.row(align=True)
        row.prop(s, "heel_offset")
        row.prop(s, "toe_offset")
        box.prop(s, "half_width")
        row = box.row(align=True)
        row.prop(s, "contact_height")
        row.prop(s, "release_height")
        box.prop(s, "max_tilt")

        box = lay.box()
        box.label(text="Response", icon="FORCE_TURBULENCE")
        for p in ("tilt_strength", "sink_scale", "slip_scale", "roughness_scale", "body_smooth", "leg_reach"):
            box.prop(s, p)
        row = box.row(align=True)
        row.prop(s, "use_reference")
        sub = row.row()
        sub.enabled = s.use_reference
        sub.prop(s, "reference_z", text="")
        box.prop(s, "events_path")

        lay.operator("tar.bake", icon="REC")

        box = lay.box()
        box.label(text="Surface of active material", icon="MATERIAL")
        row = box.row(align=True)
        row.prop(s, "preset", text="")
        row.operator("tar.assign_preset", text="Assign")
        ob = context.object
        mat = ob.active_material if ob else None
        if mat:
            p = profiles.from_material(mat)
            box.label(text="sink %.0f mm  grip %.2f  rough %.1f°" % (p["sink"] * 1000, p["friction"], p["roughness"]))
            if mat.get("tar_mask_image"):
                box.label(text="mask: %s -> %s" % (mat["tar_mask_image"], mat.get("tar_mask_preset", "mud")))


CLASSES = (TAR_Settings, TAR_OT_detect, TAR_OT_bake, TAR_OT_assign, TAR_PT_panel)


def register():
    for c in CLASSES:
        bpy.utils.register_class(c)
    bpy.types.Scene.tar = PointerProperty(type=TAR_Settings)


def unregister():
    del bpy.types.Scene.tar
    for c in reversed(CLASSES):
        bpy.utils.unregister_class(c)
