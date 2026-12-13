# Control rig architecture (Blender)

## Layers: never mix them
| Prefix | Role | Deforms | Animator sees |
|---|---|---|---|
| `DEF-` | skin deformation, exported to the game | yes | no |
| `MCH-` | mechanics: IK chains, twist, switches, helpers | no | no |
| `ORG-` | original metarig copy, reference for snapping | no | no |
| `CTRL` (no prefix, custom shapes) | everything the animator keys | no | yes |

Rules:
- Only `CTRL` bones carry keyframes. `DEF` bones follow through constraints (Copy Transforms from MCH/ORG).
- The `DEF` hierarchy must be one connected tree from the root. A deform bone under a non-deform parent breaks deform-only export (glTF "Deform Bones Only" re-parents it). `rig_audit.py` reports it as `deform_parent`.
- One root bone (`root`) at the origin, carrying world motion. Godot root motion reads it.
- Organise with bone collections (Blender 4.0+, `armature.collections`): `Body`, `Body (Tweak)`, `Arm.L IK`, `Arm.L FK`, `Fingers`, `Face`, `MCH`, `DEF`. Hide MCH/DEF/ORG.
- Colours: left blue, right red, centre yellow, tweak green (bone colour palettes in 4.0+).

## Start from Rigify, then extend
Rigify (bundled add-on) generates a production rig from a metarig: IK/FK limbs with snapping, stretch, bendy bones, a full face. For a humanoid NPC, do not hand-build what Rigify generates:
1. Add `Human (Meta-Rig)`, fit it to the mesh (joints at the mesh centre of rotation, not on the surface).
2. Set the knee and elbow rolls so the chains bend slightly forward/back in rest (never perfectly straight: IK cannot pick a direction, `rig_audit` code `ik_straight`).
3. Generate. Bind with Automatic Weights, then fix the weights (see below).
4. Add custom systems through Rigify `raw_copy`/custom rig types, or in a post-generation script, never by editing the generated rig by hand (it is overwritten on regenerate).

For creatures (quadrupeds, spiders, tentacles) use Rigify `limbs.paw`, `limbs.rear_paw`, `limbs.front_paw`, `spines.basic_tail`, `limbs.simple_tentacle`, or build MCH chains by hand with the same layer rules.

## Limb: IK/FK with snapping
- Two parallel MCH chains: `MCH-thigh_ik`, `MCH-shin_ik` (IK) and `thigh_fk`, `shin_fk` (CTRL). `ORG` chain copies both with a custom property `IK_FK` (0..1) driving constraint influence.
- IK constraint on the lower bone: chain length 2, pole target always. Pole placement: project the knee onto the hip-ankle line, then push it along the vector (knee - projection) by 1 to 1.5 leg lengths. Pole angle depends on bone roll: for a leg along -Z with roll 0 it is usually -90 or +90. Find it by checking that the knee does not rotate when the pole is enabled (or test it, as `tests/test_terrain_rig.py` does).
- Stretch: IK `use_stretch` with `ik_stretch` 0.1 on each bone, driven by a `stretch` property clamped so the leg never exceeds about 1.1 of rest length. Default stretch 0 for realistic characters.
- Snapping FK to IK and back must match on every frame: copy ORG matrices, not values.

## Reverse foot (the foot roll rig)
Pivot chain, parent to child: `foot_ik` (CTRL, at the ankle, Y toward the toes) -> `MCH-heel_pivot` (at the heel contact point) -> `MCH-toe_tip_pivot` (toe tip) -> `MCH-ball_pivot` (ball of the foot) -> ankle IK target.
- `roll` property (or a heel control rotation): negative values rotate around the heel, 0..break angle around the ball, beyond the break angle around the toe tip. Break angle 30-45 degrees.
- `bank`: inner and outer edge pivots (`MCH-bank_in`, `MCH-bank_out`) with Limit Rotation so each only rotates one way.
- `toe` control rotates the toes independently of roll (toe tap, gripping uneven ground).
- The ankle IK target sits under all pivots, so rolling never slides the toe through the floor.

## Spine, neck, head
- Spine: FK controls for posing plus a `torso` (COG) control that moves hips and chest together; `hips` and `chest` controls for counter-motion. Bendy bones (segments 3-6) on DEF spine bones for smooth curves.
- Neck and head: head rotation isolation (Child Of or Copy Rotation with a `head_follow` property 0..1 between torso space and world space) so the gaze stays level while the body moves.
- Breathing: a `breath` property driving chest scale (Y 1.0..1.02) and shoulder lift (5 mm), never more.

## Arms and hands
- Shoulder: auto-shoulder raises the clavicle as the arm lifts above 60-70 degrees (driver from arm angle, 20-35 percent).
- Forearm twist: two or three twist bones distributing wrist roll (33/66/100 percent) via Copy Rotation Y with influence, or bendy bone ease/roll. Never let the wrist alone take the roll (candy-wrapper).
- Fingers: one control per finger with scale-Y driving curl across the three phalanges (drivers), plus individual FK for detail. A `fist` and `spread` property on the hand.

## Space switching
Any control that the animator may want in another space (hand in world, in chest, holding a prop): an Armature constraint with one target per space and influences driven by an enum-like integer property, plus a snap operator that keeps the visual pose when switching.

## Corrective shapes and volume
- Knees, elbows, hips, shoulders lose volume with linear skinning. Add corrective shape keys driven by the joint angle (driver: `ROTATION_DIFF` or local rotation of the DEF bone, mapped 0 at rest to 1 at full bend).
- Preserve Volume (dual quaternion) is not supported by most game engines (Godot uses linear blend skinning): use corrective shapes or helper bones that export.
- Helper (deform) bones for mobile: a knee cap bone and an elbow bone with 50 percent Copy Rotation keep volume and export as plain bones.

## Weights for game export
- Max 4 influences per vertex for Godot mobile (`rig_audit` flags more). Limit Total, then normalise all.
- Smooth falloff across joints over 2-3 edge loops; armpits and groin painted by hand.
- Test with an extreme range-of-motion action (deep squat, arms overhead, twist 90 degrees) before animating anything.

## Face (NPCs)
- Rigify face or a lighter bone face for mobile: jaw, lips (6-8 bones), cheeks, eyelids (upper/lower with corneal bulge follow), brows (3 per side), eye aim with a target and lids following the eye pitch (20-30 percent).
- Shape keys for phonemes/visemes (A, E, I, O, U, F/V, M/B/P, L, TH) plus blinks, exported with the mesh.

## Quality checklist before animating
- Object transforms applied (scale 1, rotation 0), +Z up, character faces -Y.
- `rig_audit.py` passes with no error.
- Range-of-motion test shows no candy-wrapper, no collapse, no popping.
- Every CTRL key resets to rest with Alt+G/R/S.
- IK/FK snapping matches to under 1 mm.
