# Realistic character and NPC animation

Reference ranges below are typical adult values from gait literature (Perry, Whittle). Scale them with body size, mood, load and fatigue; never animate them as exact constants.

## Walk
- Speed 1.2-1.4 m/s, cadence 100-120 steps per minute (one full cycle about 1.0-1.2 s; 30-36 frames at 30 fps).
- Stance about 60 percent of the cycle, swing 40 percent, double support twice per cycle (about 10 percent each).
- Key poses per step: contact (heel strike, leg in front, knee nearly straight), down (lowest pelvis, knee flexed 15-20 degrees absorbing weight), passing (support leg vertical, swing foot passes, highest pelvis), up (push-off, heel rises).
- Pelvis: vertical travel 4-5 cm (lowest just after contact), lateral shift 3-5 cm toward the support foot, rotation about +-4 degrees around the vertical axis (forward with the swinging leg), list (obliquity) about +-5 degrees, dropping on the swing side.
- Knee: about 60 degrees flexion in swing, 15-20 degrees in early stance.
- Ankle: about 10 degrees dorsiflexion in late stance, 15-20 degrees plantarflexion at push-off. Heel-ball-toe roll: the foot rotates around the heel, then the ball, then the toe tip (use the reverse-foot pivots).
- Arms swing opposite to the legs, about +-30 degrees at the shoulder, elbows slightly bent, hands lag behind the arm by 2-4 frames (overlap).
- Chest counter-rotates the pelvis. Head stays almost level and slightly delayed.
- The centre of mass passes over the support foot: if it does not, the character looks like it is falling.

## Run
- Flight phase (no foot on the ground), stance under 40 percent of the cycle.
- Contact happens under the body, not in front. Deeper knee flexion at mid-stance (about 40 degrees), forward lean from the ankles.
- Pelvis reaches its lowest point at mid-stance and its highest in flight (opposite of the walk feel).

## Slopes, stairs and rough ground
- Uphill: shorter stride, forward lean of the whole body, more hip and knee flexion, toe-first contact on steep slopes, push from the back leg.
- Downhill: braking, heel contact with a flexed knee, torso slightly back, shorter and quicker steps, arms out for balance on steep ground.
- Stairs: the foot lifts just enough to clear the nosing (2-4 cm), the whole sole lands on the tread going up, the ball first going down.
- Soft ground (mud, snow, sand): longer contact, higher foot lift, slower pace, feet pulled out with a delay (suction). The terrain bake models sink, settle and lift lag per surface.
- Slippery ground (ice, wet rock): short steps, flat-foot contact, arms away from the body, knees soft. The bake adds downhill slip on low friction.
- Rough ground: feet rotate to fit each stone, ankles invert/evert, small corrective steps.

## Turning, starting, stopping
- Turns: lead with the eyes and head, then chest, then hips, then feet (2-4 frame cascade). Lean into the curve; a fast turn plants the outside foot.
- Start: weight shifts to one foot first, the body falls forward, the first step is short.
- Stop: the last step brakes with a flexed knee, the body overshoots forward and settles back over 6-12 frames.

## Principles that make it read as real
- Arcs: hands, feet and head move on arcs, never on straight lines (check with motion paths).
- Overlap and follow-through: parts lag their parent by 1-4 frames (hands, head, ponytail, clothes).
- Spacing: ease in and out of extremes, sharp contacts (heel strike is fast, lift is slow).
- Weight: heavier characters spend longer on contact and drop the pelvis more; light ones bounce.
- Asymmetry: never mirror a cycle exactly. Offset arms and timing by a frame, vary step lengths a little.
- Contact must be exact: a foot that slides or floats by 1 cm breaks the illusion more than any pose error. Planted feet must not move in world space (except a deliberate slip).

## NPC behaviour layer
- Idles: weight shift from one leg to the other every 3-8 s, breathing (12-20 breaths per minute, faster after effort), small head looks, blinking every 2-6 s with random spacing. Never loop a single 2 s idle.
- Variety: per-NPC speed (+-10 percent), stride, arm swing amplitude, posture (head forward, shoulders up or back), so a crowd never marches in sync. Offset cycle phases.
- Moods: tired (lower head, shorter stride, heavier contacts), afraid (higher shoulders, quick glances, shorter steps), confident (longer stride, chest open, slower arms).
- Interaction: look-at for heads and eyes with limits (head +-70 degrees yaw, eyes +-30 degrees) and smoothing, reach with IK hands, feet re-planted by terrain IK at runtime.

## Workflow
1. Block the key poses (stepped), check silhouettes from the side and the front.
2. Breakdowns, then spline. Clean curves in the graph editor: no overshoot through the ground, no flat-lined contacts.
3. Make the cycle loop: first and last frame identical, cycle modifiers on F-curves.
4. Root motion: animate in place with the `root` bone carrying forward motion, or move the root linearly and keep feet planted in world space.
5. Terrain bake (Terrain Adaptive Rig) for authored shots on uneven ground; runtime foot IK in the engine for gameplay.
6. Review in motion at full speed, then frame by frame on contacts.
