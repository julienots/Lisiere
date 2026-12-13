# Terrain Adaptive Rig (add-on) and ground-aware animation

The add-on rewrites a locomotion action authored on flat ground so that each foot lands on the real terrain and reacts to its surface. It is tested headless on Blender 5.3 (`tests/`) and written for 4.2+.

## Install
Blender 4.2+: Edit > Preferences > Get Extensions > drop-down > Install from Disk > `terrain_adaptive_rig.zip`. The panel is in 3D Viewport > Sidebar (N) > Terrain Rig.

## Setup
1. Armature with leg IK. Foot controls (`foot_ik.L/R` or similar) whose local axis points to the toes (`Toe axis`, Y by default) and a body control carrying the pelvis (`torso`, COG). **Detect Controls** fills common names (Rigify, `IK_Foot_L`, ...).
2. Put every walkable mesh in one collection and pick it as **Ground**. Modifiers, displacement and geometry nodes are evaluated.
3. The source action must be authored on flat ground at the armature origin height (or tick *Custom flat height*).
4. Click **Bake On Terrain**. The result is a new action `<name>_terrain`; the source is kept (fake user).

## What the bake does, per frame and per foot
- Contact weight from the foot's height above its rest height and its horizontal speed (smooth, no pops).
- Four probes (heel, toe, inner, outer) fit the ground plane; the ankle tilts to it, clamped by *Max ankle tilt* (35 degrees).
- Rigid sole: five sole points are tested; none may enter the ground; when planted, the lowest gap is closed so one point touches. On a bump the heel floats, in a hollow the arch floats, like a real shoe.
- Sink with settling (first-order lag per surface) and suction delay when the foot lifts.
- Slip downhill when `sin(slope) > friction * cos(slope)`, capped by `slide_max`.
- Roughness: a deterministic micro-tilt per footprint (same stone, same tilt).
- Swing foot follows the smoothed ground under it, never clipping bumps.
- Ignores surfaces more than *max_step* (0.6 m) above the last ground height, so branches, bridges or roofs in the ground set do not catch feet.
- Jumps and every airborne phase (run flight, drops): when no foot touches the ground, the ground reference becomes a straight ramp from the take-off ground to the landing ground. Parabola + ramp is still a parabola, so the jump stays ballistic (tested: gravity measured 9.82 m/s^2 after the bake), the feet do not follow rocks passing under them, and a flat jump clip lands on a ledge 80 cm higher. The foot's own lift extends the step ceiling, so ledges above `max_step` are reached.
- Landing impact: a foot coming down faster than 1 m/s packs soft ground deeper for the whole contact (`impact_sink`, up to +60 percent at 4 m/s).
- Body offset: the lowest foot offset, smoothed without lag; a leg-reach guarantee lowers the body only by the correction needed, a few frames ahead, never past 98.5 percent of leg length.
- Events: `TAR_footsteps.json` text block (and optional file): `plant` / `lift` per foot (surface, intensity, position) and `takeoff` / `land` per jump (surface, airtime) for footstep, jump and impact sounds.

## Surface profiles
| preset | sink | friction | roughness | settle |
|---|---|---|---|---|
| rock | 0 | 0.90 | 2.5 deg | 0.03 s |
| gravel | 12 mm | 0.70 | 4.0 | 0.08 |
| dirt | 8 mm | 0.75 | 1.5 | 0.08 |
| grass | 10 mm | 0.65 | 1.2 | 0.10 |
| moss | 18 mm | 0.45 | 0.8 | 0.14 |
| leaves | 20 mm | 0.55 | 2.0 | 0.10 |
| sand | 30 mm | 0.55 | 0.8 | 0.12 |
| mud | 60 mm | 0.35 | 0.5 | 0.25 |
| snow | 100 mm | 0.45 | 0.6 | 0.18 |
| ice | 0 | 0.06 | 0.2 | 0.02 |
| wood | 0 | 0.80 | 0.3 | 0.03 |
| water (shallow) | 40 mm | 0.40 | 0.3 | 0.20 |

Resolution order for the surface under a foot:
1. Material custom properties: `tar_preset`, then any `tar_sink`, `tar_friction`, `tar_roughness`, `tar_settle`, `tar_slide_max`, `tar_sound`. **Assign Surface** writes them. Without properties the material name is matched (mud/boue, snow/neige, rock/roche/pierre, grass/herbe, ...).
2. Texture mask: `tar_mask_image` (image name), `tar_mask_channel` (0-3), `tar_mask_preset` (profile where the mask is white, default mud), `tar_mask_strength`, `tar_mask_uv`. Painted puddles on rock, mud patches on grass, snow drifts.
3. Mesh attributes (point, corner or face; float or colour): `tar_sink`, `tar_friction`, `tar_roughness` override; `tar_wetness` (0-1) deepens the sink, lowers the grip and slows the settle. Geometry nodes can write these from noise, slope or vertex paint.

## Measured accuracy (tests/test_terrain_rig.py, bumpy 9-20 degree terrain)
- Planted sole contact error 0.0 mm, worst penetration 0.0 mm over all frames.
- Foot tilt within 0.6 degree of an independent plane fit (beyond the surface roughness).
- Max leg stretch 0.985, mean extra crouch 9 mm, body second difference 4 mm.
- Rock 0.3 mm sink, puddle from texture 30 mm, mud 42 mm, wet mud (attribute) 65 mm.
- Two bakes are bit-identical.
- Jump onto a mud ledge 80 cm higher (tests/test_jump.py): contact 0.0 mm at take-off and landing, no penetration on the rock or the ledge edge, body acceleration error 0.4 mm/frame^2, extra landing sink 81 mm against 60 mm walking.

## Python
```python
import bpy
from terrain_adaptive_rig import core
res = core.bake(bpy.context.scene, bpy.data.objects["Rig"],
                ["foot_ik.L", "foot_ik.R"], "torso",
                [o for o in bpy.data.collections["Ground"].all_objects if o.type == "MESH"],
                sink_scale=1.0, slip_scale=1.0, events_path="//footsteps.json")
print(res["action"].name, len(res["events"]))
```

## Limits (say them, do not hide them)
- One bake per action: re-bake if the terrain or the path changes.
- Toes are not bent separately: the whole foot fits the ground plane. For extreme rocks, key the toe control after the bake.
- Foot controls with Child Of or other constraints are set through `pose_bone.matrix`; bake with those constraints disabled.
- Root/body Z only: the bake does not lean the torso on slopes; add the lean by hand (see 02-realistic-animation.md).

## Runtime equivalent in Godot 4.x (gameplay)
Baked clips cover cutscenes and authored paths. For gameplay on any terrain, the same logic runs in the engine:
- One ray per probe from hip height down (`PhysicsRayQueryParameters3D`), reading the collider's metadata or physics material for the surface tag.
- A custom `SkeletonModifier3D` child of the `Skeleton3D` overriding `_process_modification_with_delta(delta)` (Godot 4.5 docs; the plain `_process_modification` is deprecated) that moves the foot IK targets, tilts the feet and lowers the hips by the smoothed minimum foot offset, clamped to leg length.
- Footstep sounds and decals from animation method tracks or from the exported footstep JSON.
- Check every API name against the docs of the exact Godot version used by the project before writing code.
