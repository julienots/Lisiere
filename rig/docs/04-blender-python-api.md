# Blender Python for riggers (4.2 to 5.x)

Always check `bpy.app.version` and test scripts headless (`blender -b file.blend -P script.py`, or `pip install bpy` for Blender as a Python module). These points were verified on 5.3.1 unless noted.

## Actions are slotted (4.4+, required in 5.x)
- `Action.fcurves` no longer exists in 5.x. F-curves live in layers, strips and channel bags:
```python
act = ob.animation_data.action
slot = ob.animation_data.action_slot
bag = act.layers[0].strips[0].channelbag(slot)
fc = bag.fcurves.find('pose.bones["foot_ik.L"].location', index=2)
```
- `pose_bone.keyframe_insert("location", frame=f, group=pb.name)` still works and fills the assigned slot.
- Copying an action keeps its slots; after `ad.action = copy`, reassign `ad.action_slot` if it came back None.
- An action that loses its last user is deleted on save: set `use_fake_user = True` on sources you keep.
- For 4.2/4.3 compatibility, read slots with `getattr(ad, "action_slot", None)`.

## Bones
- Edit bones (`arm.edit_bones`) exist only in Edit Mode; bone collections: `arm.collections.new("Arm.L IK")`, `coll.assign(bone)`. Legacy layers are gone (4.0).
- `pose_bone.matrix` is in armature space; world = `ob.matrix_world @ pb.matrix`. Setting it writes loc/rot/scale of the basis using the current parent pose, so set parents first and re-evaluate (`scene.frame_set(f)`) before children.
- Euler continuity: `matrix.to_euler(mode, previous_euler)`; quaternion continuity: flip the sign when `q.dot(previous) < 0`.
- `bpy.utils.flip_name(name)` mirrors `.L/.R`, `_l/_r`, `Left/Right`, `L_` prefixes (not a `mixamorig:` prefix: split it first).
- `ob.matrix_world` is stale after changing transforms until `bpy.context.view_layer.update()`.

## Constraints and drivers
```python
ik = ob.pose.bones["shin.L"].constraints.new("IK")
ik.target, ik.subtarget, ik.chain_count = ob, "foot_ik.L", 2
ik.pole_target, ik.pole_subtarget, ik.pole_angle = ob, "knee_pole.L", math.radians(90)

d = pb.constraints["IK"].driver_add("influence").driver
d.type = "SCRIPTED"
v = d.variables.new(); v.name = "ikfk"
v.targets[0].id = ob
v.targets[0].data_path = 'pose.bones["props"]["IK_FK"]'
d.expression = "1 - ikfk"
```
- Rotational driver variable for correctives: `v.type = "ROTATION_DIFF"` or `"TRANSFORMS"` with `transform_type = "ROT_X"`, `transform_space = "LOCAL_SPACE"`.
- Custom properties on a pose bone: `pb["IK_FK"] = 1.0`, then `pb.id_properties_ui("IK_FK").update(min=0.0, max=1.0)`.

## Geometry and sampling
- Evaluated meshes (modifiers applied): `ev = ob.evaluated_get(depsgraph); me = ev.to_mesh()`, then `ev.to_mesh_clear()`.
- Fast bulk reads: `me.vertices.foreach_get("co", numpy_array)`; triangles: `me.calc_loop_triangles()`, `loop_triangles.foreach_get("vertices" | "loops" | "polygon_index", ...)`.
- Ray casts: `mathutils.bvhtree.BVHTree.FromPolygons(verts, tris)` in world space; `ray_cast(origin, direction)` returns location, normal, index, distance.
- Image pixels: `img.pixels.foreach_get(float_array)`, rows from the bottom, RGBA.

## Operators and context
- Prefer data API over `bpy.ops`. When an operator is unavoidable: `with bpy.context.temp_override(object=ob, active_object=ob): bpy.ops....`.
- Mode switches need an active object: `bpy.context.view_layer.objects.active = ob`.

## Extensions (4.2+)
A folder with `__init__.py` and `blender_manifest.toml` (`schema_version`, `id`, `version`, `name`, `maintainer`, `type = "add-on"`, `blender_version_min`, `license`, optional `[permissions]`), zipped. Installed from Preferences > Get Extensions > Install from Disk.

## Headless rendering for checks
Workbench needs OpenGL: on a server install Mesa (`libegl1 libgl1-mesa-dri`) for software rendering, or use Cycles on CPU. Render contact sheets of key frames from the side and the front, then look at them: numbers alone miss ugly poses.
